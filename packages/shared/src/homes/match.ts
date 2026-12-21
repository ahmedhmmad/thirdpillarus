import { parseAddress, placeKey, type UnitKind } from './normalize';

export const HOME_SHARES_WITH = ['none', 'related', 'unrelated'] as const;
export type HomeSharesWith = (typeof HOME_SHARES_WITH)[number];
export type HomeStrength = 'high' | 'medium';
/** Why a pair was suggested; the screen shows each one. */
export const HOME_MATCH_REASONS = ['same_area', 'same_name', 'same_units', 'unit_digits_swapped', 'unit_one_edit', 'name_similar', 'both_share'] as const;
export type HomeMatchReason = (typeof HOME_MATCH_REASONS)[number];

export interface HomeCandidate {
  id: string;
  governorate?: string | null;
  area?: string | null;
  details?: string | null;
  /** housing.sharesWith; missing (not asked yet) reads as unknown. */
  sharesWith?: HomeSharesWith | null;
}
export interface HomeMatch { strength: HomeStrength; reasons: HomeMatchReason[] }
export interface HomePair extends HomeMatch { a: string; b: string }

export function editDistance(x: string, y: string): number {
  let prev = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i++) {
    const cur = [i];
    for (let j = 1; j <= y.length; j++) cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (x[i - 1] === y[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[y.length]!;
}

const swapped = (x: string, y: string) => x !== y && x.length === y.length && [...x].sort().join('') === [...y].sort().join('');
const shares = (s: HomeSharesWith | null | undefined) => s === 'related' || s === 'unrelated';

/**
 * Two addresses as one home, or null. They need the same governorate and area, then:
 *  - High: the name matches and every unit number is equal;
 *  - Medium: the name matches and one unit number differs only by swapped digits (12↔21) or by one edit (numbers of 2+ characters:
 *    "3" vs "4" is another floor, not a typing mistake); or the name is within 2 edits and the units are equal.
 * Both families saying another family shares the home raises Medium to High. The two must name the same unit kinds.
 */
export function matchHomes(a: HomeCandidate, b: HomeCandidate): HomeMatch | null {
  const gov = placeKey(a.governorate);
  const area = placeKey(a.area);
  if (!gov || !area || gov !== placeKey(b.governorate) || area !== placeKey(b.area)) return null;
  const pa = parseAddress(a.details);
  const pb = parseAddress(b.details);
  if (!pa.name || !pb.name) return null;
  const ka = Object.keys(pa.units).sort();
  if (ka.join() !== Object.keys(pb.units).sort().join()) return null;
  const diffs = (ka as UnitKind[]).filter((k) => pa.units[k] !== pb.units[k]);
  const reasons: HomeMatchReason[] = ['same_area'];
  let strength: HomeStrength;
  if (pa.name === pb.name && diffs.length === 0) {
    strength = 'high';
    reasons.push('same_name');
    if (ka.length > 0) reasons.push('same_units');
  } else if (pa.name === pb.name && diffs.length === 1) {
    const x = pa.units[diffs[0]!]!;
    const y = pb.units[diffs[0]!]!;
    if (swapped(x, y)) reasons.push('same_name', 'unit_digits_swapped');
    else if (Math.min(x.length, y.length) >= 2 && editDistance(x, y) <= 1) reasons.push('same_name', 'unit_one_edit');
    else return null;
    strength = 'medium';
  } else if (diffs.length === 0 && editDistance(pa.name, pb.name) <= 2 && Math.min(pa.name.length, pb.name.length) > 3) {
    strength = 'medium';
    reasons.push('name_similar');
    if (ka.length > 0) reasons.push('same_units');
  } else return null;
  if (shares(a.sharesWith) && shares(b.sharesWith)) {
    strength = 'high';
    reasons.push('both_share');
  }
  return { strength, reasons };
}

/** Every matching pair (a < b), grouped by governorate and area; with `onlyId`, only the pairs that include that household. */
export function findHomePairs(list: HomeCandidate[], onlyId?: string): HomePair[] {
  const groups = new Map<string, HomeCandidate[]>();
  for (const h of list) {
    const k = `${placeKey(h.governorate)}|${placeKey(h.area)}`;
    groups.set(k, [...(groups.get(k) ?? []), h]);
  }
  const out: HomePair[] = [];
  for (const g of groups.values()) {
    for (let i = 0; i < g.length; i++) {
      for (let j = i + 1; j < g.length; j++) {
        const [x, y] = g[i]!.id < g[j]!.id ? [g[i]!, g[j]!] : [g[j]!, g[i]!];
        if (onlyId && x.id !== onlyId && y.id !== onlyId) continue;
        const m = matchHomes(x, y);
        if (m) out.push({ a: x.id, b: y.id, ...m });
      }
    }
  }
  return out;
}
