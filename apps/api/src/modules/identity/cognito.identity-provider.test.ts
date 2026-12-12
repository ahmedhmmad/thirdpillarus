import { describe, expect, it } from 'vitest';
import { AdminCreateUserCommand } from '@aws-sdk/client-cognito-identity-provider';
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
