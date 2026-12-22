import { evaluate, type Condition } from './engine';
import { personFacts } from './facts';

/** The non-medical answers about a person that tag rules read. */
export type TagPerson = {
  id: string; gender: string | null; maritalStatus: string | null; dob: string | null; role: string | null;
  fatherStatus: string | null; motherStatus: string | null;
};
/** One row of a medical facts reader (app.rule_medical_facts / app.worker_medical_facts): flags and matched rule terms, no free text. */
export type MedicalFacts = { hasCondition: boolean; matchedTerms: string[]; evacuated: boolean; evacuatedOn: string | null; urgency: string | null };
export type TagDef = { id: string; rules: Condition[] };

/** The condition terms rules ask about ("conditions includes X"): the only condition text the medical readers compare. */
export function conditionTerms(rules: ReadonlyArray<Condition>): string[] {
  return [...new Set(rules.filter((c) => c.field === 'conditions').flatMap((c) => (Array.isArray(c.value) ? c.value : [c.value])).filter((v): v is string => typeof v === 'string'))];
}

/**
 * Person facts for tag rules. `medical` is the reader's rows by person when the reader may see medical answers (a person with no
 * row has no condition), or null when it may not: then every medical fact is unknown.
 */
export function tagPersonFacts(p: TagPerson, medical: ReadonlyMap<string, MedicalFacts> | null, asOf: Date): Record<string, unknown> {
  const m = medical?.get(p.id);
  const f = personFacts({
    id: p.id, gender: p.gender, maritalStatus: p.maritalStatus, dob: p.dob, role: p.role, fatherStatus: p.fatherStatus, motherStatus: p.motherStatus,
    conditions: medical ? (m?.matchedTerms ?? []) : null,
    hasCondition: medical ? (m?.hasCondition ?? false) : null,
    evacuated: medical ? (m?.evacuated ?? false) : null,
    evacuatedOn: m?.evacuatedOn ?? null,
    urgency: m?.urgency ?? null,
  }, {}, asOf);
  // Owner rule: a reader who sees evacuated = yes with no date knows the date is missing. Months since evacuation is then a known
  // non-number, so every rule on it is false (never a guessed date); the profile shows "Evacuation date missing".
  if (m?.evacuated && !m.evacuatedOn) f.monthsSinceEvacuation = EVACUATION_DATE_MISSING;
  return f;
}

/** The monthsSinceEvacuation fact when a medical reader sees evacuated = yes without a date: no number rule holds on it. */
export const EVACUATION_DATE_MISSING = 'evacuation_date_missing';

/**
 * Which tags to add and remove for one person. `tags` are the active tags; a held tag that is not among them (deactivated) is
 * removed, and a deceased person loses every tag. A tag is added when every rule holds and removed when a rule is known not to hold.
 * When a rule cannot be evaluated (a fact is unknown, such as a medical answer the saver may not read) and none is known false,
 * the tag stays as it is: an unknown fact never adds or removes a tag. A tag with no rules is never added.
 */
export function nextTags(tags: ReadonlyArray<TagDef>, facts: Record<string, unknown>, held: ReadonlySet<string>, deceased = false): { add: string[]; remove: string[] } {
  if (deceased) return { add: [], remove: [...held] };
  const add: string[] = [];
  const active = new Set(tags.map((t) => t.id));
  const remove: string[] = [...held].filter((id) => !active.has(id));
  for (const t of tags) {
    const r = evaluate(t.rules, facts);
    const holds = t.rules.length > 0 && r.ok;
    const fails = t.rules.length === 0 || r.results.some((x) => x.met === false);
    if (holds && !held.has(t.id)) add.push(t.id);
    else if (fails && held.has(t.id)) remove.push(t.id);
  }
  return { add, remove };
}
