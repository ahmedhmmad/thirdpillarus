/** The rule engine shared by tags and program rules: a list of conditions that must all hold against a bag of facts. */
export type ConditionOp = 'is' | 'includes' | 'at_most' | 'more_than' | 'does_not_include' | 'is_one_of';
export type Condition = { field: string; op: ConditionOp; value: string | number | boolean | string[] };
export type CondResult = { cond: Condition; met: boolean | 'unknown' };

const isMissing = (v: unknown): boolean => v === undefined || v === null;

function check(c: Condition, fact: unknown): boolean {
  const list = (): unknown[] => (Array.isArray(fact) ? fact : [fact]);
  switch (c.op) {
    case 'is': return fact === c.value;
    case 'includes': return list().includes(c.value);
    case 'does_not_include': return !list().includes(c.value);
    case 'is_one_of': return Array.isArray(c.value) && c.value.some((v) => fact === v);
    case 'at_most': return typeof fact === 'number' && typeof c.value === 'number' && fact <= c.value;
    case 'more_than': return typeof fact === 'number' && typeof c.value === 'number' && fact > c.value;
  }
}

/**
 * Every condition must hold. A fact that is absent (undefined or null) gives 'unknown' and the whole result is false,
 * so program fit can show a ? instead of a yes or no.
 */
export function evaluate(conds: Condition[], facts: Record<string, unknown>): { ok: boolean; results: CondResult[] } {
  const results: CondResult[] = conds.map((cond) => {
    const fact = facts[cond.field];
    return { cond, met: isMissing(fact) ? 'unknown' : check(cond, fact) };
  });
  return { ok: results.every((r) => r.met === true), results };
}
