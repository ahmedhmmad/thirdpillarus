import { HttpException } from '@nestjs/common';

/**
 * Every refusal code of Phase 4a, its HTTP status and the params the web fills into `errors.<code>`
 * (en.json and ar.json). The body is `{ error, message, params }`; `message` is English for logs and API clients.
 * errors.i18n.test.ts checks that each code has an en and an ar text carrying every param as `{param}`.
 * A different body under a used Idempotency-Key stays the platform interceptor's existing 422.
 */
export const REPORTING_ERRORS = {
  period_invalid: { status: 422, params: ['maxDays'] },
  countries_duplicate: { status: 422, params: [] },
  permission_needed: { status: 403, params: ['needsPermission', 'countryName'] },
  sections_required: { status: 422, params: [] },
  time_zone_invalid: { status: 422, params: [] },
  country_locked: { status: 423, params: ['countryName'] },
  permission_revoked: { status: 403, params: ['countryName'] },
  export_not_found: { status: 404, params: [] },
  export_not_ready: { status: 409, params: ['status'] },
  snapshot_stale: { status: 409, params: [] },
  export_expired: { status: 410, params: ['days'] },
  export_limit: { status: 429, params: ['max'] },
  pdf_failed: { status: 500, params: [] },
  pdf_unavailable: { status: 503, params: [] },
} as const satisfies Record<string, { status: number; params: readonly string[] }>;

export type ReportingErrorCode = keyof typeof REPORTING_ERRORS;

/** A refusal in the shared body `{ error, message, params }`; the web shows `errors.<code>` filled from params. */
export class ReportingError extends HttpException {
  constructor(readonly code: ReportingErrorCode, message: string, params: Record<string, unknown> = {}) {
    super({ error: code, message, params }, REPORTING_ERRORS[code].status);
  }
}
