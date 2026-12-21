import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import {
  FORM_QUESTIONS, URGENCY_ORDER, evaluate, householdFacts, personFacts, ruleQuestionIds,
  type Condition, type CreateTagInput, type PatchTagInput, type ProgramRules, type QuestionUses, type RuleTestResult, type Tag,
} from '@bms/shared';
import type { DB } from '../../platform/db';
import { pgCode } from '../../platform/errors';
import { withTx, type RequestCtx } from '../../platform/tx';
import { FormError } from './form-settings.errors';

type Tx = Kysely<DB>;
interface TagRaw { id: string; key: string; name_en: string; name_ar: string; rules: Condition[]; active: boolean; updated_at: string }
const toTag = (r: TagRaw): Tag => ({
  id: r.id, key: r.key, nameEn: r.name_en, nameAr: r.name_ar, scope: 'person', rules: r.rules as Tag['rules'], active: r.active, updatedAt: r.updated_at,
});
const TAG_COLS = sql`id, key, name_en, name_ar, rules, active, to_char(updated_at at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as updated_at`;

const tagNotFound = (tagId: string) => new NotFoundException({ error: 'tag_not_found', params: { tagId }, message: 'This tag does not exist. Reload the tag list; ask a System Admin if it should be there.' });
const programNotFound = (programId: string) => new NotFoundException({
  error: 'program_not_found', programId, message: 'This program does not exist. Reload the program list; ask a System Admin if it should be there.',
});
const personNotFound = () => new NotFoundException({
  error: 'rule_person_not_found', message: 'This person is not on file in your countries. Pick a person from a family you can open, or ask a Country Manager for access.',
});
const householdNotFound = () => new NotFoundException({
  error: 'household_not_found', message: 'This household is not in your countries. Check the family, or ask a Country Manager if it should be listed.',
});

/**
 * Every form question a tag rule (active tags) or a program rule reads, with who reads it. Form settings locks these
 * ("Used by the tag 'X'" / "Used by the program 'Y'").
 */
export async function usedQuestionIds(tx: Tx): Promise<QuestionUses> {
  const out: QuestionUses = {};
  const add = (ids: string[], use: QuestionUses[string][number]) => { for (const id of ids) (out[id] ??= []).push(use); };
  const tags = (await sql<{ name_en: string; name_ar: string; rules: Condition[] }>`select name_en, name_ar, rules from tags where active order by sort_order, name_en`.execute(tx)).rows;
  for (const t of tags) add(ruleQuestionIds(t.rules, 'person'), { kind: 'tag', nameEn: t.name_en, nameAr: t.name_ar });
  const progs = (await sql<{ name_en: string; name_ar: string; rules: Condition[] }>`
    select p.name_en, p.name_ar, r.rules from program_rules r join programs p on p.id = r.program_id order by p.name_en`.execute(tx)).rows;
  for (const p of progs) add(ruleQuestionIds(p.rules, 'household'), { kind: 'program', nameEn: p.name_en, nameAr: p.name_ar });
  return out;
}

/**
 * Ruling C9: a rule may not start using a question that is required by default while a published form (any country) makes it
 * optional; the admin must make it required again in form settings first.
 */
async function refuseOptionalQuestions(tx: Tx, conds: Condition[], scope: 'person' | 'household'): Promise<void> {
  const ids = ruleQuestionIds(conds, scope).filter((id) => {
    const q = FORM_QUESTIONS.find((x) => x.id === id);
    return q && !q.locked?.conditional && (q.required || (q.publicDefault?.required ?? q.required));
  });
  if (!ids.length) return;
  const bad = (await sql<{ q: string }>`select q from app.published_optional_questions(${ids}::text[]) q`.execute(tx)).rows[0];
  if (!bad) return;
  const q = FORM_QUESTIONS.find((x) => x.id === bad.q)!;
  const label = `${q.labelEn} (${q.labelAr})`;
  throw new FormError('form_question_locked',
    `The question "${label}" is optional in a published intake form, so a rule cannot use it. Make it required again in form settings (form_editor), then save the rule.`,
    { question: label });
}

const canMedical = (ctx: RequestCtx, countryId: string) => (ctx.medicalCountryIds ?? []).includes(countryId);
interface MedRow { person_id: string; has_condition: boolean; matched_terms: string[]; evacuated: boolean; evacuated_on: string | null; urgency: string | null }
/** The condition terms rules ask about ("conditions includes X"): the only condition text the definer compares. */
const conditionTerms = (rules: Condition[]): string[] =>
  [...new Set(rules.filter((c) => c.field === 'conditions').flatMap((c) => (Array.isArray(c.value) ? c.value : [c.value])).filter((v): v is string => typeof v === 'string'))];
