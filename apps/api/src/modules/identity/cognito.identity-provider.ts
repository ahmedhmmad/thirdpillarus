import {
  AdminCreateUserCommand, AdminDeleteUserCommand, AdminGetUserCommand, AdminResetUserPasswordCommand, AdminSetUserMFAPreferenceCommand, AdminUserGlobalSignOutCommand,
  CognitoIdentityProviderClient,
} from '@aws-sdk/client-cognito-identity-provider';
import { IdentityExistsError, WeakPasswordError, type IdentityProvider, type IdentityRef } from './identity.ports';

const subOf = (attrs?: Array<{ Name?: string; Value?: string }>): string | undefined => attrs?.find((a) => a.Name === 'sub')?.Value;
const errName = (e: unknown): string | undefined => (e as { name?: string }).name;
/** The bound sub when there is one (it cannot match another person); the email only before the first sign-in. */
const usernameOf = (ref: IdentityRef): string => ref.sub ?? ref.email;
/** A Cognito call gives up after this long, so an API request never hangs on it. */
const TIMEOUT_MS = 5000;

/** Creating a user never sends mail (SUPPRESS); the invitation with the temporary password is sent by resendInvite. */
export class CognitoIdentityProvider implements IdentityProvider {
  private readonly client: CognitoIdentityProviderClient;
  constructor(private readonly userPoolId: string, region: string) {
    this.client = new CognitoIdentityProviderClient({ region, requestHandler: { requestTimeout: TIMEOUT_MS, connectionTimeout: TIMEOUT_MS } });
  }

  /**
   * With a temporary password the user is FORCE_CHANGE_PASSWORD: the hosted UI makes them choose a new password at
   * first sign-in. The pool's MFA is OPTIONAL, so TOTP is the person's own choice. Cognito still sends no mail (SUPPRESS).
   */
  async createUser(email: string, opts: { temporaryPassword?: string } = {}): Promise<{ sub?: string }> {
    try {
      const out = await this.client.send(
        new AdminCreateUserCommand({
          UserPoolId: this.userPoolId,
          Username: email,
          MessageAction: 'SUPPRESS',
          ...(opts.temporaryPassword !== undefined ? { TemporaryPassword: opts.temporaryPassword } : {}),
          UserAttributes: [
            { Name: 'email', Value: email },
            { Name: 'email_verified', Value: 'true' },
          ],
        }),
      );
      return { sub: subOf(out.User?.Attributes) };
    } catch (e) {
      if (errName(e) === 'UsernameExistsException') throw new IdentityExistsError(email);
      // Never rethrow the SDK error here: its request metadata is not ours to log.
      if (errName(e) === 'InvalidPasswordException') throw new WeakPasswordError();
      throw e;
    }
  }

  async getUser(email: string): Promise<{ sub?: string } | null> {
    try {
      const out = await this.client.send(new AdminGetUserCommand({ UserPoolId: this.userPoolId, Username: email }));
      return { sub: subOf(out.UserAttributes) };
    } catch (e) {
      if (errName(e) === 'UserNotFoundException') return null;
      throw e;
    }
  }

  async deleteUser(email: string): Promise<void> {
    try {
      await this.client.send(new AdminDeleteUserCommand({ UserPoolId: this.userPoolId, Username: email }));
    } catch (e) {
      if (errName(e) !== 'UserNotFoundException') throw e;
    }
  }

  async getMfa(ref: IdentityRef): Promise<{ applicable: boolean; enabled: boolean }> {
    try {
      const out = await this.client.send(new AdminGetUserCommand({ UserPoolId: this.userPoolId, Username: usernameOf(ref) }));
      return { applicable: true, enabled: (out.UserMFASettingList ?? []).includes('SOFTWARE_TOKEN_MFA') };
    } catch (e) {
      if (errName(e) === 'UserNotFoundException') return { applicable: false, enabled: false };
      throw e;
    }
  }

  async getAccountState(ref: IdentityRef): Promise<{ status: string } | null> {
    try {
      const out = await this.client.send(new AdminGetUserCommand({ UserPoolId: this.userPoolId, Username: usernameOf(ref) }));
      return { status: out.UserStatus ?? 'UNKNOWN' };
    } catch (e) {
      if (errName(e) === 'UserNotFoundException') return null;
      throw e;
    }
  }

  /**
   * RESEND: Cognito sets a new temporary password and sends its own invitation message; the pool's invitation template is in the
   * identity stack. By email: Cognito's default is SMS. Username is the email, not the sub: AdminCreateUser accepts only an email in
   * this pool. It is the same person: the email is unique in the pool and cannot change before the first sign-in.
   */
  async resendInvite(ref: IdentityRef): Promise<void> {
    await this.client.send(new AdminCreateUserCommand({
      UserPoolId: this.userPoolId, Username: ref.email, MessageAction: 'RESEND', DesiredDeliveryMediums: ['EMAIL'],
    }));
  }

  async resetPassword(ref: IdentityRef): Promise<void> {
    // Sign out first: if that fails nothing has been reset yet, and the person's old sessions can never outlive the reset.
    await this.client.send(new AdminUserGlobalSignOutCommand({ UserPoolId: this.userPoolId, Username: usernameOf(ref) }));
    await this.client.send(new AdminResetUserPasswordCommand({ UserPoolId: this.userPoolId, Username: usernameOf(ref) }));
  }

  async resetMfa(ref: IdentityRef): Promise<void> {
    await this.client.send(new AdminSetUserMFAPreferenceCommand({
      UserPoolId: this.userPoolId, Username: usernameOf(ref), SoftwareTokenMfaSettings: { Enabled: false, PreferredMfa: false },
    }));
  }
}
