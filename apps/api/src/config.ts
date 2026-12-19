import { createHash, createPrivateKey, createPublicKey } from 'node:crypto';

/**
 * Field app settings, read from the environment (rendered from SSM by infra/scripts/render-env.sh).
 * The signing key is an Ed25519 private key: the 32-byte seed, base64 (made by scripts/field-signing-key.ts).
 */
export interface FieldSettings {
  /** Base64 Ed25519 seed. Secret: never log it. */
  signingKey: string;
  /** Short id of the public key, sent in signed packages so the app can pick the right key. */
  signingPublicKeyId: string;
  minAppVersion: string;
  onlineTimeoutMs: number;
}

/** A fixed, public test seed. It signs nothing real; only NODE_ENV=test may fall back to it. */
export const TEST_FIELD_SIGNING_KEY = Buffer.alloc(32, 7).toString('base64');

const PKCS8_ED25519_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

/** Id of the public key matching a seed: the first 8 bytes of its SHA-256, hex. Public values only. */
export function publicKeyIdFromSeed(seedBase64: string): string {
  const seed = Buffer.from(seedBase64, 'base64');
  if (seed.length !== 32) throw new Error('FIELD_SIGNING_KEY must be a base64 Ed25519 seed of 32 bytes');
  const priv = createPrivateKey({ key: Buffer.concat([PKCS8_ED25519_PREFIX, seed]), format: 'der', type: 'pkcs8' });
  const rawPublic = createPublicKey(priv).export({ format: 'der', type: 'spki' }).subarray(-32);
  return createHash('sha256').update(rawPublic).digest('hex').slice(0, 16);
}

/** A fixed, public test key for the public-page rate counters; only NODE_ENV=test may fall back to it. */
export const TEST_PUBLIC_RATE_KEY = 'test-public-rate-key-0123456789abcdef';

/**
 * The server-side key the public rate counters are HMAC'd with (so a leaked counter table does not reveal addresses). Secret: never log it.
 * Rendered from SSM /bms/public-rate-key by infra/scripts/render-env.sh; at least 32 characters (e.g. `openssl rand -base64 32`).
 */
export function publicRateKeyFromEnv(env: NodeJS.ProcessEnv = process.env): string {
  const key = env.PUBLIC_RATE_KEY?.trim();
  if (key) {
    if (key.length < 32) throw new Error('PUBLIC_RATE_KEY must be at least 32 characters');
    return key;
  }
  if (env.NODE_ENV === 'test') return TEST_PUBLIC_RATE_KEY;
  throw new Error('PUBLIC_RATE_KEY is required (create it with openssl rand -base64 32 and store it in SSM /bms/public-rate-key as a SecureString)');
}

/** Minimum app version; read per request so it can be raised without a code change. */
export const minAppVersionFromEnv = (env: NodeJS.ProcessEnv = process.env): string => env.FIELD_APP_MIN_VERSION?.trim() || '0.0.0';

export function fieldSettingsFromEnv(env: NodeJS.ProcessEnv = process.env): FieldSettings {
  let signingKey = env.FIELD_SIGNING_KEY?.trim();
  if (!signingKey) {
    if (env.NODE_ENV !== 'test') {
      throw new Error('FIELD_SIGNING_KEY is required (create it with scripts/field-signing-key.ts and store it in SSM /bms/field-signing-key)');
    }
    signingKey = TEST_FIELD_SIGNING_KEY;
  }
  const timeoutRaw = env.FIELD_ONLINE_TIMEOUT_MS?.trim();
  const onlineTimeoutMs = timeoutRaw ? Number(timeoutRaw) : 3000;
  if (!Number.isInteger(onlineTimeoutMs) || onlineTimeoutMs <= 0) throw new Error(`Invalid FIELD_ONLINE_TIMEOUT_MS: ${timeoutRaw}`);
  return {
    signingKey,
    signingPublicKeyId: env.FIELD_SIGNING_PUBLIC_KEY_ID?.trim() || publicKeyIdFromSeed(signingKey),
    minAppVersion: minAppVersionFromEnv(env),
    onlineTimeoutMs,
  };
}
