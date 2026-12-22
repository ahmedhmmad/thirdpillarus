import { z } from 'zod';
import { uuidSchema } from './common';
import type { ConditionOp } from '../rules/engine';
import { HOUSEHOLD_FIELDS, PERSON_FIELDS, type FieldDef } from '../rules/facts';

/** Operators each kind of rule may use (Global Constraints). A condition must also use an operator its field allows. */
export const TAG_OPS: ReadonlyArray<ConditionOp> = ['is', 'includes', 'at_most', 'more_than'];
export const PROGRAM_OPS: ReadonlyArray<ConditionOp> = ['is', 'includes', 'does_not_include', 'is_one_of'];

const conditionValue = z.union([z.string().trim().min(1).max(200), z.number().finite(), z.boolean(), z.array(z.string().trim().min(1).max(200)).min(1).max(50)]);

function rulesSchema(fields: ReadonlyArray<FieldDef>, ops: ReadonlyArray<ConditionOp>) {
  const cond = z.object({ field: z.string().max(50), op: z.enum(['is', 'includes', 'at_most', 'more_than', 'does_not_include', 'is_one_of']), value: conditionValue })
    .strict()
    .superRefine((c, ctx) => {
      const f = fields.find((x) => x.id === c.field);
      if (!f) { ctx.addIssue({ code: 'custom', path: ['field'], message: `Unknown field "${c.field}". Pick a field from the list.` }); return; }
      if (!ops.includes(c.op) || !f.ops.includes(c.op)) ctx.addIssue({ code: 'custom', path: ['op'], message: `The operator "${c.op}" cannot be used with "${f.labelEn}".` });
      if ((c.op === 'is_one_of') !== Array.isArray(c.value)) ctx.addIssue({ code: 'custom', path: ['value'], message: 'Only "is one of" takes a list of values.' });
    });
  return z.array(cond).max(20);
}
export const TagRulesSchema = rulesSchema(PERSON_FIELDS, TAG_OPS);
export const ProgramRulesSchema = rulesSchema(HOUSEHOLD_FIELDS, PROGRAM_OPS);

export const TagSchema = z.object({
  id: z.string().uuid(), key: z.string(), nameEn: z.string(), nameAr: z.string(), scope: z.literal('person'),
  rules: TagRulesSchema, active: z.boolean(), updatedAt: z.string(),
  /** People holding the tag now (within the caller's countries). */
  count: z.number().int(),
});
export type Tag = z.infer<typeof TagSchema>;

const tagName = z.string().trim().min(1).max(100);
export const CreateTagSchema = z.object({
  key: z.string().trim().regex(/^[a-z][a-z0-9_]{0,49}$/, 'lowercase letters, digits and underscores, starting with a letter'),
  nameEn: tagName, nameAr: tagName, rules: TagRulesSchema, active: z.boolean().default(true),
}).strict();
export type CreateTagInput = z.output<typeof CreateTagSchema>;
export const PatchTagSchema = z.object({ nameEn: tagName.optional(), nameAr: tagName.optional(), rules: TagRulesSchema.optional(), active: z.boolean().optional() }).strict();
export type PatchTagInput = z.output<typeof PatchTagSchema>;

export const TestTagSchema = z.object({ personId: uuidSchema, rules: TagRulesSchema }).strict();
export type TestTagInput = z.output<typeof TestTagSchema>;

export const ProgramRulesBodySchema = z.object({ rules: ProgramRulesSchema }).strict();
export type ProgramRulesBody = z.output<typeof ProgramRulesBodySchema>;
export const TestProgramRulesSchema = z.object({ householdId: uuidSchema, rules: ProgramRulesSchema }).strict();
export type TestProgramRulesInput = z.output<typeof TestProgramRulesSchema>;

/** A rule test: whether every condition holds, and each condition's result ('unknown' when the fact is not known or not visible). */
export type RuleTestResult = {
  ok: boolean; results: { cond: { field: string; op: ConditionOp; value: unknown }; met: boolean | 'unknown' }[];
  /** Only for a caller who holds `medical`: the person was evacuated, no date is recorded, and a rule reads months since evacuation. */
  evacuationDateMissing?: boolean;
  /** Only for a program rule: what the rules read about the family (HOUSEHOLD_FIELDS). Medical facts are null without `medical`. */
  facts?: Record<string, unknown>;
};
/**
 * GET /api/programs/rules: the catalogue's "Families suggested by" and "Partners". `tagNames` names the tags the rules use, for readers without the
 * `tags` permission; `partners` has the names of the partners that fund each program.
 */
export type AllProgramRules = { rules: Record<string, z.output<typeof ProgramRulesSchema>>; tagNames: Record<string, { nameEn: string; nameAr: string }>; partners: Record<string, string[]> };
export type ProgramRules = { programId: string; rules: z.output<typeof ProgramRulesSchema>; updatedAt: string | null };
