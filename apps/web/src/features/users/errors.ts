import { ApiError } from '../../api/client';

const CODES: Record<string, string> = {
  user_not_found: 'users.err.userNotFound',
  mfa_not_applicable: 'users.err.mfaNotApplicable',
  identity_provider_unavailable: 'users.err.idpUnavailable',
};

/** The i18n key for a refusal from the users and two-step APIs, by its error code. Never the server's English text. */
export function userErrorKey(e: unknown): string {
  if (!(e instanceof ApiError)) return 'common.error';
  const body = e.body && typeof e.body === 'object' ? (e.body as { error?: unknown }) : {};
  if (typeof body.error === 'string' && CODES[body.error]) return CODES[body.error]!;
  if (e.status === 403) return 'common.forbidden';
  return 'common.error';
}
