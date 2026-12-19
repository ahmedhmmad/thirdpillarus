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
  hub_registration_denied: { status: 403, params: [] },
  pin_denied: { status: 403, params: [] },
  pin_locked: { status: 423, params: [] },
  pin_issued: { status: 409, params: [] },
  package_expired: { status: 409, params: [] },
  package_rate_limited: { status: 429, params: ['max'] },
  package_not_found: { status: 404, params: [] },
  files_pending: { status: 409, params: ['count'] },
  file_not_expected: { status: 409, params: [] },
  file_mismatch: { status: 409, params: ['kind'] },
  file_already_uploaded: { status: 409, params: ['kind'] },
  queue_owner_only: { status: 403, params: ['ownerName', 'needsRole'] },
  distribution_not_downloadable: { status: 409, params: ['status'] },
  receipt_required: { status: 422, params: [] },
  invalid_cursor: { status: 400, params: [] },
  sync_item_invalid: { status: 422, params: ['problem'] },
} as const satisfies Record<string, { status: number; params: readonly string[] }>;

export type FieldErrorCode = keyof typeof FIELD_ERRORS;

/** `{ error, message, params }` with the status of the code. */
export class FieldError extends HttpException {
  constructor(readonly code: FieldErrorCode, message: string, params: Record<string, unknown> = {}) {
    super({ error: code, message, params }, FIELD_ERRORS[code].status);
  }
}
