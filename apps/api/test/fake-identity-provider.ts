import { IdentityExistsError, WeakPasswordError, type IdentityProvider } from '../src/modules/identity/identity.ports';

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
}
