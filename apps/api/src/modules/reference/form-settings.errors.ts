import { HttpException } from '@nestjs/common';

/**
 * Every refusal of the form settings, its HTTP status and the params the web fills into `errors.<code>` (en.json and ar.json).
 * The body is `{ error, message, params }`; `message` is English for logs and API clients.
 * form-settings.errors.test.ts checks that each code has an en and an ar text carrying every param as `{param}`.
 */
export const FORM_ERRORS = {
  form_question_locked: { status: 400, params: ['question'] },
  form_no_draft: { status: 400, params: [] },
  form_draft_changed: { status: 409, params: [] },
  form_publish_conflict: { status: 409, params: [] },
  form_version_not_found: { status: 404, params: ['version'] },
} as const satisfies Record<string, { status: number; params: readonly string[] }>;

export type FormErrorCode = keyof typeof FORM_ERRORS;

export class FormError extends HttpException {
  constructor(readonly code: FormErrorCode, message: string, params: Record<string, unknown> = {}) {
    super({ error: code, message, params }, FORM_ERRORS[code].status);
  }
}
