import { z } from 'zod';

/**
 * The parts of the wakalah wording. `app.wakalah_text_ok` (migration 0112) checks the same list in the database.
 *  - `statement`: the text on the intake form, before the acknowledgement;
 *  - `introSelf` / `introGuardian`, one clause per scope (`orphan`, `rent`, `school`, `other`) and `outro`: the text read aloud when a
 *    wakalah is recorded for one person.
 */
export const WAKALAH_TEXT_FIELDS = ['statement', 'introSelf', 'introGuardian', 'orphan', 'rent', 'school', 'other', 'outro'] as const;
export type WakalahTextField = (typeof WAKALAH_TEXT_FIELDS)[number];

/** What the forms put into a field; without it the text would no longer name the person or the project. */
export const WAKALAH_TEXT_PLACEHOLDERS: Partial<Record<WakalahTextField, string>> = { introSelf: '{name}', introGuardian: '{name}', other: '{project}' };

/** The first placeholder that this part does not fill in, or null: the person would read the braces as they stand. */
export function strayPlaceholder(name: WakalahTextField, text: string): string | null {
  return (text.match(/\{(?:name|project)\}/g) ?? []).find((m) => m !== WAKALAH_TEXT_PLACEHOLDERS[name]) ?? null;
}

const field = (name: WakalahTextField) => {
  const text = z.string().trim().min(1).max(5000).refine((v) => strayPlaceholder(name, v) === null, { message: 'contains a placeholder this part does not fill in' });
  const needed = WAKALAH_TEXT_PLACEHOLDERS[name];
  return needed ? text.refine((v) => v.includes(needed), { message: `must contain ${needed}` }) : text;
};

export const WakalahTextSchema = z
  .object({
    statement: field('statement'),
    introSelf: field('introSelf'),
    introGuardian: field('introGuardian'),
    orphan: field('orphan'),
    rent: field('rent'),
    school: field('school'),
    other: field('other'),
    outro: field('outro'),
  })
  .strict();
export type WakalahText = z.output<typeof WakalahTextSchema>;

/** Both languages, always: a person signs in one of them. */
export const SaveWakalahDraftSchema = z.object({ textEn: WakalahTextSchema, textAr: WakalahTextSchema }).strict();
export type SaveWakalahDraftInput = z.output<typeof SaveWakalahDraftSchema>;

/** `editedAt` is the draft the approver read: if somebody saved it again since, the approval is refused. */
export const ApproveWakalahDraftSchema = z.object({ reference: z.string().trim().min(1).max(500), editedAt: z.string().datetime() }).strict();
export type ApproveWakalahDraftInput = z.output<typeof ApproveWakalahDraftSchema>;

export interface NamePair { nameEn: string | null; nameAr: string | null }

/** One version as the API returns it. `label` and `inUseFrom` are null on the draft; `approvedAt` is null while nobody approved it. */
export interface WakalahWordingVersion {
  id: string;
  label: string | null;
  textEn: WakalahText;
  textAr: WakalahText;
  editedBy: string | null;
  editedByName: NamePair | null;
  editedAt: string;
  /** null on the draft, and on v0.1, which was in use from the beginning */
  inUseFrom: string | null;
  approvedBy: string | null;
  approvedByName: NamePair | null;
  approvedAt: string | null;
  reference: string | null;
}

/** Puts the values into a wording. The replacement is a function, so a `$&` in a name stays as typed. */
export function fillWakalahText(text: string, values: { name?: string; project?: string }): string {
  return text.replace(/\{(name|project)\}/g, (whole, key: 'name' | 'project') => values[key] ?? whole);
}
