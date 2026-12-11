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

/** Mock KMS: GenerateDataKey makes a random 32-byte key and "wraps" it by prefixing; Decrypt unwraps. Counts calls. */
function mockKms() {
  const calls = { generate: 0, decrypt: 0 };
  const send = vi.fn((cmd: unknown) => {
    if (cmd instanceof GenerateDataKeyCommand) {
      calls.generate++;
      const plain = randomBytes(32);
      return Promise.resolve({ Plaintext: new Uint8Array(plain), CiphertextBlob: new Uint8Array(Buffer.concat([Buffer.from('EDK:'), plain])) });
    }
    if (cmd instanceof DecryptCommand) {
      calls.decrypt++;
      const blob = Buffer.from(cmd.input.CiphertextBlob as Uint8Array);
      return Promise.resolve({ Plaintext: new Uint8Array(blob.subarray(4)) });
    }
    return Promise.reject(new Error('unexpected command'));
  });
  return { kms: { send } as never, calls, send };
}
const make = (kms: never, now?: () => number) => new KmsIdNumbers(kms, 'key-arn', 'hmac-secret', now);

describe('KmsIdNumbers', () => {
  it('round-trips and reports last4', async () => {
    const { kms } = mockKms();
    const ids = make(kms);
    const s = await ids.seal(ID);
    expect(s.last4).toBe('4567');
    expect(s.enc.includes(Buffer.from(ID))).toBe(false);
    expect(await ids.open(s.enc)).toBe(ID);
    expect(s.hmac.equals(ids.hmac(ID))).toBe(true);
  });

  it('keeps leading zeros, uppercases letters, strips separators', async () => {
    const { kms } = mockKms();
    const ids = make(kms);
    expect(await ids.open((await ids.seal('0012 345-6789')).enc)).toBe('00123456789');
    expect(ids.hmac('a1234567')).toEqual(ids.hmac('A-1234567'));
    expect((await ids.seal('ab-1234')).last4).toBe('1234');
    expect(ids.hmac('0123')).not.toEqual(ids.hmac('123'));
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
    const sealed = await Promise.all(Array.from({ length: 1000 }, () => ids.seal(ID)));
    expect(calls.generate).toBe(1);
    expect(new Set(sealed.map((s) => s.enc.toString('hex'))).size).toBe(1000);
  });

  it('refreshes the data key after 24 h and still opens old values (cached, no Decrypt)', async () => {
    const { kms, calls } = mockKms();
    let t = 1_000_000;
    const ids = make(kms, () => t);
    const a = await ids.seal(ID);
    t += 24 * 3600 * 1000 + 1;
    const b = await ids.seal(ID);
    expect(calls.generate).toBe(2);
    expect(await ids.open(a.enc)).toBe(ID);
    expect(await ids.open(b.enc)).toBe(ID);
    expect(calls.decrypt).toBe(0);
  });

  it('a fresh instance decrypts an unknown data key with one Decrypt call, then caches it', async () => {
    const { kms, calls } = mockKms();
    const writer = make(kms);
    const a = await writer.seal(ID);
    const reader = make(kms);
    for (let i = 0; i < 5; i++) expect(await reader.open(a.enc)).toBe(ID);
    expect(calls.decrypt).toBe(1);
    expect(calls.generate).toBe(1);
  });

  it('a tampered byte anywhere throws', async () => {
    const { kms } = mockKms();
    const ids = make(kms);
    const s = await ids.seal(ID);
    for (const i of [0, 3, s.enc.length - 40, s.enc.length - 20, s.enc.length - 1]) {
      const bad = Buffer.from(s.enc);
      bad[i] = bad[i]! ^ 0x01;
      await expect(make(kms).open(bad)).rejects.toThrow();
      await expect(ids.open(bad)).rejects.toThrow();
    }
    await expect(ids.open(Buffer.alloc(3))).rejects.toThrow();
  });

  it('rejects a value with no digits or letters', async () => {
    const ids = make(mockKms().kms);
    await expect(ids.seal(' - ')).rejects.toThrow();
    expect(() => ids.hmac('')).toThrow();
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
      const s = await ids.seal(ID);
      await ids.open(s.enc);
      const bad = Buffer.from(s.enc); bad[bad.length - 1] = bad[bad.length - 1]! ^ 1;
      await make(kms).open(bad).catch(() => undefined);
      const failing = new KmsIdNumbers({ send: () => Promise.reject(new Error('kms down')) } as never, 'k', 'hmac-secret');
      await failing.seal(ID).catch(() => undefined);
      await ids.seal('  ').catch(() => undefined);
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
    const s = await f.seal(ID);
    expect(s.last4).toBe('4567');
    expect(await f.open(s.enc)).toBe(ID);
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
