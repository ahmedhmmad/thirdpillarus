import { HOUSEHOLD_FIELDS, PERSON_FIELDS, type Condition, type ConditionOp, type FieldDef } from '@bms/shared';

export type Scope = 'person' | 'household';
export const fieldsOf = (scope: Scope): ReadonlyArray<FieldDef> => (scope === 'person' ? PERSON_FIELDS : HOUSEHOLD_FIELDS);
export const fieldOf = (scope: Scope, id: string): FieldDef | undefined => fieldsOf(scope).find((f) => f.id === id);

/** Where a rule value is chosen from a list (tag keys, program ids) rather than typed. */
export const pickerOf = (fieldId: string): 'tag' | 'program' | null => (fieldId === 'tags' || fieldId === 'headTags' ? 'tag' : fieldId === 'enrolments' ? 'program' : null);

/** A condition for a field, with the first operator it allows and an empty value of the right kind. */
export function blankCondition(scope: Scope, fieldId?: string): Condition {
  const f = (fieldId ? fieldOf(scope, fieldId) : undefined) ?? fieldsOf(scope)[0]!;
  const op = f.ops[0]!;
  return { field: f.id, op, value: defaultValue(f, op) };
}

export function defaultValue(f: FieldDef, op: ConditionOp): Condition['value'] {
  if (op === 'is_one_of') return [];
  if (f.type === 'boolean') return true;
  return '';
}

/** The condition after the operator changed: a list for "is one of", a single value otherwise. */
export function withOp(c: Condition, op: ConditionOp): Condition {
  if (op === 'is_one_of') return { ...c, op, value: Array.isArray(c.value) ? c.value : c.value === '' ? [] : [String(c.value)] };
  return { ...c, op, value: Array.isArray(c.value) ? (c.value[0] ?? '') : c.value };
}

/** What is sent: numbers as numbers, lists trimmed. A value left empty is reported by index so the editor can say which row. */
export function toRules(scope: Scope, conds: Condition[]): { rules: Condition[]; badIndex: number | null } {
  const rules: Condition[] = [];
  for (let i = 0; i < conds.length; i += 1) {
    const c = conds[i]!;
    const f = fieldOf(scope, c.field);
    let value: Condition['value'] = c.value;
    if (Array.isArray(value)) {
      value = value.map((v) => v.trim()).filter(Boolean);
      if (value.length === 0) return { rules, badIndex: i };
    } else if (f?.type === 'number') {
      const n = typeof value === 'number' ? value : Number(String(value).trim());
      if (String(value).trim() === '' || !Number.isFinite(n)) return { rules, badIndex: i };
      value = n;
    } else if (typeof value === 'string') {
      value = value.trim();
      if (value === '') return { rules, badIndex: i };
    }
    rules.push({ field: c.field, op: c.op, value });
  }
  return { rules, badIndex: null };
}
