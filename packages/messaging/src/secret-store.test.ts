import { describe, expect, it } from 'vitest';
import { GetParameterCommand, PutParameterCommand } from '@aws-sdk/client-ssm';
import { FakeSecretStore } from './secret-store.fake';
import { SecretVersionNotFound, SsmSecretStore } from './secret-store';

describe('SsmSecretStore', () => {
  it('puts a SecureString under the messaging key with Overwrite and returns the version', async () => {
    const sent: unknown[] = [];
    const store = new SsmSecretStore({ send: (c: unknown) => { sent.push(c); return Promise.resolve({ Version: 7 }); } } as never, 'alias/bms-staging-messaging');
    expect(await store.put('/bms/twilio/auth-token', 'v')).toBe(7);
    const cmd = sent[0] as PutParameterCommand;
    expect(cmd).toBeInstanceOf(PutParameterCommand);
    expect(cmd.input).toMatchObject({ Name: '/bms/twilio/auth-token', Value: 'v', Type: 'SecureString', KeyId: 'alias/bms-staging-messaging', Overwrite: true });
  });

  it('reads name:version with decryption, and maps ParameterVersionNotFound', async () => {
    const sent: GetParameterCommand[] = [];
    const store = new SsmSecretStore({
      send: (c: GetParameterCommand) => {
        sent.push(c);
        if (c.input.Name!.endsWith(':3')) return Promise.reject(Object.assign(new Error('gone'), { name: 'ParameterVersionNotFound' }));
        return Promise.resolve({ Parameter: { Value: 'secret' } });
      },
    } as never, 'alias/x');
    expect(await store.get('/bms/turnstile/secret', 5)).toBe('secret');
    expect(sent[0]!.input).toMatchObject({ Name: '/bms/turnstile/secret:5', WithDecryption: true });
    await expect(store.get('/bms/turnstile/secret', 3)).rejects.toBeInstanceOf(SecretVersionNotFound);
  });

  it('any other SSM error passes through (the store is unavailable, not the version gone)', async () => {
    const store = new SsmSecretStore({ send: () => Promise.reject(new Error('throttled')) } as never, 'alias/x');
    await expect(store.get('/bms/turnstile/secret', 1)).rejects.toThrow('throttled');
  });
});

describe('FakeSecretStore', () => {
  it('numbers versions from 1, keeps old versions readable, and forgets versions older than the newest 100', async () => {
    const s = new FakeSecretStore();
    for (let i = 1; i <= 101; i++) expect(await s.put('/bms/twilio/auth-token', `v${i}`)).toBe(i);
    expect(await s.get('/bms/twilio/auth-token', 101)).toBe('v101');
    expect(await s.get('/bms/twilio/auth-token', 2)).toBe('v2');
    await expect(s.get('/bms/twilio/auth-token', 1)).rejects.toBeInstanceOf(SecretVersionNotFound);
    expect(s.latestVersion('/bms/twilio/api-key-secret')).toBe(0);
  });
});
