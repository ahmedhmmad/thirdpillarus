import { CASH_REQUIRED, CHILD_NOT_YOUNGER, EVACUATION_DATE_FUTURE, EVACUATION_DATE_NOT_EVACUATED, EVACUATION_DATE_REQUIRED, MONTHLY_INCOME_REQUIRED, makeValidatedIntakeSchema, type ResolvedQuestion } from '@bms/shared';
import type { ApiError } from '../../api/client';
import { idState, toPayload, type IntakeForm } from './model';

export interface Problem {
  /** Zod-style path into the payload, e.g. ['units', 0, 'members', 1, 'dob']. */
  path: Array<string | number>;
  /** i18n key; the Zod message itself is never shown. */
  key: string;
}

const EXACT: Record<string, string> = {
  'expected YYYY-MM-DD': 'intake.err.date',
  'not a calendar date': 'intake.err.date',
  'invalid phone number': 'intake.err.phone',
  'invalid id number': 'intake.err.idRange',
  required: 'intake.err.required',
  'required for caretaker families': 'intake.err.required',
  'the wakalah must be acknowledged': 'intake.err.wakalahAck',
  'the privacy notice must be acknowledged': 'intake.err.privacyAck',
  'exactly one member must have the role head': 'intake.err.oneHead',
  'elderly is one person living alone': 'intake.err.elderlyAlone',
  'at least one child is required': 'intake.err.childRequired',
  'the head of a two-parent family is a married man': 'intake.err.twoParentHead',
  'a two-parent family needs the wife': 'intake.err.needWife',
  'the head of a single-mother family is a woman': 'intake.err.motherHead',
  'the head of a single-father family is a man': 'intake.err.fatherHead',
  'the other parent status is required': 'intake.err.parentStatus',
  'explain the status': 'intake.err.explain',
  'otherProject is required when the scope other is chosen': 'intake.err.otherProject',
  'verbal consent needs two witness names': 'intake.err.witnesses',
  'validUntil is in the past': 'intake.err.validUntilPast',
  'scopes must not repeat': 'intake.err.scopes',
};

/** Maps one Zod issue (path and English message) to an i18n key. Unknown messages fall back to a generic localized one. */
export function issueKey(path: ReadonlyArray<string | number>, message: string): string {
  if (message === MONTHLY_INCOME_REQUIRED) return 'intake.err.incomeRequired';
  if (message === CASH_REQUIRED) return 'intake.err.cashRequired';
  if (message === CHILD_NOT_YOUNGER) return 'intake.err.childNotYounger';
  if (message === EVACUATION_DATE_REQUIRED) return 'intake.err.evacuatedOnRequired';
  if (message === EVACUATION_DATE_NOT_EVACUATED) return 'intake.err.evacuatedOnNotEvacuated';
  if (message === EVACUATION_DATE_FUTURE) return 'intake.err.evacuatedOnFuture';
  if (path.includes('wealth')) return 'intake.err.amount';
  const nameParts = path.includes('nameArParts') ? 'intake.err.nameAr' : path.includes('nameEnParts') ? 'intake.err.nameEn' : undefined;
  if (nameParts && !message.includes('at most')) return nameParts;
  if (message === 'required' && path[path.length - 1] === 'idNumber') return 'intake.err.idRequired';
  if (path.includes('scopes')) return 'intake.err.scopes';
  if (message === 'required' && path[path.length - 1] === 'evacuated') return 'intake.err.evacuatedRequired';
  if (EXACT[message]) return EXACT[message]!;
  if (message.startsWith('consent entry missing')) return 'intake.err.consent';
  if (message.endsWith('has no children')) return 'intake.err.noChildren';
  if (/^must be (true|false) for /.test(message)) return 'intake.err.caretakerKind';
  if (message === 'Required' || message.startsWith('Invalid enum value') || message.includes('must contain at least')) return 'intake.err.required';
  return 'intake.err.invalid';
}

