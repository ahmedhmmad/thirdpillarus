/**
 * The person's own two-step sign-in (TOTP) and password change, called from the browser straight to Cognito with their access token
 * (scope aws.cognito.signin.user.admin). Plain fetch on Cognito's JSON protocol, so the AWS SDK stays out of the web
 * bundle. The token goes only to Cognito; it never appears in an error, a log or storage.
 */

/** A Cognito refusal; `type` is the exception name without its namespace (e.g. CodeMismatchException). */
export class CognitoError extends Error {
  constructor(readonly type: string) {
    super(`Cognito ${type}`);
    this.name = 'CognitoError';
  }
}

/** VITE_COGNITO_REGION, else the region prefix of VITE_COGNITO_USER_POOL_ID (eu-west-1_AbC → eu-west-1). */
export function cognitoRegion(): string | null {
  const env = import.meta.env as Record<string, string | undefined>;
  if (env.VITE_COGNITO_REGION) return env.VITE_COGNITO_REGION;
  const pool = env.VITE_COGNITO_USER_POOL_ID;
  return pool && pool.includes('_') ? pool.slice(0, pool.indexOf('_')) : null;
}

async function call<T>(action: string, body: Record<string, unknown>, region: string | null): Promise<T> {
  if (!region) throw new CognitoError('NotConfigured');
  let res: Response;
  try {
    res = await fetch(`https://cognito-idp.${region}.amazonaws.com/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-amz-json-1.1', 'X-Amz-Target': `AWSCognitoIdentityProviderService.${action}` },
      body: JSON.stringify(body),
    });
  } catch {
    throw new CognitoError('NetworkError');
  }
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const raw = typeof data.__type === 'string' ? data.__type : 'UnknownError';
    throw new CognitoError(raw.slice(raw.lastIndexOf('#') + 1));
  }
  return data as T;
}

/** Starts enrollment; returns the TOTP secret for the QR code and manual entry. */
export async function associateSoftwareToken(accessToken: string, region = cognitoRegion()): Promise<string> {
  const r = await call<{ SecretCode?: string }>('AssociateSoftwareToken', { AccessToken: accessToken }, region);
  if (!r.SecretCode) throw new CognitoError('UnknownError');
  return r.SecretCode;
}

/** Checks the first 6-digit code from the app. */
export async function verifySoftwareToken(accessToken: string, code: string, region = cognitoRegion()): Promise<void> {
  const r = await call<{ Status?: string }>('VerifySoftwareToken', { AccessToken: accessToken, UserCode: code, FriendlyDeviceName: 'Authenticator' }, region);
  if (r.Status !== 'SUCCESS') throw new CognitoError('CodeMismatchException');
}

/** Turns TOTP on (and preferred) or off for the signed-in person. */
export async function setTotpEnabled(accessToken: string, enabled: boolean, region = cognitoRegion()): Promise<void> {
  await call('SetUserMFAPreference', { AccessToken: accessToken, SoftwareTokenMfaSettings: { Enabled: enabled, PreferredMfa: enabled } }, region);
}

/** Changes the signed-in person's password. Neither password nor the token is ever put in an error. */
export async function changePassword(accessToken: string, previous: string, proposed: string, region = cognitoRegion()): Promise<void> {
  await call('ChangePassword', { AccessToken: accessToken, PreviousPassword: previous, ProposedPassword: proposed }, region);
}

/**
 * The i18n key for a failure on the Change password form. Never Cognito's own text. NotAuthorizedException means the
 * current password is wrong when the token comes from a sign-in just now (`freshToken`), and an old sign-in otherwise.
 */
export function passwordErrorKey(e: unknown, freshToken = false): string {
  if (!(e instanceof CognitoError)) return 'settings.password.err.generic';
  if (e.type === 'NotAuthorizedException') return freshToken ? 'settings.password.err.wrong' : 'settings.password.err.signInAgain';
  if (e.type === 'InvalidPasswordException' || e.type === 'PasswordHistoryPolicyViolationException') return 'settings.password.err.policy';
  if (e.type === 'InvalidParameterException') return 'settings.password.err.notAccepted';
  if (e.type === 'LimitExceededException' || e.type === 'TooManyRequestsException') return 'settings.password.err.tooMany';
  return 'settings.password.err.generic';
}

/**
 * The i18n key for a failure on the two-step page. Never Cognito's own text. `freshToken`: the token comes from a
 * sign-in just now, so a NotAuthorizedException is not an old sign-in; asking to sign in again would only loop.
 */
export function twoStepErrorKey(e: unknown, freshToken = false): string {
  if (!(e instanceof CognitoError)) return 'twoStep.err.generic';
  if (e.type === 'CodeMismatchException' || e.type === 'EnableSoftwareTokenMFAException') return 'twoStep.err.badCode';
  if (e.type === 'NotAuthorizedException') return freshToken ? 'twoStep.err.generic' : 'twoStep.err.signInAgain';
  return 'twoStep.err.generic';
}
