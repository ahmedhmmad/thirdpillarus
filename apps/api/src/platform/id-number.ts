import { createCipheriv, createHmac, randomBytes } from 'node:crypto';
import { DecryptCommand, GenerateDataKeyCommand, type KMSClient } from '@aws-sdk/client-kms';
import { Logger } from '@nestjs/common';
import { SealedOpener, SEALED_ENCRYPTION_CONTEXT, SEALED_IV_LEN, SEALED_KEY_TTL_MS, SEALED_DEFAULT_MAX_KEYS, SEALED_VERSION } from '@bms/messaging';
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

const VERSION = SEALED_VERSION;
const IV_LEN = SEALED_IV_LEN;
const TAG_LEN = 16;
const KEY_TTL_MS = SEALED_KEY_TTL_MS;
const MIN_LEN = 5; // last4 must never be the whole ID
const MAX_LEN = 32;
const DEFAULT_MAX_KEYS = SEALED_DEFAULT_MAX_KEYS;
const ENCRYPTION_CONTEXT = SEALED_ENCRYPTION_CONTEXT;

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
  /** Opens what was sealed (shared with the worker); holds the bounded cache of unwrapped data keys. */
  private readonly opener: SealedOpener;

  constructor(
    private readonly kms: KmsLike,
    private readonly keyId: string,
    private readonly hmacKey: string,
    private readonly now: () => number = Date.now,
    maxKeys: number = DEFAULT_MAX_KEYS,
  ) {
    this.opener = new SealedOpener(
      (edk) => kms.send(new DecryptCommand({ CiphertextBlob: new Uint8Array(edk), KeyId: keyId, EncryptionContext: { ...ENCRYPTION_CONTEXT } })).then((out) => {
        if (!out.Plaintext) throw new Error('KMS returned no data key');
        return Buffer.from(out.Plaintext);
      }),
      now, maxKeys,
    );
  }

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

  open(enc: Buffer, context: string): Promise<string> {
    return this.opener.open(enc, context);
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
    this.opener.remember(dk.edk.toString('hex'), Promise.resolve(dk.key));
    this.logger.debug('id number data key generated');
    return dk;
  }

}
