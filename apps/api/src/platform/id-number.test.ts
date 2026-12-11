import 'reflect-metadata';
import { randomBytes } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DecryptCommand, GenerateDataKeyCommand } from '@aws-sdk/client-kms';
import { KmsIdNumbers } from './id-number';
import { idNumbersFromEnv } from './id-number.env';
import { FakeIdNumbers } from './id-number.fake';

const ID = '29801011234567';
const ARABIC_ID = '٢٩٨٠١٠١١٢٣٤٥٦٧';
const CTX = 'person:00000000-0000-0000-0000-000000000001:national_id';

/** Mock KMS: GenerateDataKey makes a random 32-byte key and "wraps" it by prefixing; Decrypt unwraps. Counts calls. */
function mockKms() {
  const calls = { generate: 0, decrypt: 0 };
  const send = vi.fn((cmd: unknown) => {
    if (cmd instanceof GenerateDataKeyCommand) {
      calls.generate++;
      if (cmd.input.EncryptionContext?.purpose !== 'bms-id-number') return Promise.reject(new Error('missing encryption context'));
      const plain = randomBytes(32);
      return Promise.resolve({ Plaintext: new Uint8Array(plain), CiphertextBlob: new Uint8Array(Buffer.concat([Buffer.from('EDK:'), plain])) });
    }
    if (cmd instanceof DecryptCommand) {
      calls.decrypt++;
      if (cmd.input.EncryptionContext?.purpose !== 'bms-id-number') return Promise.reject(new Error('missing encryption context'));
      const blob = Buffer.from(cmd.input.CiphertextBlob as Uint8Array);
      return Promise.resolve({ Plaintext: new Uint8Array(blob.subarray(4)) });
    }
    return Promise.reject(new Error('unexpected command'));
  });
  return { kms: { send } as never, calls, send };
}
const make = (kms: never, now?: () => number, max?: number) => new KmsIdNumbers(kms, 'key-arn', 'hmac-secret', now, max);

