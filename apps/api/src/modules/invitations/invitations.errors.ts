import { HttpException } from '@nestjs/common';

/**
 * Every refusal of the invitations screens, its HTTP status and the params the web fills into `errors.<code>` (en.json and ar.json).
 * The body is `{ error, message, params }`; `message` is English for logs and API clients. errors.i18n.test.ts checks that each code
 * has an en and an ar text carrying every param as `{param}`.
 */
export const INVITATION_ERRORS = {
  too_many_rows: { status: 422, params: ['max'] },
  applications_off: { status: 409, params: [] },
  invitation_missing_name: { status: 422, params: [] },
  invitation_needs_contact: { status: 422, params: [] },
  invitation_bad_phone: { status: 422, params: [] },
  invitation_bad_email: { status: 422, params: [] },
  invitation_email_not_allowed: { status: 422, params: [] },
  invitation_already_registered: { status: 409, params: [] },
  invitation_number_stopped: { status: 409, params: [] },
  invitation_exists: { status: 409, params: ['byName', 'at'] },
  invitation_not_found: { status: 404, params: [] },
  invitation_submitted: { status: 409, params: [] },
  invitation_cancelled: { status: 409, params: [] },
  invitation_link_closed: { status: 409, params: [] },
} as const satisfies Record<string, { status: number; params: readonly string[] }>;

export type InvitationErrorCode = keyof typeof INVITATION_ERRORS;

export class InvitationError extends HttpException {
  constructor(readonly code: InvitationErrorCode, message: string, params: Record<string, unknown> = {}) {
    super({ error: code, message, params }, INVITATION_ERRORS[code].status);
  }
}
