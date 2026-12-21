import { describe, expect, it } from 'vitest';
import { fieldSettingsFromEnv, publicKeyIdFromSeed, publicRateKeyFromEnv, TEST_FIELD_SIGNING_KEY, TEST_PUBLIC_RATE_KEY } from './config';

const realKey = Buffer.alloc(32, 9).toString('base64');

describe('field settings', () => {
  it('refuses to start in production without FIELD_SIGNING_KEY', () => {
    expect(() => fieldSettingsFromEnv({ NODE_ENV: 'production' })).toThrow(/FIELD_SIGNING_KEY is required/);
    expect(() => fieldSettingsFromEnv({})).toThrow(/FIELD_SIGNING_KEY is required/);
  });

  it('tests get the fixed test key', () => {
    const s = fieldSettingsFromEnv({ NODE_ENV: 'test' });
    expect(s.signingKey).toBe(TEST_FIELD_SIGNING_KEY);
    expect(s.signingPublicKeyId).toBe(publicKeyIdFromSeed(TEST_FIELD_SIGNING_KEY));
  });

  it('defaults: min version 0.0.0, online timeout 3000 ms', () => {
    const s = fieldSettingsFromEnv({ NODE_ENV: 'production', FIELD_SIGNING_KEY: realKey });
    expect(s).toMatchObject({ signingKey: realKey, minAppVersion: '0.0.0', onlineTimeoutMs: 3000 });
    expect(s.signingPublicKeyId).toMatch(/^[0-9a-f]{16}$/);
    expect(s.signingPublicKeyId).not.toBe(publicKeyIdFromSeed(TEST_FIELD_SIGNING_KEY));
  });

  it('reads the overrides', () => {
    const s = fieldSettingsFromEnv({
      FIELD_SIGNING_KEY: realKey, FIELD_APP_MIN_VERSION: '1.2.0', FIELD_ONLINE_TIMEOUT_MS: '5000', FIELD_SIGNING_PUBLIC_KEY_ID: 'k1',
    });
    expect(s).toMatchObject({ minAppVersion: '1.2.0', onlineTimeoutMs: 5000, signingPublicKeyId: 'k1' });
  });

  it('rejects a bad timeout and a key that is not a 32-byte seed', () => {
    expect(() => fieldSettingsFromEnv({ FIELD_SIGNING_KEY: realKey, FIELD_ONLINE_TIMEOUT_MS: 'soon' })).toThrow(/FIELD_ONLINE_TIMEOUT_MS/);
    expect(() => fieldSettingsFromEnv({ FIELD_SIGNING_KEY: 'abc' })).toThrow(/32 bytes/);
  });
});

describe('publicRateKeyFromEnv', () => {
  it('refuses to start in production without PUBLIC_RATE_KEY, and a short one', () => {
    expect(() => publicRateKeyFromEnv({ NODE_ENV: 'production' })).toThrow(/PUBLIC_RATE_KEY is required/);
    expect(() => publicRateKeyFromEnv({})).toThrow(/PUBLIC_RATE_KEY is required/);
    expect(() => publicRateKeyFromEnv({ PUBLIC_RATE_KEY: 'short' })).toThrow(/at least 32/);
  });
  it('falls back to the fixed test key only under NODE_ENV=test, and uses the real one when set', () => {
    expect(publicRateKeyFromEnv({ NODE_ENV: 'test' })).toBe(TEST_PUBLIC_RATE_KEY);
    expect(publicRateKeyFromEnv({ NODE_ENV: 'production', PUBLIC_RATE_KEY: 'k'.repeat(40) })).toBe('k'.repeat(40));
  });
});
