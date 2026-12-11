import type { Tri } from './schemas/families';

/**
 * Guardian rules for the child assessments, shared by the API (assessments) and the worker (daily recheck).
 * Pure: callers load the rows, these functions decide.
 */
export type RelationRow = {
  relation: 'father' | 'mother' | 'guardian';
  relatedPersonId: string | null;
  details: { related?: boolean; sayyid?: Tri } | null;
  relatedHouseholdId: string | null;
  relatedRole: string | null;
  relatedDeceased: boolean | null;
};
export type Guardian = { id: string; related: boolean; fatherSayyid: Tri | null };

/** A child (child or other_child role, under 18; unknown age counts as a child). */
export const isChildPerson = (role: string, age: number | null): boolean => (role === 'child' || role === 'other_child') && (age === null || age < 18);

/**
 * The parent the child lives with, else the guardian relation's person, else the unit's head as caretaker.
 * `headFallbackId` = the household's first living head other than the child; `fatherLatestSayyid` = the father's own latest answer.
 */
export function resolveGuardian(
  child: { id: string; householdId: string; familyType: string | null },
  rels: RelationRow[],
  headFallbackId: string | null,
  fatherLatestSayyid: Tri | null,
): Guardian | null {
  const livesWith = (r: RelationRow) => r.relatedPersonId !== null && r.relatedHouseholdId === child.householdId && r.relatedDeceased !== true;
  const parents = rels.filter((r) => (r.relation === 'father' || r.relation === 'mother') && livesWith(r));
  const guardianRel = rels.find((r) => r.relation === 'guardian' && livesWith(r));
  const fatherRel = rels.find((r) => r.relation === 'father');

  let id: string | null = null;
  let related = child.familyType !== 'nonkin';
  const head = parents.find((r) => r.relatedRole === 'head') ?? parents[0];
  if (head) {
    id = head.relatedPersonId;
    related = true;
  } else if (guardianRel) {
    id = guardianRel.relatedPersonId;
    if (typeof guardianRel.details?.related === 'boolean') related = guardianRel.details.related;
  } else {
    id = headFallbackId;
  }
  if (!id) return null;

  // The father's Sayyid answer: his own latest answers when he is on file, else what the form recorded about him.
  let fatherSayyid: Tri | null = null;
  if (fatherRel?.relatedPersonId) fatherSayyid = fatherLatestSayyid;
  fatherSayyid ??= fatherRel?.details?.sayyid ?? null;
  return { id, related, fatherSayyid };
}
