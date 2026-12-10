import {
  AdminCreateUserCommand, AdminDeleteUserCommand, AdminGetUserCommand, CognitoIdentityProviderClient,
} from '@aws-sdk/client-cognito-identity-provider';
import { IdentityExistsError, type IdentityProvider } from './identity.ports';

const subOf = (attrs?: Array<{ Name?: string; Value?: string }>): string | undefined => attrs?.find((a) => a.Name === 'sub')?.Value;
const errName = (e: unknown): string | undefined => (e as { name?: string }).name;

/** AdminCreateUser with the Cognito invite email suppressed: the invite is sent by InviteMailer. */
export class CognitoIdentityProvider implements IdentityProvider {
  private readonly client: CognitoIdentityProviderClient;
  constructor(private readonly userPoolId: string, region: string) {
    this.client = new CognitoIdentityProviderClient({ region });
  }

  async createUser(email: string): Promise<{ sub?: string }> {
    try {
      const out = await this.client.send(
        new AdminCreateUserCommand({
          UserPoolId: this.userPoolId,
          Username: email,
          MessageAction: 'SUPPRESS',
          UserAttributes: [
            { Name: 'email', Value: email },
            { Name: 'email_verified', Value: 'true' },
          ],
        }),
      );
      return { sub: subOf(out.User?.Attributes) };
    } catch (e) {
      if (errName(e) === 'UsernameExistsException') throw new IdentityExistsError(email);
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
}
