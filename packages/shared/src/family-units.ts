import type { FamilyType, IntakeInput, RoleInHousehold } from './schemas/families';

export type UnitMember = IntakeInput['units'][number]['members'][number];
export type LinkReason = 'split_at_intake' | 'married_child' | 'parents' | 'in_laws' | 'relative' | 'same_home';

export interface PlannedUnit {
  /** 'main' for the family the form is about, 'split' for every unit linked to it. */
  kind: 'main' | 'split';
  /** The member that caused a split unit (first member for parents and in-laws); undefined for main. */
  leaderKey?: string;
  /** Reason of the household link back to the main unit; null for main. */
  linkReason: LinkReason | null;
  memberKeys: string[];
  members: UnitMember[];
  headKey: string;
}

const CHILD_ROLES: readonly RoleInHousehold[] = ['child', 'other_child'];
const isChild = (m: UnitMember) => CHILD_ROLES.includes(m.roleInHousehold);
const MIN_SPLIT_AGE = 15;

export function ageOn(dob: string, asOf: Date): number {
  const y = Number(dob.slice(0, 4));
  const mo = Number(dob.slice(5, 7));
  const d = Number(dob.slice(8, 10));
  let age = asOf.getUTCFullYear() - y;
  if (asOf.getUTCMonth() + 1 < mo || (asOf.getUTCMonth() + 1 === mo && asOf.getUTCDate() < d)) age -= 1;
  return age;
}

const hasOwnIncome = (m: UnitMember) => Number(m.wealth?.monthlyIncome ?? 0) > 0;

/** Which separate unit (id and link reason) a member starts, if any (mockup sections 2 and 4). */
function startsUnit(m: UnitMember, asOf: Date): { id: string; reason: LinkReason } | null {
  if (isChild(m)) {
    if (ageOn(m.dob, asOf) < MIN_SPLIT_AGE) return null;
    if (m.maritalStatus === 'married') return { id: `child:${m.key}`, reason: 'married_child' };
    if ((m.maritalStatus === 'divorced' || m.maritalStatus === 'widowed') && (hasOwnIncome(m) || m.hasChildrenWithThem)) {
      return { id: `child:${m.key}`, reason: 'split_at_intake' };
    }
    return null;
  }
  if (!m.ownUnit) return null;
  const rel = m.relationToHead;
  if (rel === 'father_in_law' || rel === 'mother_in_law') return { id: 'in_laws', reason: 'in_laws' };
  if (rel === 'father' || rel === 'mother' || (!rel && m.roleInHousehold === 'parent')) return { id: 'parents', reason: 'parents' };
  return { id: `relative:${m.key}`, reason: 'relative' };
}

/**
 * The main unit plus a separate unit for: each married child 15+, each divorced or widowed child 15+ with own
 * income or own children, and each relative adult (parents and in-laws grouped one unit each) marked `ownUnit`.
 * Spouses and children of a split-off person follow them through `attachedTo`. Everyone else stays in the main unit.
 * Parents and in-laws stay with the family unless marked `ownUnit` (a single mother's father is her household).
 */
export function splitFamilyUnits(input: IntakeInput, asOf: Date = new Date()): PlannedUnit[] {
  const all = input.units.flatMap((u) => u.members);
  const byKey = new Map(all.map((m) => [m.key, m]));
  const starts = new Map(all.map((m) => [m.key, startsUnit(m, asOf)]));
  const unitIdOf = (m: UnitMember, depth = 0): string => {
    const own = starts.get(m.key);
    if (own) return own.id;
    const parent = m.attachedTo && depth < 5 ? byKey.get(m.attachedTo) : undefined;
    return parent ? unitIdOf(parent, depth + 1) : 'main';
  };

  const groups = new Map<string, UnitMember[]>([['main', []]]);
  const reasons = new Map<string, LinkReason>();
  for (const m of all) {
    const id = unitIdOf(m);
    const s = starts.get(m.key);
    if (s) reasons.set(id, s.reason);
    groups.set(id, [...(groups.get(id) ?? []), m]);
  }
  return [...groups.entries()].map(([id, members]) => {
    const split = id !== 'main';
    const leaderKey = split ? (members.find((m) => starts.get(m.key)) ?? members[0]!).key : undefined;
    const unit: PlannedUnit = {
      kind: split ? 'split' : 'main',
      linkReason: split ? (reasons.get(id) ?? 'split_at_intake') : null,
      memberKeys: members.map((m) => m.key),
      members,
      headKey: '',
      ...(leaderKey ? { leaderKey } : {}),
    };
    unit.headKey = pickHead(unit, input.familyType);
    return unit;
  });
}

