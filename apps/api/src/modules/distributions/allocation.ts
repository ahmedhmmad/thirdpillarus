/**
 * Partner allocation, pure (Phase 3b plan call 8). Groups are whole households in server receive order; funders are tried in
 * position order, Third Pillar (budgetMinor null) last. A zakat budget covers a group only when every event of the group is
 * zakat; a sadaqah budget covers any group. A group that does not fit what is left of a budget goes to the next funder.
 * Nothing here changes an event's fund, and the same input always gives the same output.
 */
export type Fund = 'zakat' | 'sadaqah';
export interface Group { householdId: string; receivedAt: string; events: { id: string; amountMinor: bigint; fund: Fund }[] }
export interface Funder { fundingId: string; fund: Fund; budgetMinor: bigint | null }

export interface Allocation {
  placements: { householdId: string; fundingId: string }[];
  /** What is left of each funder that has a budget (Third Pillar has none and is left out). */
  unspent: Record<string, bigint>;
}

export function allocate(groups: Group[], funders: Funder[]): Allocation {
  const left = new Map<string, bigint | null>(funders.map((f) => [f.fundingId, f.budgetMinor]));
  const ordered = [...groups].sort((a, b) =>
    a.receivedAt < b.receivedAt ? -1 : a.receivedAt > b.receivedAt ? 1 : a.householdId < b.householdId ? -1 : a.householdId > b.householdId ? 1 : 0);
  const placements: Allocation['placements'] = [];
  for (const g of ordered) {
    const total = g.events.reduce((s, e) => s + e.amountMinor, 0n);
    const allZakat = g.events.every((e) => e.fund === 'zakat');
    for (const f of funders) {
      const remaining = left.get(f.fundingId)!;
      if (f.budgetMinor === null) {
        placements.push({ householdId: g.householdId, fundingId: f.fundingId });
        break;
      }
      if (f.fund === 'zakat' && !allZakat) continue;
      if (total > remaining!) continue;
      left.set(f.fundingId, remaining! - total);
      placements.push({ householdId: g.householdId, fundingId: f.fundingId });
      break;
    }
  }
  const unspent: Record<string, bigint> = {};
  for (const f of funders) if (f.budgetMinor !== null) unspent[f.fundingId] = left.get(f.fundingId)!;
  return { placements, unspent };
}