/**
 * Medical facts through the single approved definer read (0081): it checks `medical` itself and returns, of `terms`, only those
 * that match. Callers without `medical` in the country get null (unknown).
 */
async function medicalFacts(tx: Tx, ctx: RequestCtx, householdId: string, countryId: string, terms: string[]): Promise<Map<string, MedRow> | null> {
  if (!canMedical(ctx, countryId)) return null;
  const rows = (await sql<MedRow>`select person_id, has_condition, matched_terms, evacuated, evacuated_on::text, urgency
    from app.rule_medical_facts(${[householdId]}::uuid[], ${terms}::text[])`.execute(tx)).rows;
  return new Map(rows.map((r) => [r.person_id, r]));
}

@Injectable()
export class TagsService {
  list(ctx: RequestCtx): Promise<Tag[]> {
    return withTx(ctx, async (tx) => (await sql<TagRaw>`select ${TAG_COLS} from tags order by sort_order, name_en`.execute(tx)).rows.map(toTag));
  }

  create(ctx: RequestCtx, input: CreateTagInput): Promise<Tag> {
    return withTx(ctx, async (tx) => {
      await refuseOptionalQuestions(tx, input.rules, 'person');
      let row: TagRaw;
      try {
        row = (await sql<TagRaw>`insert into tags (key, name_en, name_ar, rules, active, sort_order)
          values (${input.key}, ${input.nameEn}, ${input.nameAr}, ${JSON.stringify(input.rules)}::jsonb, ${input.active}, (select coalesce(max(sort_order), 0) + 1 from tags))
          returning ${TAG_COLS}`.execute(tx)).rows[0]!;
      } catch (e) {
        if (pgCode(e) === '23505') {
          throw new ConflictException({ error: 'tag_key_exists', params: { key: input.key }, message: `A tag with the key "${input.key}" already exists. Choose a different key, or edit the existing tag.` });
        }
        throw e;
      }
      await sql`select app.audit_business('tag_rules_saved', null, ${JSON.stringify({ tagId: row.id, rules: input.rules })}::jsonb)`.execute(tx);
      return toTag(row);
    });
  }

  patch(ctx: RequestCtx, tagId: string, input: PatchTagInput): Promise<Tag> {
    return withTx(ctx, async (tx) => {
      if (input.rules) await refuseOptionalQuestions(tx, input.rules, 'person');
      else if (input.active === true) {
        // Re-activating puts the stored rules back in force: the same published-form check as a rule save.
        const cur = (await sql<{ rules: Condition[]; active: boolean }>`select rules, active from tags where id = ${tagId}::uuid`.execute(tx)).rows[0];
        if (cur && !cur.active) await refuseOptionalQuestions(tx, cur.rules, 'person');
      }
      const row = (await sql<TagRaw>`update tags set
          name_en = coalesce(${input.nameEn ?? null}, name_en), name_ar = coalesce(${input.nameAr ?? null}, name_ar),
          rules = coalesce(${input.rules ? JSON.stringify(input.rules) : null}::jsonb, rules), active = coalesce(${input.active ?? null}::boolean, active),
          updated_at = now()
        where id = ${tagId}::uuid returning ${TAG_COLS}`.execute(tx)).rows[0];
      if (!row) throw tagNotFound(tagId);
      if (input.rules) await sql`select app.audit_business('tag_rules_saved', null, ${JSON.stringify({ tagId, rules: input.rules })}::jsonb)`.execute(tx);
      return toTag(row);
    });
  }

  /** Runs rules against one person today. Medical facts are 'unknown' unless the caller holds `medical` in that country. */
  test(ctx: RequestCtx, personId: string, rules: Condition[]): Promise<RuleTestResult> {
    return withTx(ctx, async (tx) => {
      const p = (await sql<{ id: string; country_id: string; household_id: string; gender: string | null; marital_status: string | null; dob: string | null; role: string; father: string | null; mother: string | null }>`
        select p.id, p.country_id, p.household_id, p.gender, p.marital_status, p.dob::text, p.role_in_household as role,
          (select r.status from person_relations r where r.person_id = p.id and r.relation = 'father' order by r.created_at desc limit 1) as father,
          (select r.status from person_relations r where r.person_id = p.id and r.relation = 'mother' order by r.created_at desc limit 1) as mother
        from persons p where p.id = ${personId}::uuid`.execute(tx)).rows[0];
      if (!p) throw personNotFound();
      const med = await medicalFacts(tx, ctx, p.household_id, p.country_id, conditionTerms(rules));
      const m = med?.get(p.id);
      const facts = personFacts({
        id: p.id, gender: p.gender, maritalStatus: p.marital_status, dob: p.dob, role: p.role, fatherStatus: p.father, motherStatus: p.mother,
        // With `medical`: no medical row means no condition. Without: unknown.
        conditions: med ? (m?.matched_terms ?? []) : null, hasCondition: med ? (m?.has_condition ?? false) : null, evacuated: med ? (m?.evacuated ?? false) : null,
        evacuatedOn: m?.evacuated_on ?? null, urgency: m?.urgency ?? null,
      }, {}, new Date());
      return evaluate(rules, facts);
    });
  }

