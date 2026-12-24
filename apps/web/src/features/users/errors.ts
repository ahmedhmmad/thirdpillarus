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
  permission_denied: 'users.err.needsAdmin',
  staff_role_not_allowed: 'users.err.staffRoleNotAllowed',
  staff_country_not_allowed: 'users.err.staffCountryNotAllowed',
  staff_invite_only: 'users.err.staffInviteOnly',
  staff_role_required: 'users.err.staffRoleRequired',
  staff_cannot_grant: 'users.err.staffCannotGrant',
  identity_provider_unavailable: 'users.err.idpUnavailable',
};

/** Why a person is out of reach for a Country Manager who may register staff (`staff_out_of_reach`, params.reason). */
const REACH = ['other_role', 'other_country', 'self'];

/** The i18n key for a refusal from the users and two-step APIs, by its error code. Never the server's English text. */
export function userErrorKey(e: unknown): string {
  if (!(e instanceof ApiError)) return 'common.error';
  const body = e.body && typeof e.body === 'object' ? (e.body as { error?: unknown; params?: { reason?: unknown } }) : {};
  if (body.error === 'staff_out_of_reach') return REACH.includes(String(body.params?.reason)) ? `users.err.staffOutOfReach.${String(body.params?.reason)}` : 'users.err.needsAdmin';
  if (typeof body.error === 'string' && CODES[body.error]) return CODES[body.error]!;
  if (e.status === 403) return 'common.forbidden';
  return 'common.error';
}
