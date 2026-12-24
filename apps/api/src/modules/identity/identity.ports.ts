import type { Kysely } from 'kysely';
import type { DB } from '../../platform/db';
/**
 * Who to look up for two-step sign-in: the sub bound on the users row (cognito_sub), or the email only while no sub
 * is bound yet (the person has not signed in). Username = sub ?? email.
 */
export interface IdentityRef { sub: string | null; email: string }
/** Creates the login identity (Cognito user) for an invited person. */
export interface IdentityProvider {
  /**
   * Must not send any email itself: an invitation is sent by resendInvite, once the users row is written. `sub` is returned when known.
   * With `temporaryPassword` the person signs in with it, and the hosted UI forces a new password at
   * first sign-in (TOTP is optional and chosen by the person). Throws WeakPasswordError when the pool policy rejects it. Implementations never log the value.
   */
  createUser(email: string, opts?: { temporaryPassword?: string }): Promise<{ sub?: string }>;
  /** Looks up an existing identity; null when there is none. */
  getUser(email: string): Promise<{ sub?: string } | null>;
  /** Removes an identity (compensation for a failed invite). */
  deleteUser(email: string): Promise<void>;
  /** Two-step (TOTP) status. `applicable` is false when there is no native Cognito user (federated sign-in or none). */
  getMfa(ref: IdentityRef): Promise<{ applicable: boolean; enabled: boolean }>;
  /** Switches the person's TOTP off so they can enrol again. Throws an error named UserNotFoundException when there is no native user. */
  resetMfa(ref: IdentityRef): Promise<void>;
  /** The sign-in state of the identity, or null when there is no native Cognito user. `status` is Cognito's UserStatus (FORCE_CHANGE_PASSWORD = invited, never signed in). */
  getAccountState(ref: IdentityRef): Promise<{ status: string } | null>;
  /**
   * Cognito generates a new temporary password and emails its own invitation (AdminCreateUser RESEND). Only valid while
   * the status is FORCE_CHANGE_PASSWORD. The password never reaches the API.
   */
  resendInvite(ref: IdentityRef): Promise<void>;
  /**
   * AdminUserGlobalSignOut first (their refresh tokens stop working; if it fails nothing is reset), then
   * AdminResetUserPassword (Cognito emails a code; the next sign-in asks for it and a new password).
   */
  resetPassword(ref: IdentityRef): Promise<void>;
}
/** Thrown by createUser when the identity already exists (e.g. left over from an earlier failed invite). */
export class IdentityExistsError extends Error {
  constructor(email: string) {
    super(`identity already exists: ${email}`);
    this.name = 'IdentityExistsError';
  }
}
/** Thrown by createUser when the pool's password policy rejects the temporary password. Carries no password. */
export class WeakPasswordError extends Error {
  constructor() {
    super('the temporary password does not meet the pool password policy');
    this.name = 'WeakPasswordError';
  }
}
export const IDENTITY_PROVIDER = Symbol('BMS_IDENTITY_PROVIDER');

/**
 * Sends the invitation link to a person whose left-over identity already has its own password; everyone else gets
 * Cognito's invitation (resendInvite). Real implementation: OutboxInviteMailer (notify module).
 */
export interface InviteMailer {
  /** Runs inside the transaction that creates the users row, so the email is queued iff the user is created. */
  sendInvite(tx: Kysely<DB>, invite: { userId: string; email: string; locale: 'ar' | 'en' }): Promise<void>;
}
export const INVITE_MAILER = Symbol('BMS_INVITE_MAILER');
