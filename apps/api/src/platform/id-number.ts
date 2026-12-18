import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { DecryptCommand, GenerateDataKeyCommand, type KMSClient } from '@aws-sdk/client-kms';
import { Logger } from '@nestjs/common';
import { normalizeDigits } from '@bms/shared';

/** Seals national ID numbers (envelope encryption) and hashes them for duplicate matching. Nothing here logs values. */
export interface IdNumbers {
  /** `context` (e.g. `person:<uuid>:national_id`) is bound into the GCM tag: open() must pass the same one. */
  seal(plain: string, context: string): Promise<{ enc: Buffer; last4: string; hmac: Buffer }>;
  /** Seals any short secret as it is (no canonical form, no last4): a token. Opened with open() and the same context. */
  sealSecret(plain: string, context: string): Promise<Buffer>;
  open(enc: Buffer, context: string): Promise<string>;
  /** HMAC-SHA256 over the canonical value; deterministic, so equal IDs match without comparing plaintext. */
  hmac(plain: string): Buffer;
}
export const ID_NUMBERS = Symbol('BMS_ID_NUMBERS');

const VERSION = 1;
const IV_LEN = 12;
const TAG_LEN = 16;
const KEY_TTL_MS = 24 * 3600 * 1000;
const MIN_LEN = 5; // last4 must never be the whole ID
const MAX_LEN = 32;
const DEFAULT_MAX_KEYS = 100;
const ENCRYPTION_CONTEXT = { purpose: 'bms-id-number' };

/** Digits and letters only (passports), Arabic-Indic digits converted, letters uppercased, leading zeros kept. */
export function canonicalIdNumber(plain: string): string {
  const c = normalizeDigits(plain).replace(/[^0-9A-Za-z]/g, '').toUpperCase();
  if (c.length < MIN_LEN || c.length > MAX_LEN) throw new Error(`id number must have ${MIN_LEN} to ${MAX_LEN} digits or letters`);
  return c;
}

type KmsLike = Pick<KMSClient, 'send'>;
interface DataKey { key: Buffer; edk: Buffer }

export class KmsIdNumbers implements IdNumbers {
  private readonly logger = new Logger(KmsIdNumbers.name);
  private current?: { dk: DataKey; expires: number };
  private generating?: Promise<DataKey>;
  /** Bounded LRU (size cap + TTL) of unwrapped data keys by encrypted-key hex; one Decrypt per unknown key. */
  private readonly known = new Map<string, { p: Promise<Buffer>; expires: number }>();

  constructor(
    private readonly kms: KmsLike,
    private readonly keyId: string,
    private readonly hmacKey: string,
    private readonly now: () => number = Date.now,
    private readonly maxKeys: number = DEFAULT_MAX_KEYS,
  ) {}

  hmac(plain: string): Buffer {
    return createHmac('sha256', this.hmacKey).update(canonicalIdNumber(plain), 'utf8').digest();
  }

  async seal(plain: string, context: string): Promise<{ enc: Buffer; last4: string; hmac: Buffer }> {
    const canon = canonicalIdNumber(plain);
    return { enc: await this.sealSecret(canon, context), last4: canon.slice(-4), hmac: this.hmac(canon) };
  }

  async sealSecret(plain: string, context: string): Promise<Buffer> {
    const { key, edk } = await this.dataKey();
    const header = Buffer.alloc(3 + edk.length);
    header[0] = VERSION;
    header.writeUInt16BE(edk.length, 1);
    edk.copy(header, 3);
    const iv = randomBytes(IV_LEN);
    const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_LEN });
    cipher.setAAD(Buffer.concat([header, Buffer.from(context, 'utf8')]));
    const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return Buffer.concat([header, iv, ct, cipher.getAuthTag()]);
  }

  async open(enc: Buffer, context: string): Promise<string> {
    if (enc.length < 3 || enc[0] !== VERSION) throw new Error('unsupported id number format');
    const edkLen = enc.readUInt16BE(1);
    const headerLen = 3 + edkLen;
    if (enc.length < headerLen + IV_LEN + TAG_LEN) throw new Error('id number ciphertext is truncated');
    const header = enc.subarray(0, headerLen);
    const key = await this.unwrap(enc.subarray(3, headerLen));
    const iv = enc.subarray(headerLen, headerLen + IV_LEN);
    const ct = enc.subarray(headerLen + IV_LEN, enc.length - TAG_LEN);
    const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_LEN });
    decipher.setAAD(Buffer.concat([header, Buffer.from(context, 'utf8')]));
    decipher.setAuthTag(enc.subarray(enc.length - TAG_LEN));
    try {
      return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
    } catch {
      throw new Error('id number failed authentication');
    }
  }

  private async dataKey(): Promise<DataKey> {
    if (this.current && this.current.expires > this.now()) return this.current.dk;
    this.generating ??= this.generate().finally(() => { this.generating = undefined; });
    return this.generating;
  }

  private async generate(): Promise<DataKey> {
    const out = await this.kms.send(new GenerateDataKeyCommand({ KeyId: this.keyId, KeySpec: 'AES_256', EncryptionContext: ENCRYPTION_CONTEXT }));
    if (!out.Plaintext || !out.CiphertextBlob) throw new Error('KMS returned no data key');
    const dk = { key: Buffer.from(out.Plaintext), edk: Buffer.from(out.CiphertextBlob) };
    this.current = { dk, expires: this.now() + KEY_TTL_MS };
    this.remember(dk.edk.toString('hex'), Promise.resolve(dk.key));
    this.logger.debug('id number data key generated');
    return dk;
  }

  private remember(id: string, p: Promise<Buffer>): void {
    this.known.delete(id);
    this.known.set(id, { p, expires: this.now() + KEY_TTL_MS });
    while (this.known.size > this.maxKeys) this.known.delete(this.known.keys().next().value as string);
  }

  private unwrap(edk: Buffer): Promise<Buffer> {
    const id = edk.toString('hex');
    const hit = this.known.get(id);
    if (hit && hit.expires > this.now()) {
      this.remember(id, hit.p); // refresh LRU position (and TTL)
      return hit.p;
    }
    const p = this.kms
      .send(new DecryptCommand({ CiphertextBlob: new Uint8Array(edk), KeyId: this.keyId, EncryptionContext: ENCRYPTION_CONTEXT }))
      .then((out) => {
        if (!out.Plaintext) throw new Error('KMS returned no data key');
        return Buffer.from(out.Plaintext);
      })
      .catch((e: unknown) => {
        this.known.delete(id); // failures are not cached
        throw e;
      });
    this.remember(id, p);
    return p;
  }
}
