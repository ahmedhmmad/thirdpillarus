import { AdminCreateUserCommand, CognitoIdentityProviderClient } from '@aws-sdk/client-cognito-identity-provider';
import type { IdentityProvider } from './identity.ports';

/** AdminCreateUser with the Cognito invite email suppressed: the invite is sent by InviteMailer. */
export class CognitoIdentityProvider implements IdentityProvider {
  private readonly client: CognitoIdentityProviderClient;
  constructor(private readonly userPoolId: string, region: string) {
    this.client = new CognitoIdentityProviderClient({ region });
  }

  async createUser(email: string): Promise<{ sub?: string }> {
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
    return { sub: out.User?.Attributes?.find((a) => a.Name === 'sub')?.Value };
  }
}
