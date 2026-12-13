import { describe, expect, it } from 'vitest';
import { AdminCreateUserCommand, AdminSetUserMFAPreferenceCommand } from '@aws-sdk/client-cognito-identity-provider';
import { CognitoIdentityProvider } from './cognito.identity-provider';
import { IdentityExistsError, WeakPasswordError } from './identity.ports';

/** The adapter with its SDK client replaced: no AWS call is made. */
function stubbed(reply: (cmd: unknown) => unknown) {
  const p = new CognitoIdentityProvider('eu-west-1_TESTPOOL1', 'eu-west-1');
  const sent: unknown[] = [];
  (p as unknown as { client: { send: (c: unknown) => Promise<unknown> } }).client = {
    send: (c) => { sent.push(c); return Promise.resolve().then(() => reply(c)); },
  };
  return { p, sent };
}
const attrs = [{ Name: 'sub', Value: 'the-sub' }];

describe('CognitoIdentityProvider.createUser', () => {
  it('invite: suppresses the Cognito mail, marks the email verified, sets no password', async () => {
    const { p, sent } = stubbed(() => ({ User: { Attributes: attrs } }));
    expect(await p.createUser('a@example.org')).toEqual({ sub: 'the-sub' });
    const input = (sent[0] as AdminCreateUserCommand).input;
    expect(sent[0]).toBeInstanceOf(AdminCreateUserCommand);
    expect(input).toMatchObject({ UserPoolId: 'eu-west-1_TESTPOOL1', Username: 'a@example.org', MessageAction: 'SUPPRESS' });
    expect(input.UserAttributes).toEqual([{ Name: 'email', Value: 'a@example.org' }, { Name: 'email_verified', Value: 'true' }]);
    expect(input.TemporaryPassword).toBeUndefined();
  });

  it('temporary password: passed as TemporaryPassword, mail still suppressed, email verified', async () => {
    const { p, sent } = stubbed(() => ({ User: { Attributes: attrs } }));
    await p.createUser('b@example.org', { temporaryPassword: 'Abcdefgh123!' });
    const input = (sent[0] as AdminCreateUserCommand).input;
    expect(input).toMatchObject({ MessageAction: 'SUPPRESS', TemporaryPassword: 'Abcdefgh123!' });
    expect(input.UserAttributes).toContainEqual({ Name: 'email_verified', Value: 'true' });
  });

  it('maps InvalidPasswordException to WeakPasswordError, whose message holds no password', async () => {
    const { p } = stubbed(() => { throw Object.assign(new Error('Password did not conform with policy'), { name: 'InvalidPasswordException' }); });
    const e = await p.createUser('c@example.org', { temporaryPassword: 'Abcdefgh123!' }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(WeakPasswordError);
    expect((e as Error).message).not.toContain('Abcdefgh123!');
  });

  it('maps UsernameExistsException to IdentityExistsError', async () => {
    const { p } = stubbed(() => { throw Object.assign(new Error('exists'), { name: 'UsernameExistsException' }); });
    await expect(p.createUser('d@example.org', { temporaryPassword: 'Abcdefgh123!' })).rejects.toBeInstanceOf(IdentityExistsError);
  });
});

describe('CognitoIdentityProvider two-step status', () => {
  it('getMfa: enabled when the settings list holds SOFTWARE_TOKEN_MFA', async () => {
    const { p } = stubbed(() => ({ UserMFASettingList: ['SOFTWARE_TOKEN_MFA'] }));
    expect(await p.getMfa('a@example.org')).toEqual({ applicable: true, enabled: true });
  });
  it('getMfa: disabled when the list is empty or absent', async () => {
    expect(await stubbed(() => ({ UserMFASettingList: [] })).p.getMfa('a@example.org')).toEqual({ applicable: true, enabled: false });
    expect(await stubbed(() => ({})).p.getMfa('a@example.org')).toEqual({ applicable: true, enabled: false });
  });
  it('getMfa: UserNotFoundException means not applicable', async () => {
    const { p } = stubbed(() => { throw Object.assign(new Error('nope'), { name: 'UserNotFoundException' }); });
    expect(await p.getMfa('g@example.org')).toEqual({ applicable: false, enabled: false });
  });
  it('getMfa: other errors propagate', async () => {
    const { p } = stubbed(() => { throw Object.assign(new Error('boom'), { name: 'InternalErrorException' }); });
    await expect(p.getMfa('a@example.org')).rejects.toThrow('boom');
  });
  it('resetMfa: sends the exact preference body', async () => {
    const { p, sent } = stubbed(() => ({}));
    await p.resetMfa('a@example.org');
    expect(sent[0]).toBeInstanceOf(AdminSetUserMFAPreferenceCommand);
    expect((sent[0] as AdminSetUserMFAPreferenceCommand).input).toEqual({
      UserPoolId: 'eu-west-1_TESTPOOL1', Username: 'a@example.org', SoftwareTokenMfaSettings: { Enabled: false, PreferredMfa: false },
    });
  });
  it('resetMfa: UserNotFoundException propagates (the service maps it)', async () => {
    const { p } = stubbed(() => { throw Object.assign(new Error('nope'), { name: 'UserNotFoundException' }); });
    await expect(p.resetMfa('g@example.org')).rejects.toMatchObject({ name: 'UserNotFoundException' });
  });
});
