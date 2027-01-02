import { sql, type Kysely } from 'kysely';
import { URGENCY_ORDER, conditionTerms, householdFacts, nextTags, tagPersonFacts, type Condition, type MedicalFacts, type TagDef } from '@bms/shared';
import type { DB } from '../../platform/db';
import type { RequestCtx } from '../../platform/tx';

type Tx = Kysely<DB>;

/**
 * Medical facts of a household through app.rule_medical_facts (0081), which checks `medical` itself and returns no free text.
 * Null (unknown) when the caller does not hold `medical` in the country.
 */
export async function readMedicalFacts(tx: Tx, ctx: RequestCtx, householdId: string, countryId: string, terms: string[]): Promise<Map<string, MedicalFacts> | null> {
  if (!(ctx.medicalCountryIds ?? []).includes(countryId)) return null;
  const rows = (await sql<{ person_id: string; has_condition: boolean; matched_terms: string[]; evacuated: boolean; evacuated_on: string | null; urgency: string | null }>`
    select person_id, has_condition, matched_terms, evacuated, evacuated_on::text, urgency
    from app.rule_medical_facts(${[householdId]}::uuid[], ${terms}::text[])`.execute(tx)).rows;
  return new Map(rows.map((r) => [r.person_id, { hasCondition: r.has_condition, matchedTerms: r.matched_terms, evacuated: r.evacuated, evacuatedOn: r.evacuated_on, urgency: r.urgency }]));
}

/**
 * The facts program rules read about one household (living members only). Medical facts are unknown (null) unless the caller holds
 * `medical` in its country. Null when the household is not visible to the caller.
 */
export async function householdRuleFacts(tx: Tx, ctx: RequestCtx, householdId: string): Promise<{ countryId: string; facts: Record<string, unknown> } | null> {
  const h = (await sql<{ country_id: string; family_type: string | null; governorate: string | null; housing: string | null; would_rent: boolean | null }>`
    select country_id, family_type, address ->> 'governorate' as governorate, housing ->> 'type' as housing,
      case housing #>> '{answers,wouldRent}' when 'yes' then true when 'no' then false end as would_rent from households where id = ${householdId}::uuid`.execute(tx)).rows[0];
  if (!h) return null;
  const persons = (await sql<{ id: string; role: string }>`select id, role_in_household as role from persons where household_id = ${householdId}::uuid and not deceased order by created_at, id`.execute(tx)).rows;
  const tagRows = (await sql<{ person_id: string; key: string }>`
    select pt.person_id, t.key from person_tags pt join tags t on t.id = pt.tag_id join persons p on p.id = pt.person_id where p.household_id = ${householdId}::uuid`.execute(tx)).rows;
  const tagsByPerson: Record<string, string[]> = {};
  for (const t of tagRows) (tagsByPerson[t.person_id] ??= []).push(t.key);
  const enrollments = (await sql<{ programId: string; status: string }>`select program_id as "programId", status from enrollments where household_id = ${householdId}::uuid`.execute(tx)).rows;
  const med = await readMedicalFacts(tx, ctx, householdId, h.country_id, []);
  const urg = med ? [...med.values()].map((m) => URGENCY_ORDER.indexOf(m.urgency as never)).filter((i) => i >= 0) : [];
  const facts = householdFacts({
    familyType: h.family_type, governorate: h.governorate, housing: h.housing, wouldRent: h.would_rent, memberCount: persons.length,
    headId: persons.find((p) => p.role === 'head')?.id ?? null,
    anyCondition: med ? [...med.values()].some((m) => m.hasCondition) : null,
    highestUrgency: med && urg.length ? URGENCY_ORDER[Math.max(...urg)]! : null,
  }, tagsByPerson, enrollments);
  return { countryId: h.country_id, facts };
}

/** The latest father / mother status of a person (person_relations). */
export const PARENT_STATUS = sql`
  (select r.status from person_relations r where r.person_id = p.id and r.relation = 'father' order by r.created_at desc limit 1) as father,
  (select r.status from person_relations r where r.person_id = p.id and r.relation = 'mother' order by r.created_at desc limit 1) as mother`;

const isoDay = (d: Date) => d.toISOString().slice(0, 10);

/**
 * Recomputes the automatic tags of every member of a household (a deceased member loses every tag; a deactivated tag is removed), in the caller's transaction and with the caller's own
 * access. Medical facts the caller may not read are unknown, and an unknown fact never adds or removes a tag (nextTags), so a save
 * by staff without `medical` keeps the medical tags as they are. Tags never touch enrolments.
 */
export async function retagHousehold(tx: Tx, ctx: RequestCtx, householdId: string, asOf: Date = new Date()): Promise<void> {
  const h = (await sql<{ country_id: string }>`select country_id from households where id = ${householdId}::uuid`.execute(tx)).rows[0];
  if (!h) return;
  const tags = (await sql<TagDef>`select id, rules from tags where active order by sort_order, id`.execute(tx)).rows;
  const people = (await sql<{ id: string; gender: string | null; marital_status: string | null; dob: string | null; role: string; father: string | null; mother: string | null; held: string[]; deceased: boolean }>`
    select p.id, p.gender, p.marital_status, p.dob::text, p.role_in_household as role, ${PARENT_STATUS},
      array(select pt.tag_id::text from person_tags pt where pt.person_id = p.id) as held, p.deceased
    from persons p where p.household_id = ${householdId}::uuid order by p.id`.execute(tx)).rows;
  const medical = await readMedicalFacts(tx, ctx, householdId, h.country_id, conditionTerms(tags.flatMap((t) => t.rules as Condition[])));
  const on = isoDay(asOf);
  for (const p of people) {
    const facts = tagPersonFacts({ id: p.id, gender: p.gender, maritalStatus: p.marital_status, dob: p.dob, role: p.role, fatherStatus: p.father, motherStatus: p.mother }, medical, asOf);
    const { add, remove } = nextTags(tags, facts, new Set(p.held), p.deceased);
    if (add.length) {
      await sql`
        with ins as (
          insert into person_tags (person_id, country_id, tag_id, since)
          select ${p.id}::uuid, ${h.country_id}::uuid, t, ${on}::date from unnest(${add}::uuid[]) t on conflict do nothing returning tag_id)
        insert into person_tag_history (person_id, country_id, tag_id, added_on) select ${p.id}::uuid, ${h.country_id}::uuid, tag_id, ${on}::date from ins`.execute(tx);
    }
    if (remove.length) {
      await sql`
        with del as (delete from person_tags where person_id = ${p.id}::uuid and tag_id = any (${remove}::uuid[]) returning tag_id)
        update person_tag_history x set removed_on = greatest(${on}::date, x.added_on)
        from del where x.person_id = ${p.id}::uuid and x.tag_id = del.tag_id and x.removed_on is null`.execute(tx);
    }
  }
}