  getProgramRules(ctx: RequestCtx, programId: string): Promise<ProgramRules> {
    return withTx(ctx, async (tx) => {
      const r = (await sql<{ found: boolean; rules: Condition[] | null; updated_at: string | null }>`
        select true as found, r.rules, to_char(r.updated_at at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as updated_at
        from programs p left join program_rules r on r.program_id = p.id where p.id = ${programId}::uuid`.execute(tx)).rows[0];
      if (!r) throw programNotFound(programId);
      return { programId, rules: (r.rules ?? []) as ProgramRules['rules'], updatedAt: r.updated_at };
    });
  }

  putProgramRules(ctx: RequestCtx, programId: string, rules: Condition[]): Promise<ProgramRules> {
    return withTx(ctx, async (tx) => {
      if (!(await sql`select 1 from programs where id = ${programId}::uuid`.execute(tx)).rows[0]) throw programNotFound(programId);
      await refuseOptionalQuestions(tx, rules, 'household');
      const r = (await sql<{ updated_at: string }>`insert into program_rules (program_id, rules) values (${programId}::uuid, ${JSON.stringify(rules)}::jsonb)
        on conflict (program_id) do update set rules = excluded.rules, updated_at = now()
        returning to_char(updated_at at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as updated_at`.execute(tx)).rows[0]!;
      await sql`select app.audit_business('program_rules_saved', null, ${JSON.stringify({ programId, rules })}::jsonb)`.execute(tx);
      return { programId, rules: rules as ProgramRules['rules'], updatedAt: r.updated_at };
    });
  }

  /** Runs program rules against one household. Medical facts are 'unknown' unless the caller holds `medical` in its country. */
  testProgramRules(ctx: RequestCtx, programId: string, householdId: string, rules: Condition[]): Promise<RuleTestResult> {
    return withTx(ctx, async (tx) => {
      if (!(await sql`select 1 from programs where id = ${programId}::uuid`.execute(tx)).rows[0]) throw programNotFound(programId);
      const h = (await sql<{ country_id: string; family_type: string | null; governorate: string | null; housing: string | null }>`
        select country_id, family_type, address ->> 'governorate' as governorate, housing ->> 'type' as housing from households where id = ${householdId}::uuid`.execute(tx)).rows[0];
      if (!h) throw householdNotFound();
      const persons = (await sql<{ id: string; role: string }>`select id, role_in_household as role from persons where household_id = ${householdId}::uuid and not deceased order by created_at, id`.execute(tx)).rows;
      const tagRows = (await sql<{ person_id: string; key: string }>`
        select pt.person_id, t.key from person_tags pt join tags t on t.id = pt.tag_id join persons p on p.id = pt.person_id where p.household_id = ${householdId}::uuid`.execute(tx)).rows;
      const tagsByPerson: Record<string, string[]> = {};
      for (const t of tagRows) (tagsByPerson[t.person_id] ??= []).push(t.key);
      const enrollments = (await sql<{ programId: string; status: string }>`select program_id as "programId", status from enrollments where household_id = ${householdId}::uuid`.execute(tx)).rows;
      const med = await medicalFacts(tx, ctx, householdId, h.country_id, []);
      const urg = med ? [...med.values()].map((m) => URGENCY_ORDER.indexOf(m.urgency as never)).filter((i) => i >= 0) : [];
      const facts = householdFacts({
        familyType: h.family_type, governorate: h.governorate, housing: h.housing, memberCount: persons.length,
        headId: persons.find((p) => p.role === 'head')?.id ?? null,
        anyCondition: med ? [...med.values()].some((m) => m.has_condition) : null,
        highestUrgency: med && urg.length ? URGENCY_ORDER[Math.max(...urg)]! : null,
      }, tagsByPerson, enrollments);
      return evaluate(rules, facts);
    });
  }
}
