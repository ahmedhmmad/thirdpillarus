import { describe, expect, it } from 'vitest';
import { allocate, type Funder, type Group } from './allocation';

const ev = (id: string, amount: bigint, fund: 'zakat' | 'sadaqah' = 'zakat') => ({ id, amountMinor: amount, fund });
const group = (n: number, fund: 'zakat' | 'sadaqah' = 'zakat', amount = 10000n): Group => ({
  householdId: `h${n}`, receivedAt: `2030-01-01T00:00:0${n}Z`, events: [ev(`e${n}`, amount, fund)],
});
const A: Funder = { fundingId: 'A', fund: 'zakat', budgetMinor: 25000n };
const B: Funder = { fundingId: 'B', fund: 'sadaqah', budgetMinor: 15000n };
const TP: Funder = { fundingId: 'TP', fund: 'sadaqah', budgetMinor: null };
const where = (r: ReturnType<typeof allocate>) => Object.fromEntries(r.placements.map((p) => [p.householdId, p.fundingId]));

describe('allocate', () => {
  it('fills zakat partner A, then sadaqah partner B, then Third Pillar, whole families only', () => {
    const groups = [group(1), group(2, 'sadaqah'), group(3), group(4), group(5), group(6)];
    const r = allocate(groups, [A, B, TP]);
    expect(where(r)).toEqual({ h1: 'A', h2: 'B', h3: 'A', h4: 'TP', h5: 'TP', h6: 'TP' });
    expect(r.unspent).toEqual({ A: 5000n, B: 5000n });
  });

  it('a partner that pays for a number of families covers whole families until the number is reached', () => {
    const P: Funder = { fundingId: 'P', fund: 'sadaqah', budgetMinor: null, familiesLimit: 2 };
    const r = allocate([group(1, 'zakat', 90000n), group(2), group(3)], [P, TP]);
    expect(where(r)).toEqual({ h1: 'P', h2: 'P', h3: 'TP' });
    expect(r.unspent).toEqual({});
    expect(where(allocate([group(1, 'sadaqah'), group(2)], [{ ...P, fund: 'zakat', familiesLimit: 1 }, TP]))).toEqual({ h1: 'TP', h2: 'P' });
  });

  it('moves a household whose events together do not fit whole to the next funder', () => {
    const g: Group = { householdId: 'h1', receivedAt: '2030-01-01T00:00:01Z', events: [ev('c1', 10000n), ev('c2', 10000n)] };
    const r = allocate([g], [{ ...A, budgetMinor: 15000n }, TP]);
    expect(where(r)).toEqual({ h1: 'TP' });
    expect(r.unspent).toEqual({ A: 15000n });
  });

  it('a zakat budget does not take a household that has a sadaqah event', () => {
    const g: Group = { householdId: 'h1', receivedAt: '2030-01-01T00:00:01Z', events: [ev('c1', 5000n), ev('c2', 5000n, 'sadaqah')] };
    expect(where(allocate([g], [A, B, TP]))).toEqual({ h1: 'B' });
  });

  it('leaves unspent budget when budgets exceed the total, never negative', () => {
    const r = allocate([group(1), group(2)], [{ ...A, budgetMinor: 1000000n }, { ...B, budgetMinor: 500000n }, TP]);
    expect(where(r)).toEqual({ h1: 'A', h2: 'A' });
    expect(r.unspent).toEqual({ A: 980000n, B: 500000n });
    expect(Object.values(r.unspent).every((v) => v >= 0n)).toBe(true);
  });

  it('is identical on a second run and does not depend on the order the groups arrive in', () => {
    const groups = [group(1), group(2, 'sadaqah'), group(3), group(4)];
    const once = allocate(groups, [A, B, TP]);
    expect(allocate(groups, [A, B, TP])).toEqual(once);
    expect(allocate([...groups].reverse(), [A, B, TP])).toEqual(once);
  });

  it('orders by receive time, so the earlier family gets the budget', () => {
    const late: Group = { householdId: 'a', receivedAt: '2030-01-02T00:00:00Z', events: [ev('x', 10000n)] };
    const early: Group = { householdId: 'z', receivedAt: '2030-01-01T00:00:00Z', events: [ev('y', 10000n)] };
    expect(where(allocate([late, early], [{ ...A, budgetMinor: 10000n }, TP]))).toEqual({ z: 'A', a: 'TP' });
  });
});
