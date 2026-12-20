import { FORM_QUESTIONS, resolveForm, type FormName, type FormOverrides, type FormQuestion, type FormSection } from '@bms/shared';

export const SECTIONS: readonly FormSection[] = ['household', 'members', 'contact', 'income', 'medical'];

/** The questions an admin sees: the ones some form asks today (a question no form asks yet has nothing to edit). */
export const EDITABLE: readonly FormQuestion[] = FORM_QUESTIONS.filter((q) => q.forms.length > 0);

/** The form a row speaks for: the public form where it asks the question (the one families see), else staff intake. */
export const formOf = (q: FormQuestion): FormName => (q.forms.includes('public') ? 'public' : 'staff');

const DEFAULTS = { public: resolveForm({}, 'public'), staff: resolveForm({}, 'staff') };

/** The row as the admin edits it: the catalog default for its form, then the override on top (an override label may be blank while typing). */
export function rowOf(q: FormQuestion, overrides: FormOverrides) {
  const base = resolveForm(overrides, formOf(q))[q.id]!;
  const own = Object.prototype.hasOwnProperty.call(overrides, q.id) ? overrides[q.id] : undefined;
  const def = DEFAULTS[formOf(q)][q.id]!;
  return {
    labelEn: own?.labelEn ?? def.labelEn,
    labelAr: own?.labelAr ?? def.labelAr,
    required: base.required,
    defaultRequired: def.required,
    /** An unconditional lock whose default is required: the switch cannot move. A conditional lock is never switched either. */
    fixed: Boolean(q.locked && (q.locked.conditional || def.required)),
  };
}

/**
 * What is saved: blank labels and values equal to the default are dropped, so a draft holds only real changes, and a
 * locked question is never sent below its default (the server refuses that).
 */
export function clean(overrides: FormOverrides): FormOverrides {
  const out: FormOverrides = {};
  for (const q of EDITABLE) {
    const o = Object.prototype.hasOwnProperty.call(overrides, q.id) ? overrides[q.id] : undefined;
    if (!o) continue;
    const def = DEFAULTS[formOf(q)][q.id]!;
    const labelEn = o.labelEn?.trim();
    const labelAr = o.labelAr?.trim();
    const row: FormOverrides[string] = {};
    if (labelEn && labelEn !== def.labelEn) row.labelEn = labelEn;
    if (labelAr && labelAr !== def.labelAr) row.labelAr = labelAr;
    if (o.required !== undefined && o.required !== def.required && !(q.locked && def.required) && !q.locked?.conditional) row.required = o.required;
    if (Object.keys(row).length > 0) out[q.id] = row;
  }
  return out;
}

/** How many questions differ between the draft and what is published. */
export function changedIds(draft: FormOverrides, published: FormOverrides): string[] {
  const a = clean(draft);
  const b = clean(published);
  return Object.keys({ ...a, ...b }).filter((id) => JSON.stringify(a[id] ?? null) !== JSON.stringify(b[id] ?? null));
}
