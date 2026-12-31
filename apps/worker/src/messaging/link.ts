import { sql, type Kysely } from 'kysely';
import { SEALED_ENCRYPTION_CONTEXT, SealedOpener } from '@bms/messaging';
import { DecryptCommand, type KMSClient } from '@aws-sdk/client-kms';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyDb = Kysely<any>;

/** What a message's `linkRef` comes to at send time. `revoked`: the token no longer works (never sent). `unavailable`: it could not be read now (try again). */
export type LinkResult = { ok: true; link: string } | { ok: false; reason: 'revoked' | 'unavailable' };

export interface LinkResolver {
  resolve(db: AnyDb, outboxId: string): Promise<LinkResult>;
}

/** Where each kind of token is opened (design 5.6). */
const PATHS: Record<string, string> = { digital: '/id', invitation: '/apply/i', upload: '/apply/u' };

/**
 * Builds the link of one outbox row from its reference: reads the token row's sealed copy (app.outbox_link), unseals it with the ID-number
 * key (context `token:<kind>:<id>`) and composes `<APP_BASE_URL><path>#<token>`. The link goes to Twilio and nowhere else: it is never written
 * back, logged, or put in an error (a failure says `unavailable`, not why).
 */
export function linkResolver(opener: Pick<SealedOpener, 'open'>, baseUrl: string): LinkResolver {
  const base = baseUrl.replace(/\/+$/, '');
  return {
    async resolve(db, outboxId) {
      const r = (await sql<{ kind: string; token_id: string; ciphertext: Buffer | null; live: boolean }>`select * from app.outbox_link(${outboxId}::uuid)`.execute(db)).rows[0];
      if (!r || !r.live || !r.ciphertext) return { ok: false, reason: 'revoked' };
      const path = PATHS[r.kind];
      if (!path) return { ok: false, reason: 'revoked' };
      try {
        const token = await opener.open(r.ciphertext, `token:${r.kind}:${r.token_id}`);
        return { ok: true, link: `${base}${path}#${token}` };
      } catch {
        return { ok: false, reason: 'unavailable' };
      }
    },
  };
}

/** The ID-number key's data keys, unwrapped by KMS Decrypt as the API does (same key, same encryption context). */
export function kmsOpener(kms: Pick<KMSClient, 'send'>, keyId: string): SealedOpener {
  return new SealedOpener((edk) => kms.send(new DecryptCommand({ CiphertextBlob: new Uint8Array(edk), KeyId: keyId, EncryptionContext: { ...SEALED_ENCRYPTION_CONTEXT } })).then((out) => {
    if (!out.Plaintext) throw new Error('KMS returned no data key');
    return Buffer.from(out.Plaintext);
  }));
}
