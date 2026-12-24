import { IdentityExistsError, WeakPasswordError, type IdentityProvider, type IdentityRef } from '../src/modules/identity/identity.ports';

/** In-memory Cognito stand-in: no AWS call is ever made in tests. */
export class FakeIdentityProvider implements IdentityProvider {
  created: string[] = [];
  deleted: string[] = [];
  /** email -> sub of identities that exist in the fake pool */
  users = new Map<string, string>();
  /** email -> temporary password given at creation (the only place a test may find it) */
  tempPasswords = new Map<string, string>();
  fail = false;
  /** Rejects every temporary password, as Cognito does one that breaks the pool policy. */
  rejectPasswords = false;
  /** false: createUser does not report the sub, so first sign-in binds it by the verified email. */
  returnSub = true;
  /** Delay before createUser answers (the identity already exists meanwhile), to interleave concurrent requests. */
  delayMs = 0;
  /** emails whose TOTP is on (only meaningful for emails in `users`) */
  mfaOn = new Set<string>();
  /** emails resetMfa was called for */
  mfaResets: string[] = [];
  /** emails that have completed first sign-in (Cognito CONFIRMED); every other identity is FORCE_CHANGE_PASSWORD */
  confirmed = new Set<string>();
  /** emails Cognito was asked to re-send the invitation to / reset the password of / sign out everywhere */
  resends: string[] = [];
  /** Make only resendInvite fail (the invitation email could not be sent). */
  failResend = false;
  passwordResets: string[] = [];
  signedOut: string[] = [];
  /** Make resetPassword fail at its first step (global sign-out) or its second (the reset itself). */
  failResetAt: 'signout' | 'reset' | null = null;
  private seq = 0;
  createUser(email: string, opts: { temporaryPassword?: string } = {}): Promise<{ sub?: string }> {
    if (this.fail) return Promise.reject(new Error('idp down'));
    if (this.users.has(email)) return Promise.reject(new IdentityExistsError(email));
    if (opts.temporaryPassword !== undefined && this.rejectPasswords) return Promise.reject(new WeakPasswordError());
    // A re-created identity gets a new sub, as in Cognito.
    const sub = this.created.includes(email) || this.deleted.includes(email) ? `idp-sub-${email}-${++this.seq}` : `idp-sub-${email}`;
    this.users.set(email, sub);
    if (opts.temporaryPassword !== undefined) this.tempPasswords.set(email, opts.temporaryPassword);
    this.created.push(email);
    const out = this.returnSub ? { sub } : {};
    return this.delayMs ? new Promise((r) => setTimeout(() => r(out), this.delayMs)) : Promise.resolve(out);
  }
  getUser(email: string): Promise<{ sub?: string } | null> {
    const sub = this.users.get(email);
    return Promise.resolve(sub ? { sub } : null);
  }
  deleteUser(email: string): Promise<void> {
    this.users.delete(email);
    this.tempPasswords.delete(email);
    this.deleted.push(email);
    return Promise.resolve();
  }
  /** As Cognito: Username = sub ?? email. The email of the matching identity, or undefined when there is none. */
  private find(ref: IdentityRef): string | undefined {
    if (ref.sub === null) return this.users.has(ref.email) ? ref.email : undefined;
    for (const [email, sub] of this.users) if (sub === ref.sub) return email;
    return undefined;
  }
  getMfa(ref: IdentityRef): Promise<{ applicable: boolean; enabled: boolean }> {
    if (this.fail) return Promise.reject(new Error('idp down'));
    const email = this.find(ref);
    return Promise.resolve({ applicable: email !== undefined, enabled: email !== undefined && this.mfaOn.has(email) });
  }
  getAccountState(ref: IdentityRef): Promise<{ status: string } | null> {
    if (this.fail) return Promise.reject(new Error('idp down'));
    const email = this.find(ref);
    return Promise.resolve(email === undefined ? null : { status: this.confirmed.has(email) ? 'CONFIRMED' : 'FORCE_CHANGE_PASSWORD' });
  }
  resendInvite(ref: IdentityRef): Promise<void> {
    if (this.fail || this.failResend) return Promise.reject(new Error('idp down'));
    const email = this.find(ref);
    if (email === undefined) return Promise.reject(Object.assign(new Error('User does not exist.'), { name: 'UserNotFoundException' }));
    this.resends.push(email);
    return Promise.resolve();
  }
  resetPassword(ref: IdentityRef): Promise<void> {
    if (this.fail) return Promise.reject(new Error('idp down'));
    const email = this.find(ref);
    if (email === undefined) return Promise.reject(Object.assign(new Error('User does not exist.'), { name: 'UserNotFoundException' }));
    if (this.failResetAt === 'signout') return Promise.reject(new Error('idp down'));
    this.signedOut.push(email);
    if (this.failResetAt === 'reset') return Promise.reject(new Error('idp down'));
    this.passwordResets.push(email);
    return Promise.resolve();
  }
  resetMfa(ref: IdentityRef): Promise<void> {
    if (this.fail) return Promise.reject(new Error('idp down'));
    const email = this.find(ref);
    if (email === undefined) return Promise.reject(Object.assign(new Error('User does not exist.'), { name: 'UserNotFoundException' }));
    this.mfaOn.delete(email);
    this.mfaResets.push(email);
    return Promise.resolve();
  }
}