/** Client-side check of a submit, with the same schema the API uses. IDs are checked separately (the API seals them at draft save). */
export function validateForm(f: IntakeForm, ctx: { phoneCode: string | undefined; currency: string; includeMedical: boolean; wakalahVersion?: string | undefined; resolved?: Record<string, ResolvedQuestion> | undefined }): Problem[] {
  const out: Problem[] = [];
  if (!f.familyType) out.push({ path: ['familyType'], key: 'intake.err.required' });
  const payload = toPayload(f, { currency: ctx.currency, includeMedical: ctx.includeMedical, withIds: false, wakalahVersion: ctx.wakalahVersion });
  // the payload checked here carries no ID numbers: a person with one typed counts as answered
  const withId = new Set([...f.adults, ...f.children].filter((p) => !p.noId && p.idNumber.trim() !== '').map((p) => p.key));
  const r = makeValidatedIntakeSchema(ctx.phoneCode, ctx.resolved, withId).safeParse(payload);
  if (!r.success) for (const i of r.error.issues) out.push({ path: i.path, key: issueKey(i.path, i.message) });
  const members = [...f.adults, ...f.children];
  members.forEach((p, idx) => {
    if (!p.noId && idState(p.idNumber) === 'invalid') out.push({ path: ['units', 0, 'members', idx, 'idNumber'], key: 'intake.err.idRange' });
  });
  const seen = new Set<string>();
  return out.filter((p) => {
    const k = `${p.path.join('.')}|${p.key}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

export interface DuplicateMatch { householdId: string; refCode: string | null; personName: string; matchedOn: 'id' | 'phone' | 'name_dob' }

export type ApiFailure =
  | { kind: 'duplicates'; matches: DuplicateMatch[] }
  | { kind: 'consent'; personKeys: string[] }
  | { kind: 'id'; memberKey: string }
  | { kind: 'validation'; problems: Problem[] }
  | { kind: 'wakalahChanged' }
  | { kind: 'message'; key: string };

const asObj = (b: unknown): Record<string, unknown> => (b && typeof b === 'object' ? (b as Record<string, unknown>) : {});

/** Turns an API error into something the form can show: never the server's English text. */
export function classifyApiError(e: unknown): ApiFailure {
  const status = (e as ApiError | undefined)?.status;
  const body = asObj((e as ApiError | undefined)?.body);
  const code = typeof body.error === 'string' ? body.error : undefined;
  if (status === 409 && code === 'possible_duplicate') return { kind: 'duplicates', matches: Array.isArray(body.matches) ? (body.matches as DuplicateMatch[]) : [] };
  if (status === 409 && code === 'already_submitted') return { kind: 'message', key: 'intake.api.alreadySubmitted' };
  if (status === 409 && code === 'wakalah_wording_changed') return { kind: 'wakalahChanged' };
  if (code === 'consent_missing') return { kind: 'consent', personKeys: Array.isArray(body.personKeys) ? (body.personKeys as string[]) : [] };
  if (code === 'invalid_id_number') return { kind: 'id', memberKey: typeof body.memberKey === 'string' ? body.memberKey : '' };
  if (code === 'invalid_document_type') return { kind: 'message', key: 'intake.api.invalidDocumentType' };
  if (status === 429 && code === 'staff_intake_rate') return { kind: 'message', key: 'intake.api.tooManyRequests' };
  if (code === 'form_version_unknown') return { kind: 'message', key: 'intake.api.formVersionUnknown' };
  if (code === 'validation_failed' && Array.isArray(body.issues)) {
    return {
      kind: 'validation',
      problems: (body.issues as Array<{ path?: Array<string | number>; message?: string }>).map((i) => ({ path: i.path ?? [], key: issueKey(i.path ?? [], i.message ?? '') })),
    };
  }
  if (status === 404) return { kind: 'message', key: 'intake.api.draftNotFound' };
  if (status === 403) return { kind: 'message', key: 'common.forbidden' };
  return { kind: 'message', key: 'common.error' };
}
