import { afterEach, describe, expect, it, vi } from 'vitest';
import { associateSoftwareToken, CognitoError, setTotpEnabled, twoStepErrorKey, verifySoftwareToken } from './cognitoMfa';

type Seen = { url: string; target: string | null; contentType: string | null; body: Record<string, unknown> };

function stub(reply: { status?: number; body: unknown }) {
  const seen: Seen[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    const h = new Headers(init.headers);
    seen.push({ url, target: h.get('x-amz-target'), contentType: h.get('content-type'), body: JSON.parse(String(init.body)) });
    return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200 });
  }));
  return seen;
}

afterEach(() => vi.unstubAllGlobals());

describe('Cognito MFA calls (plain fetch)', () => {
  it('AssociateSoftwareToken posts to the regional endpoint and returns the secret', async () => {
    const seen = stub({ body: { SecretCode: 'ABC234' } });
    expect(await associateSoftwareToken('tok', 'eu-west-1')).toBe('ABC234');
    expect(seen[0]).toEqual({
      url: 'https://cognito-idp.eu-west-1.amazonaws.com/',
      target: 'AWSCognitoIdentityProviderService.AssociateSoftwareToken',
      contentType: 'application/x-amz-json-1.1',
      body: { AccessToken: 'tok' },
    });
  });

  it('VerifySoftwareToken names the device and fails unless the status is SUCCESS', async () => {
    const seen = stub({ body: { Status: 'SUCCESS' } });
    await verifySoftwareToken('tok', '123456', 'eu-west-1');
    expect(seen[0]!.body).toEqual({ AccessToken: 'tok', UserCode: '123456', FriendlyDeviceName: 'Authenticator' });
    stub({ body: { Status: 'ERROR' } });
    await expect(verifySoftwareToken('tok', '123456', 'eu-west-1')).rejects.toMatchObject({ type: 'CodeMismatchException' });
  });

  it('SetUserMFAPreference turns TOTP on as preferred, or off', async () => {
    const seen = stub({ body: {} });
    await setTotpEnabled('tok', true, 'eu-west-1');
    await setTotpEnabled('tok', false, 'eu-west-1');
    expect(seen.map((s) => s.target)).toEqual(['AWSCognitoIdentityProviderService.SetUserMFAPreference', 'AWSCognitoIdentityProviderService.SetUserMFAPreference']);
    expect(seen[0]!.body).toEqual({ AccessToken: 'tok', SoftwareTokenMfaSettings: { Enabled: true, PreferredMfa: true } });
    expect(seen[1]!.body).toEqual({ AccessToken: 'tok', SoftwareTokenMfaSettings: { Enabled: false, PreferredMfa: false } });
  });

  it('reads the error type, with or without a namespace, and never puts the token in the error', async () => {
    stub({ status: 400, body: { __type: 'com.amazonaws.cognito#CodeMismatchException', message: 'Invalid code' } });
    const e = await verifySoftwareToken('SECRET-TOKEN', '000000', 'eu-west-1').catch((x: unknown) => x);
    expect(e).toBeInstanceOf(CognitoError);
    expect((e as CognitoError).type).toBe('CodeMismatchException');
    expect(String((e as Error).message)).not.toContain('SECRET-TOKEN');
    stub({ status: 400, body: { __type: 'NotAuthorizedException' } });
    await expect(associateSoftwareToken('tok', 'eu-west-1')).rejects.toMatchObject({ type: 'NotAuthorizedException' });
  });

  it('maps Cognito errors to i18n keys', () => {
    expect(twoStepErrorKey(new CognitoError('CodeMismatchException'))).toBe('twoStep.err.badCode');
    expect(twoStepErrorKey(new CognitoError('EnableSoftwareTokenMFAException'))).toBe('twoStep.err.badCode');
    expect(twoStepErrorKey(new CognitoError('NotAuthorizedException'))).toBe('twoStep.err.signInAgain');
    expect(twoStepErrorKey(new CognitoError('NotAuthorizedException'), true)).toBe('twoStep.err.generic');
    expect(twoStepErrorKey(new CognitoError('LimitExceededException'))).toBe('twoStep.err.generic');
    expect(twoStepErrorKey(new Error('network'))).toBe('twoStep.err.generic');
  });
});
