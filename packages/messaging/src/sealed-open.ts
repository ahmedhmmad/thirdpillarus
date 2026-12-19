import { createDecipheriv } from 'node:crypto';

/** The envelope format of apps/api/src/platform/id-number.ts: version byte, 2-byte length of the wrapped data key, the wrapped key, IV, ciphertext, GCM tag. */
export const SEALED_VERSION = 1;
export const SEALED_IV_LEN = 12;
export const SEALED_TAG_LEN = 16;
export const SEALED_KEY_TTL_MS = 24 * 3600 * 1000;
export const SEALED_DEFAULT_MAX_KEYS = 100;
/** The KMS encryption context every data key is wrapped under. */
export const SEALED_ENCRYPTION_CONTEXT = { purpose: 'bms-id-number' } as const;

/** Unwraps one data key (a KMS Decrypt with the ID-number key and SEALED_ENCRYPTION_CONTEXT). */
export type UnwrapKey = (wrappedKey: Buffer) => Promise<Buffer>;

/**
 * Opens what the API sealed (ID numbers, tokens). Shared by the API and the worker so there is one reading of the format. `context`
 * (for example `token:invitation:<id>`) is bound into the GCM tag: a different one fails authentication. Keeps a bounded cache
 * (size cap + TTL) of unwrapped data keys, one Decrypt per unknown key; failures are not cached. Never logs a value.
 */
export class SealedOpener {
  private readonly known = new Map<string, { p: Promise<Buffer>; expires: number }>();

  constructor(
    private readonly unwrapKey: UnwrapKey,
    private readonly now: () => number = Date.now,
    private readonly maxKeys: number = SEALED_DEFAULT_MAX_KEYS,
  ) {}

  /** Seeds the cache with a key the caller just generated, so opening what it sealed needs no Decrypt. */
  remember(id: string, p: Promise<Buffer>): void {
    this.known.delete(id);
    this.known.set(id, { p, expires: this.now() + SEALED_KEY_TTL_MS });
    while (this.known.size > this.maxKeys) this.known.delete(this.known.keys().next().value as string);
  }

  async open(enc: Buffer, context: string): Promise<string> {
    if (enc.length < 3 || enc[0] !== SEALED_VERSION) throw new Error('unsupported id number format');
    const edkLen = enc.readUInt16BE(1);
    const headerLen = 3 + edkLen;
    if (enc.length < headerLen + SEALED_IV_LEN + SEALED_TAG_LEN) throw new Error('id number ciphertext is truncated');
    const header = enc.subarray(0, headerLen);
    const key = await this.unwrap(enc.subarray(3, headerLen));
    const iv = enc.subarray(headerLen, headerLen + SEALED_IV_LEN);
    const ct = enc.subarray(headerLen + SEALED_IV_LEN, enc.length - SEALED_TAG_LEN);
    const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: SEALED_TAG_LEN });
    decipher.setAAD(Buffer.concat([header, Buffer.from(context, 'utf8')]));
    decipher.setAuthTag(enc.subarray(enc.length - SEALED_TAG_LEN));
    try {
      return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
    } catch {
      throw new Error('id number failed authentication');
    }
  }

  private unwrap(edk: Buffer): Promise<Buffer> {
    const id = edk.toString('hex');
    const hit = this.known.get(id);
    if (hit && hit.expires > this.now()) {
      this.remember(id, hit.p); // refresh LRU position (and TTL)
      return hit.p;
    }
    const p = this.unwrapKey(edk).catch((e: unknown) => {
      this.known.delete(id); // failures are not cached
      throw e;
    });
    this.remember(id, p);
    return p;
  }
}
