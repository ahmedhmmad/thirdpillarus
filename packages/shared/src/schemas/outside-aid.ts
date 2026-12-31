import { z } from 'zod';
import { CURRENCY_CODES } from '../currencies';
import { IsoDateSchema } from './families';

/**
 * Outside aid: what a household already receives from other organisations (Phase 5b, Task 5).
 * Amount is a plain decimal with at most 2 places; it and the currency are given together or not at all.
 * The order of the two dates is checked by the API (400 outside_aid_dates), so a client sees the code.
 */
const amount = z.string().trim().regex(/^\d{1,16}(\.\d{1,2})?$/, 'expected a non-negative decimal amount');
const text = (max: number) => z.string().trim().min(1).max(max);

const fields = {
  organisation: text(200),
  aidType: text(100),
  amount: amount.nullable().optional(),
  currency: z.enum(CURRENCY_CODES).nullable().optional(),
  fromDate: IsoDateSchema,
  toDate: IsoDateSchema.nullable().optional(),
  note: z.string().trim().max(2000).nullable().optional(),
};
const amountPair = (v: { amount?: string | null | undefined; currency?: string | null | undefined }) => (v.amount == null) === (v.currency == null);
const pairMessage = { path: ['currency'], message: 'amount and currency go together' };

export const CreateOutsideAidSchema = z.object(fields).strict().refine(amountPair, pairMessage);
export type CreateOutsideAidInput = z.output<typeof CreateOutsideAidSchema>;

/** A change: only the fields sent are touched; null clears an optional one. */
export const UpdateOutsideAidSchema = z.object(fields).partial().strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'nothing to change' })
  .refine((v) => (v.amount === undefined) === (v.currency === undefined), { path: ['currency'], message: 'amount and currency go together' })
  .refine((v) => v.amount === undefined || amountPair(v), pairMessage);
export type UpdateOutsideAidInput = z.output<typeof UpdateOutsideAidSchema>;

export interface OutsideAidEntry {
  id: string;
  organisation: string;
  aidType: string;
  amount: string | null;
  currency: string | null;
  fromDate: string;
  toDate: string | null;
  note: string | null;
  /** From the registration form: how often it came, and the person it was for (null: the whole family). */
  frequency: string | null;
  givenToName: { ar: string | null; en: string | null } | null;
  createdAt: string;
}
