import { sql, type Kysely } from 'kysely';
import { conditionTerms, nextTags, tagPersonFacts, type Condition, type MedicalFacts, type TagDef } from '@bms/shared';

export const RETAG_BATCH = 200;

/**
 * Recomputes the automatic tags of every household, RETAG_BATCH households at a time, as of `asOf` (ages and months since
 * evacuation move with the date). The worker has no table reads: households, people and tags come through app_owner definers
 * (0082) and medical facts through app.worker_medical_facts, which returns flags and matched rule terms only. Tags never touch
 * enrolments. One log line, counts only.
 */
export async function runRetagNightly(
  db: Kysely<any>, // eslint-disable-line @typescript-eslint/no-explicit-any
  log: (line: Record<string, unknown>) => void,
  asOf: Date = new Date(),
): Promise<{ households: number; added: number; removed: number }> {
  const tags = (await sql<TagDef>`select id, rules from app.retag_tags()`.execute(db)).rows;
  const terms = conditionTerms(tags.flatMap((t) => t.rules as Condition[]));
  const on = asOf.toISOString().slice(0, 10);
  let after: string | null = null;
  let households = 0, added = 0, removed = 0;
  for (;;) {
    const ids = (await sql<{ id: string }>`select id from app.retag_households(${after}::uuid, ${RETAG_BATCH}) id`.execute(db)).rows.map((r) => r.id);
    if (!ids.length) break;
    after = ids[ids.length - 1]!;
    households += ids.length;
    const people = (await sql<{ person_id: string; gender: string | null; marital_status: string | null; dob: string | null; role: string; father: string | null; mother: string | null; held: string[]; deceased: boolean }>`
      select person_id, gender, marital_status, dob, role, father, mother, held::text[], deceased from app.retag_people(${ids}::uuid[])`.execute(db)).rows;
    const med = (await sql<{ person_id: string; has_condition: boolean; matched_terms: string[]; evacuated: boolean; evacuated_on: string | null; urgency: string | null }>`
      select person_id, has_condition, matched_terms, evacuated, evacuated_on::text, urgency from app.worker_medical_facts(${ids}::uuid[], ${terms}::text[])`.execute(db)).rows;
    const medical = new Map<string, MedicalFacts>(med.map((m) => [m.person_id, { hasCondition: m.has_condition, matchedTerms: m.matched_terms, evacuated: m.evacuated, evacuatedOn: m.evacuated_on, urgency: m.urgency }]));
    for (const p of people) {
      const facts = tagPersonFacts({ id: p.person_id, gender: p.gender, maritalStatus: p.marital_status, dob: p.dob, role: p.role, fatherStatus: p.father, motherStatus: p.mother }, medical, asOf);
      const { add, remove } = nextTags(tags, facts, new Set(p.held), p.deceased);
      if (!add.length && !remove.length) continue;
      await sql`select app.apply_person_tags(${p.person_id}::uuid, ${add}::uuid[], ${remove}::uuid[], ${on}::date)`.execute(db);
      added += add.length;
      removed += remove.length;
    }
    if (ids.length < RETAG_BATCH) break;
  }
  log({ event: 'tags.retag_nightly', households, added, removed });
  return { households, added, removed };
}