/**
 * Head of a unit: the husband of a married couple; else the parent; for caretakers the man, else the woman.
 * A single mother (or father) stays head whoever lives with her, a married couple such as her parents too. A split-off
 * unit falls back to the person who started it.
 */
export function pickHead(unit: Pick<PlannedUnit, 'kind' | 'members' | 'leaderKey'> & Partial<PlannedUnit>, familyType: FamilyType): string {
  const ms = unit.members;
  const adultish = (m: UnitMember) => !isChild(m) || m.key === unit.leaderKey;
  const roleHead = ms.find((m) => m.roleInHousehold === 'head');
  const single = familyType === 'single_mother' || familyType === 'single_father';
  if (unit.kind === 'main' && single && roleHead) return roleHead.key;
  const married = ms.filter((m) => adultish(m) && m.maritalStatus === 'married');
  const husband = married.find((m) => m.gender === 'male' && m.roleInHousehold === 'head') ?? married.find((m) => m.gender === 'male');
  if (husband && married.some((m) => m.gender === 'female')) return husband.key;
  if (unit.kind === 'split') return unit.leaderKey ?? ms[0]!.key;
  if (familyType === 'kin' || familyType === 'nonkin') {
    const adults = ms.filter((m) => !isChild(m));
    return (adults.find((m) => m.gender === 'male') ?? adults.find((m) => m.gender === 'female') ?? roleHead ?? ms[0]!).key;
  }
  return (roleHead ?? ms.find(adultish) ?? ms[0]!).key;
}

/** The household family type of a planned unit: the form's type for main, derived for split units. */
export function unitFamilyType(unit: PlannedUnit, mainType: FamilyType): FamilyType {
  if (unit.kind === 'main') return mainType;
  const hasCouple = unit.members.some((m) => m.maritalStatus === 'married' && m.gender === 'male') && unit.members.some((m) => m.maritalStatus === 'married' && m.gender === 'female');
  if (hasCouple) return 'two_parents';
  const head = unit.members.find((m) => m.key === unit.headKey)!;
  if (unit.members.some(isChild) && unit.members.some((m) => m.key !== head.key && isChild(m))) return head.gender === 'female' ? 'single_mother' : 'single_father';
  return 'no_children';
}

/** The stored role of a member inside its unit (the head is 'head'; a split unit's children are 'child'). */
export function roleInUnit(unit: PlannedUnit, m: UnitMember): RoleInHousehold {
  if (m.key === unit.headKey) return 'head';
  const head = unit.members.find((x) => x.key === unit.headKey)!;
  if (unit.kind === 'split' && m.roleInHousehold === 'other_child') return 'child';
  if (m.roleInHousehold === 'head') return 'other_adult';
  if (unit.kind === 'split' && !isChild(m) && m.maritalStatus === 'married' && head.maritalStatus === 'married' && m.gender !== head.gender) return 'spouse';
  if (unit.kind === 'split' && !isChild(m) && m.roleInHousehold === 'other_adult') return m.relationToHead === 'husband' || m.relationToHead === 'wife' ? 'spouse' : 'other_adult';
  return m.roleInHousehold;
}
