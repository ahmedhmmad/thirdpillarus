import { describe, expect, it } from 'vitest';
import {
  AdminCreateUserCommand, AdminGetUserCommand, AdminResetUserPasswordCommand, AdminSetUserMFAPreferenceCommand, AdminUserGlobalSignOutCommand,
} from '@aws-sdk/client-cognito-identity-provider';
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
const bySub = { sub: 'the-sub', email: 'a@example.org' };
const byEmail = { sub: null, email: 'a@example.org' };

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

describe('CognitoIdentityProvider client', () => {
  it('gives up on a Cognito call after 5 seconds, so a request never hangs', async () => {
    const p = new CognitoIdentityProvider('eu-west-1_TESTPOOL1', 'eu-west-1');
    const handler = (p as unknown as { client: { config: { requestHandler: { configProvider: Promise<Record<string, unknown>> } } } }).client.config.requestHandler;
    expect(await handler.configProvider).toMatchObject({ requestTimeout: 5000, connectionTimeout: 5000 });
  });
});

describe('CognitoIdentityProvider two-step status', () => {
  it('getMfa: looks the person up by their sub, and by email only when no sub is bound yet', async () => {
    const { p, sent } = stubbed(() => ({}));
    await p.getMfa(bySub);
    await p.getMfa(byEmail);
    expect(sent[0]).toBeInstanceOf(AdminGetUserCommand);
    expect((sent[0] as AdminGetUserCommand).input).toEqual({ UserPoolId: 'eu-west-1_TESTPOOL1', Username: 'the-sub' });
    expect((sent[1] as AdminGetUserCommand).input).toEqual({ UserPoolId: 'eu-west-1_TESTPOOL1', Username: 'a@example.org' });
  });
  it('getMfa: enabled when the settings list holds SOFTWARE_TOKEN_MFA', async () => {
    const { p } = stubbed(() => ({ UserMFASettingList: ['SOFTWARE_TOKEN_MFA'] }));
    expect(await p.getMfa(bySub)).toEqual({ applicable: true, enabled: true });
  });
  it('getMfa: disabled when the list is empty or absent', async () => {
    expect(await stubbed(() => ({ UserMFASettingList: [] })).p.getMfa(bySub)).toEqual({ applicable: true, enabled: false });
    expect(await stubbed(() => ({})).p.getMfa(bySub)).toEqual({ applicable: true, enabled: false });
  });
  it('getMfa: UserNotFoundException means not applicable', async () => {
    const { p } = stubbed(() => { throw Object.assign(new Error('nope'), { name: 'UserNotFoundException' }); });
    expect(await p.getMfa(bySub)).toEqual({ applicable: false, enabled: false });
  });
  it('getMfa: other errors propagate', async () => {
    const { p } = stubbed(() => { throw Object.assign(new Error('boom'), { name: 'InternalErrorException' }); });
    await expect(p.getMfa(bySub)).rejects.toThrow('boom');
  });
  it('resetMfa: sends the exact preference body, by sub, or by email when no sub is bound', async () => {
    const { p, sent } = stubbed(() => ({}));
    await p.resetMfa(bySub);
    await p.resetMfa(byEmail);
    expect(sent[0]).toBeInstanceOf(AdminSetUserMFAPreferenceCommand);
    expect((sent[0] as AdminSetUserMFAPreferenceCommand).input).toEqual({
      UserPoolId: 'eu-west-1_TESTPOOL1', Username: 'the-sub', SoftwareTokenMfaSettings: { Enabled: false, PreferredMfa: false },
    });
    expect((sent[1] as AdminSetUserMFAPreferenceCommand).input).toMatchObject({ Username: 'a@example.org' });
  });
  it('resetMfa: UserNotFoundException propagates (the service maps it)', async () => {
    const { p } = stubbed(() => { throw Object.assign(new Error('nope'), { name: 'UserNotFoundException' }); });
    await expect(p.resetMfa(bySub)).rejects.toMatchObject({ name: 'UserNotFoundException' });
  });
});

describe('CognitoIdentityProvider account state, resend invite and password reset', () => {
  it('getAccountState: Cognito UserStatus by sub; null when there is no native user', async () => {
    const { p } = stubbed(() => ({ UserStatus: 'FORCE_CHANGE_PASSWORD' }));
    expect(await p.getAccountState(bySub)).toEqual({ status: 'FORCE_CHANGE_PASSWORD' });
    const gone = stubbed(() => { throw Object.assign(new Error('nope'), { name: 'UserNotFoundException' }); });
    expect(await gone.p.getAccountState(bySub)).toBeNull();
  });
  // Not the sub: in a pool whose only sign-in name is the email, AdminCreateUser refuses any other Username.
  it('resendInvite: AdminCreateUser with MessageAction RESEND by email and no password given', async () => {
    const { p, sent } = stubbed(() => ({}));
    await p.resendInvite(bySub);
    expect(sent[0]).toBeInstanceOf(AdminCreateUserCommand);
    expect((sent[0] as AdminCreateUserCommand).input).toEqual({ UserPoolId: 'eu-west-1_TESTPOOL1', Username: 'a@example.org', MessageAction: 'RESEND', DesiredDeliveryMediums: ['EMAIL'] });
  });
  it('resetPassword: AdminUserGlobalSignOut first, then AdminResetUserPassword', async () => {
    const { p, sent } = stubbed(() => ({}));
    await p.resetPassword(byEmail);
    expect(sent[0]).toBeInstanceOf(AdminUserGlobalSignOutCommand);
    expect(sent[1]).toBeInstanceOf(AdminResetUserPasswordCommand);
    expect((sent[0] as AdminUserGlobalSignOutCommand).input).toEqual({ UserPoolId: 'eu-west-1_TESTPOOL1', Username: 'a@example.org' });
  });
  it('resetPassword: when the sign-out fails the reset is never sent', async () => {
    const { p, sent } = stubbed(() => { throw Object.assign(new Error('boom'), { name: 'InternalErrorException' }); });
    await expect(p.resetPassword(bySub)).rejects.toThrow('boom');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toBeInstanceOf(AdminUserGlobalSignOutCommand);
  });
});
