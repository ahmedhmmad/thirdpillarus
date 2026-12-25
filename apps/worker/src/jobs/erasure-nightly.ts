import { sql, type Kysely } from 'kysely';
import type { ActiveConfig, TwilioPort } from '@bms/messaging';

export const ERASURE_NIGHTLY_QUEUE = 'families.erasure-nightly';
const BATCH = 200;
/** An outside copy that failed this many nights needs a person: the job fails, and the failed-job alert goes out. */
export const ERASURE_ATTEMPTS = 5;

export interface ErasureNightlyDeps {
  db: Kysely<any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  /** Without it (tests of other jobs) files wait. */
  files?: { delete(key: string): Promise<void> };
  /** The real client, never the send fake: a record Twilio does not know counts as deleted. */
  messaging?: { config: { current(): Promise<ActiveConfig> }; twilio: TwilioPort };
  log: (line: Record<string, unknown>) => void;
}
export interface ErasureNightlyResult { erased: number; blocked: number; later: number; failed: number; itemsDone: number; itemsLeft: number; purged: Record<string, number> }

/**
 * The nightly deletion of personal data (plan of 2026-12-25, A.6 and A4): what is too old, then the families whose 7 days are over, then the
 * copies outside the database (files, Twilio records). One family that fails does not stop the others.
 * Logs and errors carry counts and codes only: a Postgres error text can hold the row it refused.
 */
export async function runErasureNightly({ db, files, messaging, log }: ErasureNightlyDeps): Promise<ErasureNightlyResult> {
  const out: ErasureNightlyResult = { erased: 0, blocked: 0, later: 0, failed: 0, itemsDone: 0, itemsLeft: 0, purged: {} };
  const codes = new Set<string>();
  const codeOf = (e: unknown) => String((e as { code?: unknown }).code ?? (e as { status?: unknown }).status ?? 'error');

  for (;;) {
    const r = (await sql<{ r: Record<string, number> }>`select app.retention_purge(${BATCH}) as r`.execute(db)).rows[0]!.r;
    for (const [k, n] of Object.entries(r)) out.purged[k] = (out.purged[k] ?? 0) + n;
    if (Object.values(r).every((n) => n < BATCH)) break;
  }
  out.purged.apiAnswers = Number((await sql<{ n: string }>`select app.purge_idempotency_keys() as n`.execute(db)).rows[0]!.n);

  // Read once: a family that is blocked or fails stays due, and is tried again the next night.
  const due = (await sql<{ id: string }>`select id from app.erasures_due(10000) id`.execute(db)).rows;
  for (const { id } of due) {
    try {
      const { result } = (await sql<{ r: { result: 'erased' | 'blocked' | 'later' | 'skipped' } }>`select app.erase_family(${id}::uuid) as r`.execute(db)).rows[0]!.r;
      if (result !== 'skipped') out[result] += 1;
    } catch (e) {
      out.failed += 1;
      codes.add(codeOf(e));
    }
  }

  const cfg = messaging ? await messaging.config.current() : null;
  const creds = cfg?.accountSid && cfg.apiKeySid && cfg.apiKeySecret ? { accountSid: cfg.accountSid, apiKeySid: cfg.apiKeySid, apiKeySecret: cfg.apiKeySecret } : null;
  let stuck = false;
  for (let after = '0'; ;) {
    const items = (await sql<{ id: string; kind: 'file' | 'twilio'; ref: string; in_use: boolean }>`select id::text, kind, ref, in_use from app.erasure_items_open(${after}::bigint, ${BATCH})`.execute(db)).rows;
    for (const i of items) {
      after = i.id;
      if (!i.in_use && (i.kind === 'file' ? !files : !creds)) { out.itemsLeft += 1; continue; }
      try {
        if (!i.in_use) await (i.kind === 'file' ? files!.delete(i.ref) : messaging!.twilio.deleteMessage(creds!, i.ref));
        await sql`update erasure_items set done_at = now() where id = ${i.id}::bigint`.execute(db);
        out.itemsDone += 1;
      } catch (e) {
        codes.add(codeOf(e));
        out.itemsLeft += 1;
        const r = await sql<{ attempts: number }>`update erasure_items set attempts = attempts + 1 where id = ${i.id}::bigint returning attempts`.execute(db);
        if (r.rows[0]!.attempts >= ERASURE_ATTEMPTS) stuck = true;
      }
    }
    if (items.length < BATCH) break;
  }
  await sql`select app.finish_erasures()`.execute(db);

  log({ event: 'families.erasure_nightly', ...out, ...(codes.size ? { codes: [...codes] } : {}) });
  if (out.failed > 0 || stuck) throw new Error(`deletion of personal data needs a look: ${out.failed} families failed, ${out.itemsLeft} outside copies left (${[...codes].join(', ')})`);
  return out;
}
