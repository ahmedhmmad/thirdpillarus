/**
 * What one recipient gets of the distribution's items: the same as everyone, except that their own cash amount
 * (distribution_recipients.amount_minor, 0122) replaces the cash item's.
 */
export function itemsFor<T extends { kind: string; amount_minor: string }>(items: T[], ownCash: string | null | undefined): T[] {
  return ownCash === null || ownCash === undefined ? items : items.map((i) => (i.kind === 'cash' ? { ...i, amount_minor: ownCash } : i));
}

export const totalMinor = (items: ReadonlyArray<{ amount_minor: string }>): bigint => items.reduce((s, i) => s + BigInt(i.amount_minor), 0n);