describe('KmsIdNumbers', () => {
  it('round-trips and reports last4', async () => {
    const { kms } = mockKms();
    const ids = make(kms);
    const s = await ids.seal(ID, CTX);
    expect(s.last4).toBe('4567');
    expect(s.enc.includes(Buffer.from(ID))).toBe(false);
    expect(await ids.open(s.enc, CTX)).toBe(ID);
    expect(s.hmac.equals(ids.hmac(ID))).toBe(true);
  });

  it('keeps leading zeros, uppercases letters, strips separators', async () => {
    const { kms } = mockKms();
    const ids = make(kms);
    expect(await ids.open((await ids.seal('0012 345-6789', CTX)).enc, CTX)).toBe('00123456789');
    expect(ids.hmac('a1234567')).toEqual(ids.hmac('A-1234567'));
    expect((await ids.seal('ab-1234', CTX)).last4).toBe('1234');
    expect(ids.hmac('0012345')).not.toEqual(ids.hmac('12345'));
  });

  it('hmac normalizes Arabic-Indic digits and differs for one changed digit', () => {
    const ids = make(mockKms().kms);
    expect(ids.hmac(ID).equals(ids.hmac(ARABIC_ID))).toBe(true);
    expect(ids.hmac(ID).equals(ids.hmac('29801011234568'))).toBe(false);
    expect(ids.hmac(ID)).toHaveLength(32);
  });

  it('1,000 seals make one GenerateDataKey call; each has its own IV', async () => {
    const { kms, calls } = mockKms();
    const ids = make(kms);
    const sealed = await Promise.all(Array.from({ length: 1000 }, () => ids.seal(ID, CTX)));
    expect(calls.generate).toBe(1);
    expect(new Set(sealed.map((s) => s.enc.toString('hex'))).size).toBe(1000);
  });

  it('refreshes the data key after 24 h; the old key is still opened (expired cache entry: one Decrypt)', async () => {
    const { kms, calls } = mockKms();
    let t = 1_000_000;
    const ids = make(kms, () => t);
    const a = await ids.seal(ID, CTX);
    t += 24 * 3600 * 1000 + 1;
    const b = await ids.seal(ID, CTX);
    expect(calls.generate).toBe(2);
    expect(await ids.open(a.enc, CTX)).toBe(ID);
    expect(await ids.open(b.enc, CTX)).toBe(ID);
    expect(calls.decrypt).toBe(1);
  });

  it('a fresh instance decrypts an unknown data key with one Decrypt call, then caches it', async () => {
    const { kms, calls } = mockKms();
    const writer = make(kms);
    const a = await writer.seal(ID, CTX);
    const reader = make(kms);
    for (let i = 0; i < 5; i++) expect(await reader.open(a.enc, CTX)).toBe(ID);
    expect(calls.decrypt).toBe(1);
    expect(calls.generate).toBe(1);
  });

  it('a tampered byte anywhere throws', async () => {
    const { kms } = mockKms();
    const ids = make(kms);
    const s = await ids.seal(ID, CTX);
    for (const i of [0, 3, s.enc.length - 40, s.enc.length - 20, s.enc.length - 1]) {
      const bad = Buffer.from(s.enc);
      bad[i] = bad[i]! ^ 0x01;
      await expect(make(kms).open(bad, CTX)).rejects.toThrow();
      await expect(ids.open(bad, CTX)).rejects.toThrow();
    }
    await expect(ids.open(Buffer.alloc(3), CTX)).rejects.toThrow();
  });

  it('rejects a value with no digits or letters', async () => {
    const ids = make(mockKms().kms);
    await expect(ids.seal(' - ', CTX)).rejects.toThrow();
    expect(() => ids.hmac('')).toThrow();
  });

  it('a value opened with a different context fails', async () => {
    const { kms } = mockKms();
    const ids = make(kms);
    const s = await ids.seal(ID, CTX);
    await expect(ids.open(s.enc, 'person:other:national_id')).rejects.toThrow();
    await expect(ids.open(s.enc, '')).rejects.toThrow();
  });

  it('rejects canonical lengths under 5 or over 32', async () => {
    const ids = make(mockKms().kms);
    await expect(ids.seal('1234', CTX)).rejects.toThrow();
    expect((await ids.seal('12345', CTX)).last4).toBe('2345');
    expect((await ids.seal('1'.repeat(32), CTX)).last4).toBe('1111');
    await expect(ids.seal('1'.repeat(33), CTX)).rejects.toThrow();
    expect(() => ids.hmac('1234')).toThrow();
    expect(() => ids.hmac('1'.repeat(33))).toThrow();
    expect(() => ids.hmac('1'.repeat(32))).not.toThrow();
    expect(() => ids.hmac('12345')).not.toThrow();
  });

  it('the decrypted-key cache is bounded: N+1 distinct keys evict the least recently used', async () => {
    const { kms, calls } = mockKms();
    let t = 1_000_000;
    const writer = make(kms, () => t);
    const sealed = [];
    for (let i = 0; i < 3; i++) {
      sealed.push(await writer.seal(ID, CTX));
      t += 24 * 3600 * 1000 + 1; // forces a new data key each time
    }
    expect(calls.generate).toBe(3);
    const reader = make(kms, () => t, 2);
    for (const x of sealed) await reader.open(x.enc, CTX);
    expect(calls.decrypt).toBe(3);
    await reader.open(sealed[2]!.enc, CTX);
    await reader.open(sealed[1]!.enc, CTX);
    expect(calls.decrypt).toBe(3); // two newest still cached
    await reader.open(sealed[0]!.enc, CTX);
    expect(calls.decrypt).toBe(4); // oldest was evicted
  });

  it('a cached key expires after the TTL and is unwrapped again', async () => {
    const { kms, calls } = mockKms();
    let t = 1_000_000;
    const a = await make(kms, () => t).seal(ID, CTX);
    const reader = make(kms, () => t);
    await reader.open(a.enc, CTX);
    t += 24 * 3600 * 1000 + 1;
    await reader.open(a.enc, CTX);
    expect(calls.decrypt).toBe(2);
  });

  it('a failed Decrypt is retried, not cached', async () => {
    const { kms, send } = mockKms();
    const a = await make(kms).seal(ID, CTX);
    let fail = true;
    const flaky = { send: (c: unknown) => (fail ? Promise.reject(new Error('throttled')) : send(c)) };
    const reader = make(flaky as never);
    await expect(reader.open(a.enc, CTX)).rejects.toThrow('throttled');
    fail = false;
    expect(await reader.open(a.enc, CTX)).toBe(ID);
  });

  it('never logs the plaintext, the HMAC key or the data key (seal, open, error path)', async () => {
    const lines: string[] = [];
    const grab = (...a: unknown[]) => { lines.push(a.map((x) => (x instanceof Error ? `${x.message}${x.stack}` : String(x))).join(' ')); };
    const spies = [
      vi.spyOn(Logger.prototype, 'log').mockImplementation(grab),
      vi.spyOn(Logger.prototype, 'warn').mockImplementation(grab),
      vi.spyOn(Logger.prototype, 'error').mockImplementation(grab),
      vi.spyOn(Logger.prototype, 'debug').mockImplementation(grab),
      vi.spyOn(Logger.prototype, 'verbose').mockImplementation(grab),
      vi.spyOn(console, 'log').mockImplementation(grab),
      vi.spyOn(console, 'error').mockImplementation(grab),
      vi.spyOn(console, 'warn').mockImplementation(grab),
      vi.spyOn(process.stdout, 'write').mockImplementation((c) => { grab(c); return true; }),
      vi.spyOn(process.stderr, 'write').mockImplementation((c) => { grab(c); return true; }),
    ];
    try {
      const { kms } = mockKms();
      const ids = make(kms);
      const s = await ids.seal(ID, CTX);
      await ids.open(s.enc, CTX);
      const bad = Buffer.from(s.enc); bad[bad.length - 1] = bad[bad.length - 1]! ^ 1;
      await make(kms).open(bad, CTX).catch(() => undefined);
      const failing = new KmsIdNumbers({ send: () => Promise.reject(new Error('kms down')) } as never, 'k', 'hmac-secret');
      await failing.seal(ID, CTX).catch(() => undefined);
      await ids.seal('  ', CTX).catch(() => undefined);
    } finally {
      spies.forEach((s) => s.mockRestore());
    }
    const all = lines.join('\n');
    expect(all).not.toContain(ID);
    expect(all).not.toContain('hmac-secret');
    expect(all).not.toContain('EDK:');
  });
});

