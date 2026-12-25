import { HttpException } from '@nestjs/common';

/**
 * Every refusal code of Phase 3c (the field app), its HTTP status and the params the app and web fill into `errors.<code>`
 * (en.json and ar.json). The body is `{ error, message, params }`; `message` is English for logs and API clients.
 * errors.i18n.test.ts checks that each code has an en and an ar text carrying every param as `{param}`.
 */
export const FIELD_ERRORS = {
  app_update_required: { status: 426, params: ['minVersion'] },
  client_mismatch: { status: 422, params: ['expected'] },
  device_not_registered: { status: 403, params: [] },
  device_revoked: { status: 403, params: [] },
  device_wipe: { status: 410, params: [] },
  device_other_user: { status: 409, params: ['ownerName'] },
  device_scope: { status: 403, params: ['needsRole'] },
  held_trust_online_only: { status: 409, params: [] },
  field_assistance_conflict: { status: 409, params: [] },
  assistance_not_on_list: { status: 409, params: [] },
  hub_registration_denied: { status: 403, params: [] },
  hub_takeover_needed: { status: 409, params: [] },
  hub_in_use: { status: 409, params: [] },
  hub_changed: { status: 409, params: [] },
  hub_certificate_used: { status: 409, params: [] },
  hub_not_registered: { status: 403, params: [] },
  relay_not_verified: { status: 403, params: [] },
  field_not_assigned: { status: 403, params: [] },
  field_distribution_over: { status: 409, params: [] },
  supervisor_not_allowed: { status: 403, params: [] },
  pin_denied: { status: 403, params: [] },
  pin_locked: { status: 423, params: [] },
  pin_locked_everywhere: { status: 423, params: [] },
  pin_issued: { status: 409, params: [] },
  pin_missing: { status: 409, params: [] },
  package_expired: { status: 409, params: [] },
  package_rate_limited: { status: 429, params: ['max'] },
  package_not_found: { status: 404, params: [] },
  files_pending: { status: 409, params: ['count'] },
  file_not_expected: { status: 409, params: [] },
  file_mismatch: { status: 409, params: ['kind'] },
  file_already_uploaded: { status: 409, params: ['kind'] },
  queue_owner_only: { status: 403, params: ['ownerName', 'needsRole'] },
  queue_signin_denied: { status: 403, params: [] },
  distribution_not_downloadable: { status: 409, params: ['status'] },
  receipt_required: { status: 422, params: [] },
  invalid_cursor: { status: 400, params: [] },
  intake_answers_invalid: { status: 422, params: [] },
  intake_evidence_missing: { status: 422, params: ['count'] },
  intake_kit_unknown: { status: 403, params: [] },
  sync_item_invalid: { status: 422, params: ['problem'] },
  sync_item_failed: { status: 500, params: [] },
} as const satisfies Record<string, { status: number; params: readonly string[] }>;

export type FieldErrorCode = keyof typeof FIELD_ERRORS;

/** `{ error, message, params }` with the status of the code. */
export class FieldError extends HttpException {
  constructor(readonly code: FieldErrorCode, message: string, params: Record<string, unknown> = {}) {
    super({ error: code, message, params }, FIELD_ERRORS[code].status);
  }
}

export const deviceWipe = () =>
  new FieldError('device_wipe', 'This phone was ordered wiped by an administrator. Its saved data will be deleted once the phone is online. Ask a System Admin if you think this is a mistake.');
export const deviceRevoked = () =>
  new FieldError('device_revoked', 'This phone was removed from field work by an administrator, so it cannot download or load anything. Anything already recorded on it is sent for review by itself when the phone is online, and then its saved data is deleted. Not even a System Admin can restore it: use another phone, or reinstall the app so it registers as a new phone.');
/** The one answer for everything a queue-only sign-in may not do, so it says nothing about other people, phones or records. */
export const queueSigninDenied = () =>
  new FieldError('queue_signin_denied', 'This sign-in can only send the records saved on this phone, and only the person who saved them can send them. Sign in as that person on this phone, or ask a Country Manager.');
