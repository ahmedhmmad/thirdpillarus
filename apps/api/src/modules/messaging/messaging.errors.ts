import { HttpException } from '@nestjs/common';

/**
 * Every refusal of the messaging settings, its HTTP status and the params the web fills into `errors.<code>`
 * (en.json and ar.json). The body is `{ error, message, params }`; `message` is English for logs and API clients.
 * errors.i18n.test.ts checks that each code has an en and an ar text carrying every param as `{param}`.
 * Nothing here ever carries a secret value.
 */
export const MESSAGING_ERRORS = {
  config_changed: { status: 409, params: ['at', 'byName'] },
  credentials_incomplete: { status: 422, params: ['fields'] },
  credentials_invalid: { status: 422, params: ['endpoints'] },
  auth_token_invalid: { status: 422, params: [] },
  signature_self_test_failed: { status: 422, params: [] },
  twilio_unreachable: { status: 503, params: [] },
  secrets_store_unavailable: { status: 503, params: [] },
  activation_failed: { status: 503, params: [] },
  history_not_found: { status: 404, params: [] },
  history_incomplete: { status: 422, params: [] },
  rollback_invalid: { status: 422, params: ['problems'] },
  version_expired: { status: 409, params: ['activatedAt'] },
  sync_failed: { status: 503, params: ['detail'] },
  mapping_template_unusable: { status: 422, params: ['purpose', 'language', 'state'] },
  mapping_sender_unusable: { status: 422, params: ['sender', 'state'] },
  mapping_country_unknown: { status: 404, params: [] },
  reason_required: { status: 422, params: [] },
  consent_person_not_found: { status: 404, params: [] },
  consent_contact_not_on_person: { status: 422, params: [] },
  consent_channel_mismatch: { status: 422, params: ['channels'] },
  confirm_required: { status: 422, params: [] },
  test_message_unusable: { status: 422, params: ['reason'] },
  message_not_found: { status: 404, params: [] },
  message_not_final: { status: 409, params: ['status'] },
  message_action_unsupported: { status: 422, params: ['reason'] },
  production_not_authorized: { status: 403, params: [] },
  cutoff_in_future: { status: 422, params: [] },
  evidence_after_cutoff: { status: 422, params: [] },
  migration_country_required: { status: 422, params: [] },
  dry_run_not_found: { status: 404, params: [] },
  dry_run_stale: { status: 409, params: [] },
  dry_run_not_runnable: { status: 409, params: ['status'] },
  confirm_mismatch: { status: 422, params: ['expected'] },
  nothing_to_run: { status: 422, params: [] },
  batch_not_found: { status: 404, params: [] },
  batch_not_applied: { status: 409, params: ['status'] },
  exception_not_found: { status: 404, params: [] },
  exception_already_resolved: { status: 409, params: [] },
  exception_no_decisions_apply: { status: 422, params: [] },
  exception_person_not_listed: { status: 422, params: [] },
  exception_decision_missing: { status: 422, params: [] },
  exception_not_holder: { status: 422, params: [] },
  quiet_hours_invalid: { status: 422, params: [] },
  country_setting_invalid: { status: 422, params: ['setting'] },
  alert_limit_invalid: { status: 422, params: ['setting', 'max'] },
  retention_setting_invalid: { status: 422, params: ['setting', 'min', 'max'] },
  work_hours_invalid: { status: 422, params: [] },
  message_problem_not_open: { status: 409, params: [] },
  reply_not_open: { status: 409, params: [] },
  timing_not_allowed: { status: 422, params: ['allowed'] },
  template_not_mapped: { status: 422, params: ['purpose'] },
  repeat_not_allowed: { status: 422, params: [] },
  reply_window_closed: { status: 422, params: [] },
  number_opted_out: { status: 422, params: [] },
  inbound_media_not_found: { status: 404, params: [] },
  inbound_not_assignable: { status: 404, params: [] },
  household_country_mismatch: { status: 422, params: [] },
  person_not_in_household: { status: 422, params: [] },
  email_text_no_draft: { status: 409, params: [] },
  email_text_changed: { status: 409, params: [] },
  email_template_not_found: { status: 404, params: [] },
  email_template_name_taken: { status: 409, params: ['name'] },
  email_template_not_ready: { status: 409, params: [] },
  family_email_off: { status: 409, params: [] },
  family_email_no_consent: { status: 422, params: [] },
} as const satisfies Record<string, { status: number; params: readonly string[] }>;

export type MessagingErrorCode = keyof typeof MESSAGING_ERRORS;

/** `{ error, message, params }` with the status of the code. */
export class MessagingError extends HttpException {
  constructor(readonly code: MessagingErrorCode, message: string, params: Record<string, unknown> = {}) {
    super({ error: code, message, params }, MESSAGING_ERRORS[code].status);
  }
}
