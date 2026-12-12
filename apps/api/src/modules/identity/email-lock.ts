import { sql, type Kysely } from 'kysely';
import type { DB } from '../../platform/db';

/** Namespace (first key) of the per-email provisioning locks; the admin-floor lock uses the single-bigint form. */
const EMAIL_LOCK_NAMESPACE = 7_310_002;

/**
 * Serialises provisioning per email until the transaction ends: the duplicate check, the identity step and the
 * users insert of one request cannot interleave with another's for the same email (so a concurrent attempt can never
 * replace or delete the identity of a user that is about to commit). Take it first, before the duplicate check.
 */
export async function lockEmail(tx: Kysely<DB>, email: string): Promise<void> {
  await sql`select pg_advisory_xact_lock(${EMAIL_LOCK_NAMESPACE}::int, hashtext(lower(${email})))`.execute(tx);
}
