import { HttpException } from '@nestjs/common';

/**
 * Every refusal code of Phase 3b, its HTTP status and the params the web fills into `errors.<code>`
 * (en.json and ar.json). The body is `{ error, message, params }`; `message` is English for logs and API clients.
 * errors.i18n.test.ts checks that each code has an en and an ar text carrying every param as `{param}`.
 */
export const DISTRIBUTION_ERRORS = {
  // Locations and partners (Task 2)
  map_url_invalid: { status: 422, params: ['allowedHosts'] },
  location_inactive: { status: 422, params: ['locationName'] },
  partner_incomplete: { status: 422, params: ['fields'] },
  partner_document_type: { status: 422, params: [] },
  // Distributions and recipients (Task 4)
  program_country: { status: 422, params: ['programName', 'countryName'] },
  partner_not_linked: { status: 422, params: ['partnerName', 'programName'] },
  not_eligible_for_fund: { status: 422, params: ['names'] },
  no_wakalah_for_distribution: { status: 422, params: ['names'] },
  held_handovers_waiting: { status: 409, params: ['names', 'count'] },
  insufficient_balance: { status: 409, params: ['names'] },
  // One family's own cash amount
  amount_needs_cash: { status: 422, params: [] },
  amount_fixed: { status: 409, params: [] },
  distribution_closed: { status: 409, params: ['needsPermission'] },
  distribution_cancelled: { status: 409, params: [] },
  // The day itself: only the staff list changes, unless a lead makes an emergency edit with a reason
  distribution_live: { status: 409, params: ['needsPermission'] },
  emergency_not_live: { status: 409, params: [] },
  emergency_date_past: { status: 422, params: ['minDate'] },
  date_fixed_collected: { status: 409, params: ['date'] },
  cancel_collected: { status: 409, params: [] },
  person_deceased: { status: 422, params: ['names'] },
  staff_not_assigned: { status: 403, params: ['distributionRef'] },
  household_in_distribution: { status: 409, params: ['householdRef'] },
  // Only families enrolled in the distribution's program are listed (spec §5 program check; one-time programs excepted).
  not_enrolled_in_program: { status: 422, params: ['names', 'programName'] },
  // Digital IDs (Task 5)
  household_inactive: { status: 422, params: ['householdRef'] },
  token_reissue_closed: { status: 409, params: ['distributionRef'] },
  // Holders and digital IDs (Phase 4b)
  holder_invalid: { status: 422, params: ['householdRef'] },
  spouse_cards_off: { status: 422, params: [] },
  token_revoked: { status: 409, params: [] },
  holder_needed: { status: 422, params: ['householdRef'] },
  no_digital_id: { status: 404, params: ['householdRef'] },
  digital_id_not_found: { status: 404, params: [] },
  // Collections (Task 6)
  already_collected: { status: 409, params: ['at', 'stationName', 'staffName'] },
  not_started: { status: 409, params: ['date'] },
  collection_window_closed: { status: 409, params: ['until'] },
  identity_not_checked: { status: 422, params: [] },
  station_reason_required: { status: 422, params: ['stationName'] },
  collection_id_reused: { status: 409, params: [] },
  not_assigned: { status: 403, params: ['distributionRef'] },
  held_duplicate_blocked: { status: 409, params: [] },
  override_needs_lead: { status: 403, params: ['needsPermission'] },
  deny_reason_required: { status: 422, params: [] },
  recipient_not_waiting: { status: 409, params: ['status'] },
  not_scheduled: { status: 409, params: [] },
  collector_not_in_household: { status: 422, params: [] },
  offline_mode_not_here: { status: 422, params: [] },
  not_marked: { status: 409, params: ['status'] },
  no_head_of_household: { status: 422, params: ['householdRef'] },
  // Scan (Task 7)
  scan_rate_limited: { status: 429, params: ['limit'] },
  // Sheets (Task 8)
  document_not_signed_sheet: { status: 422, params: [] },
  sheet_not_found: { status: 404, params: [] },
  sheet_removed: { status: 409, params: [] },
  partner_document_not_owned: { status: 422, params: [] },
  distribution_not_found: { status: 404, params: [] },
  // Assigned staff, and the photos and documents taken at a handover
  staff_required: { status: 422, params: [] },
  staff_without_permission: { status: 422, params: ['names'] },
  collection_file_not_found: { status: 404, params: [] },
  // Close and reopen (Task 9)
  pending_rate_events: { status: 409, params: ['count'] },
  already_closed: { status: 409, params: [] },
  not_closed: { status: 409, params: [] },
  reopen_needs_lead: { status: 403, params: ['needsPermission'] },
  close_files_needs_lead: { status: 403, params: ['needsPermission'] },
  close_files_reason_required: { status: 422, params: [] },
  reopen_needs_new_date: { status: 409, params: ['until'] },
  reopen_date_invalid: { status: 422, params: ['minDate'] },
  // Collected-twice review (Task 10)
  own_entry: { status: 403, params: ['needsRole'] },
  already_decided: { status: 409, params: ['previousAt'] },
  not_a_duplicate: { status: 409, params: [] },
  recipient_not_found: { status: 404, params: [] },
  duplicate_already_reversed: { status: 409, params: [] },
  collection_not_found: { status: 404, params: [] },
  decision_needs_reopen: { status: 409, params: ['distributionRef', 'needsPermission'] },
} as const satisfies Record<string, { status: number; params: readonly string[] }>;

export type DistributionErrorCode = keyof typeof DISTRIBUTION_ERRORS;

/** `{ error, message, params }` with the status of the code. */
export class DistributionError extends HttpException {
  constructor(readonly code: DistributionErrorCode, message: string, params: Record<string, unknown> = {}) {
    super({ error: code, message, params }, DISTRIBUTION_ERRORS[code].status);
  }
}
