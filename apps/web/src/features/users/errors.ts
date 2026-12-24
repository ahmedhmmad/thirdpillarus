import { ApiError } from '../../api/client';

const CODES: Record<string, string> = {
  user_not_found: 'users.err.userNotFound',
  mfa_not_applicable: 'users.err.mfaNotApplicable',
  invite_already_accepted: 'users.err.inviteAlreadyAccepted',
  sign_in_pending: 'users.err.signInPending',
  cannot_reset_own_password: 'users.err.cannotResetOwn',
  user_deactivated: 'users.err.userDeactivated',
  own_permissions: 'users.err.ownPermissions',
  permission_not_givable: 'users.err.notGivable',
  duties_confirmation_required: 'users.err.duties',
  access_changed: 'users.err.accessChanged',
  admin_floor: 'users.err.adminFloor',
  invite_not_sent: 'users.err.inviteNotSent',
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
