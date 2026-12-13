import {
  AdminCreateUserCommand, AdminDeleteUserCommand, AdminGetUserCommand, AdminSetUserMFAPreferenceCommand, CognitoIdentityProviderClient,
} from '@aws-sdk/client-cognito-identity-provider';
import { IdentityExistsError, WeakPasswordError, type IdentityProvider } from './identity.ports';

const subOf = (attrs?: Array<{ Name?: string; Value?: string }>): string | undefined => attrs?.find((a) => a.Name === 'sub')?.Value;
const errName = (e: unknown): string | undefined => (e as { name?: string }).name;

/** AdminCreateUser with the Cognito invite email suppressed: the invite is sent by InviteMailer. */
export class CognitoIdentityProvider implements IdentityProvider {
  private readonly client: CognitoIdentityProviderClient;
  constructor(private readonly userPoolId: string, region: string) {
    this.client = new CognitoIdentityProviderClient({ region });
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

  async getMfa(email: string): Promise<{ applicable: boolean; enabled: boolean }> {
    try {
      const out = await this.client.send(new AdminGetUserCommand({ UserPoolId: this.userPoolId, Username: email }));
      return { applicable: true, enabled: (out.UserMFASettingList ?? []).includes('SOFTWARE_TOKEN_MFA') };
    } catch (e) {
      if (errName(e) === 'UserNotFoundException') return { applicable: false, enabled: false };
      throw e;
    }
  }

  async resetMfa(email: string): Promise<void> {
    await this.client.send(new AdminSetUserMFAPreferenceCommand({
      UserPoolId: this.userPoolId, Username: email, SoftwareTokenMfaSettings: { Enabled: false, PreferredMfa: false },
    }));
  }
}
