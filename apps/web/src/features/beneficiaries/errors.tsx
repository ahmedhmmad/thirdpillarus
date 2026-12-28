import { useTranslation } from 'react-i18next';
import type { z } from 'zod';
import { Money, type CurrencyCode } from '@bms/shared';
import { ApiError } from '../../api/client';
import { formatMoney, type Lang } from '../../i18n/format';
import { Field, type FieldA11y } from '../../ui/Field';

const MESSAGES: Record<string, string> = {
  'name_ar or name_en is required': 'beneficiaries.err.name',
  'invalid phone number': 'beneficiaries.err.phone',
  'expected YYYY-MM-DD': 'beneficiaries.err.date',
  'not a calendar date': 'beneficiaries.err.date',
  'nothing to change': 'beneficiaries.err.nothing',
  'verbal consent needs two witness names': 'beneficiaries.err.witnesses',
  'validUntil is before validFrom': 'beneficiaries.err.validUntil',
  'validUntil is in the past': 'beneficiaries.err.validUntil',
  'scopes must not repeat': 'beneficiaries.err.scopes',
  'expected a decimal': 'beneficiaries.err.decimal',
  'must be > 0': 'beneficiaries.err.decimal',
  'expected a non-negative decimal amount': 'intake.err.amount',
  Required: 'beneficiaries.err.required',
};

/** Maps a Zod issue (path and English message) to an i18n key. The Zod text itself is never shown. */
export function issueKey(path: ReadonlyArray<string | number>, message: string): string {
  if (MESSAGES[message]) return MESSAGES[message]!;
  if (message.startsWith('otherProject is required')) return 'beneficiaries.err.otherProject';
  if (path.includes('reason') || path.includes('body') || path.includes('reference') || path.includes('detail')) return 'beneficiaries.err.text';
  if (path.includes('scopes')) return 'beneficiaries.err.scopes';
  if (message.startsWith('Invalid enum value') || message.includes('must contain at least')) return 'beneficiaries.err.required';
  return 'beneficiaries.err.invalid';
}

/** Checks a value with a shared schema; returns the first problem of each field as an i18n key. */
export function check<S extends z.ZodTypeAny>(schema: S, value: unknown): { ok: true; data: z.output<S> } | { ok: false; errors: Record<string, string> } {
  const r = schema.safeParse(value);
  if (r.success) return { ok: true, data: r.data };
  const errors: Record<string, string> = {};
  for (const i of r.error.issues) {
    const k = String(i.path[0] ?? '_');
    if (!errors[k]) errors[k] = issueKey(i.path, i.message);
  }
  return { ok: false, errors };
}

const CODES: Record<string, string> = {
  invalid_id_number: 'beneficiaries.err.idNumber',
  name_required: 'beneficiaries.err.name',
  head_deceased: 'beneficiaries.err.headDeceased',
  child_not_younger: 'beneficiaries.err.childNotYounger',
  minor_cannot_sign: 'beneficiaries.err.minorSign',
  not_guardian_of_minor: 'beneficiaries.err.notGuardian',
  inactive_document_type: 'beneficiaries.err.inactiveType',
  not_pending_upload: 'beneficiaries.err.notPending',
  content_type_mismatch: 'beneficiaries.err.contentTypeMismatch',
  size_mismatch: 'beneficiaries.err.sizeMismatch',
  not_uploaded: 'beneficiaries.err.notUploaded',
  possible_duplicate: 'beneficiaries.err.duplicate',
  'wakalah already revoked': 'beneficiaries.err.alreadyRevoked',
  wakalah_revoked: 'beneficiaries.err.alreadyRevoked',
  wakalah_not_found: 'beneficiaries.err.notFound',
  person_not_found: 'beneficiaries.err.notFound',
  held_balance: 'beneficiaries.err.heldBalance',
  held_handovers_waiting: 'ledger.err.heldHandoversWaiting',
  wakalah_no_draft: 'zakat.wording.err.noDraft',
  wakalah_draft_changed: 'zakat.wording.err.draftChanged',
  outside_aid_dates: 'outsideAid.err.dates',
  erasure_ref_mismatch: 'erasure.err.refMismatch',
  erasure_already_open: 'erasure.err.alreadyOpen',
  erasure_not_waiting: 'erasure.err.notWaiting',
  household_erased: 'erasure.err.erased',
  'no id number on file': 'beneficiaries.err.noId',
  no_assessment: 'beneficiaries.err.noAssessment',
  no_settings: 'beneficiaries.err.noSettings',
  invalid_answers: 'beneficiaries.err.invalidAnswers',
  'person not found': 'beneficiaries.err.notFound',
  'wakalah not found': 'beneficiaries.err.notFound',
};

export const bodyOf = (e: unknown): Record<string, unknown> => {
  const b = e instanceof ApiError ? e.body : undefined;
  return b && typeof b === 'object' ? (b as Record<string, unknown>) : {};
};

/** The i18n key for an API failure. Never the server's English text. */
export function errorKey(e: unknown): string {
  if (!(e instanceof ApiError)) return 'common.error';
  const body = bodyOf(e);
  const code = typeof body.error === 'string' ? body.error : undefined;
  if (code && CODES[code]) return CODES[code]!;
  if (code === 'validation_failed' && Array.isArray(body.issues)) {
    const i = (body.issues as Array<{ path?: Array<string | number>; message?: string }>)[0];
    return issueKey(i?.path ?? [], i?.message ?? '');
  }
  if (e.status === 403) return 'common.forbidden';
  if (e.status === 404) return 'beneficiaries.err.notFound';
  return 'common.error';
}

/** Values the error's i18n text needs, filled from the API's structured fields (held_balance: the amounts still held). */
export function errorVars(e: unknown, lang: Lang): Record<string, string> {
  const body = bodyOf(e);
  if (body.error === 'held_balance' && Array.isArray(body.balances)) {
    const amounts = (body.balances as Array<{ currency: CurrencyCode; amount: string }>).map((b) => formatMoney(Money.parse(b.amount, b.currency), lang));
    return { amounts: amounts.join(lang === 'ar' ? '، ' : ', ') };
  }
  if (body.error === 'held_handovers_waiting') return { action: 'revoke', count: String((body.params as { count?: number } | undefined)?.count ?? '') };
  return {};
}

export interface DuplicateMatch { personId: string; householdId: string; refCode: string | null; personName: string }
export const duplicatesOf = (e: unknown): DuplicateMatch[] | null =>
  e instanceof ApiError && e.status === 409 && bodyOf(e).error === 'possible_duplicate' && Array.isArray(bodyOf(e).matches) ? (bodyOf(e).matches as DuplicateMatch[]) : null;

/** Field whose problem (an i18n key) is shown under it and tied to the control with aria-invalid and aria-describedby. */
export function EField({ id, label, err, children }: { id: string; label: string; err?: string | undefined; children: (id: string, a11y: FieldA11y) => React.ReactNode }) {
  const { t } = useTranslation();
  return <Field id={id} label={label} error={err ? t(err) : undefined}>{children}</Field>;
}

export function Problem({ k, vars }: { k: string | null | undefined; vars?: Record<string, string> }) {
  const { t } = useTranslation();
  return k ? <p role="alert" className="error">{t(k, vars)}</p> : null;
}
