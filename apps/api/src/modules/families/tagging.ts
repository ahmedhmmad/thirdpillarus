import { sql, type Kysely } from 'kysely';
import { conditionTerms, nextTags, tagPersonFacts, type Condition, type MedicalFacts, type TagDef } from '@bms/shared';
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
