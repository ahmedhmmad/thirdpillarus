import type { Tri } from './schemas/families';

/**
 * Family rules for the child assessments, shared by the API (assessments) and the worker (daily recheck).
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
/** What a child's assessment needs to know about the family. `parentId` is null for a child in a caretaker's home. */
export type ChildFacts = { parentId: string | null; fatherSayyid: Tri | null };

/** A child (child or other_child role, under 18; unknown age counts as a child). */
export const isChildPerson = (role: string, age: number | null): boolean => (role === 'child' || role === 'other_child') && (age === null || age < 18);

/**
 * Whose status the child follows: the father who lives with them, else the mother who does (never her husband when he is not the
 * father). A child in a caretaker's home, related or not, follows nobody. `headFallbackId` (the household's first living head other
 * than the child) stands in only for an own child with no parent on file at all: imported families have no relations.
 * `fatherLatestSayyid` = the father's own latest answer.
 */
export function resolveChildFacts(
  child: { id: string; householdId: string; familyType: string | null; role: string },
  rels: RelationRow[],
  headFallbackId: string | null,
  fatherLatestSayyid: Tri | null,
): ChildFacts {
  const caretakerHome = child.familyType === 'kin' || child.familyType === 'nonkin';
  const onFile = (relation: 'father' | 'mother') => rels.filter((r) => r.relation === relation && r.relatedPersonId !== null);
  const livesWith = (r: RelationRow) => r.relatedHouseholdId === child.householdId && r.relatedDeceased !== true;
  const parent = [...onFile('father'), ...onFile('mother')].find(livesWith);
  const noParentOnFile = onFile('father').length === 0 && onFile('mother').length === 0;
  const parentId = parent?.relatedPersonId ?? (noParentOnFile && child.role === 'child' && !caretakerHome ? headFallbackId : null);

  // The father's Sayyid answer: his own latest answers when he is on file, else what the form recorded about him.
  const father = rels.find((r) => r.relation === 'father');
  let fatherSayyid: Tri | null = father?.relatedPersonId ? fatherLatestSayyid : null;
  fatherSayyid ??= father?.details?.sayyid ?? null;
  // Another child in a parents' home, father not on file: the form stored the applicant's answer, who is not the father.
  if (!father && child.role === 'other_child' && !caretakerHome) fatherSayyid = 'unsure';
  return { parentId, fatherSayyid };
}