describe('FakeIdNumbers', () => {
  it('round-trips with the same contract', async () => {
    const f = new FakeIdNumbers();
    const s = await f.seal(ID, CTX);
    expect(s.last4).toBe('4567');
    expect(await f.open(s.enc, CTX)).toBe(ID);
    expect(f.hmac(ID).equals(f.hmac(ARABIC_ID))).toBe(true);
  });
});

describe('idNumbersFromEnv', () => {
  afterEach(() => vi.unstubAllEnvs());
  it('uses KMS when ID_NUMBER_KEY_ID is set (needs ID_HMAC_KEY)', () => {
    expect(idNumbersFromEnv({ ID_NUMBER_KEY_ID: 'arn:k', ID_HMAC_KEY: 'h', NODE_ENV: 'production' })).toBeInstanceOf(KmsIdNumbers);
    expect(() => idNumbersFromEnv({ ID_NUMBER_KEY_ID: 'arn:k', NODE_ENV: 'production' })).toThrow(/ID_HMAC_KEY/);
  });
  it('falls back to the fake only when NODE_ENV is test; otherwise fails fast', () => {
    expect(idNumbersFromEnv({ NODE_ENV: 'test' })).toBeInstanceOf(FakeIdNumbers);
    expect(() => idNumbersFromEnv({ NODE_ENV: 'production' })).toThrow(/ID_NUMBER_KEY_ID/);
    expect(() => idNumbersFromEnv({})).toThrow(/ID_NUMBER_KEY_ID/);
  });
});
