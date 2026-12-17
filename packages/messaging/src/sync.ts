import { sql, type Kysely } from 'kysely';
import type { TwilioCreds, TwilioPort } from './twilio-port';

// Any Kysely schema: the sync writes two tables with raw SQL and needs no generated types.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyDb = Kysely<any>;

export interface SyncResult {
  ok: boolean;
  senders: number;
  templates: number;
  /** Rows no longer in Twilio, now marked missing. */
  sendersMissing: number;
  templatesMissing: number;
  /** Set when Twilio refused or could not be reached; the tables are then left as they were. */
  error?: string;
}

/**
 * Reads Twilio's senders and templates into `twilio_senders` and `twilio_templates`: what is there is upserted
 * (sender `available`, template with its WhatsApp approval state); what is not there any more is marked `missing`, never
 * deleted. It never touches `messaging_mappings` or `messaging_country_senders`: an admin decides what a changed sender
 * or template means for a mapping (design 5.1). Twilio is read completely before anything is written, so a failed read
 * changes nothing but `messaging_config.last_error`. `db` may be the caller's transaction; the writes then join it.
 */
export async function syncTwilio(db: AnyDb, twilio: TwilioPort, creds: TwilioCreds): Promise<SyncResult> {
  let senders: Awaited<ReturnType<TwilioPort['listSenders']>>;
  let templates: Awaited<ReturnType<TwilioPort['listTemplates']>>;
  try {
    senders = await twilio.listSenders(creds);
    templates = await twilio.listTemplates(creds);
  } catch (e) {
    // Message text only: the error never holds a credential (requests carry them in a header, and TwilioHttpError names no body).
    const error = `Sync failed: ${(e instanceof Error ? e.message : 'unknown error').slice(0, 200)}`;
    await sql`update messaging_config set last_error = ${error} where id = 1`.execute(db);
    return { ok: false, senders: 0, templates: 0, sendersMissing: 0, templatesMissing: 0, error };
  }
  const inTx = <T>(fn: (tx: AnyDb) => Promise<T>): Promise<T> => (db.isTransaction ? fn(db) : db.transaction().execute(fn));
  return inTx(async (tx) => {
    for (const s of senders) {
      await sql`insert into twilio_senders (sid, kind, address, state, last_seen_at) values (${s.sid}, ${s.kind}, ${s.address}, 'available', now())
        on conflict (sid) do update set kind = excluded.kind, address = excluded.address, state = 'available', last_seen_at = now()`.execute(tx);
    }
    for (const t of templates) {
      await sql`insert into twilio_templates (content_sid, name, language, variables, body, whatsapp_state, last_seen_at)
        values (${t.contentSid}, ${t.name}, ${t.language}, ${t.variables}::text[], ${t.body}, ${t.whatsappState}, now())
        on conflict (content_sid) do update set name = excluded.name, language = excluded.language, variables = excluded.variables,
          body = excluded.body, whatsapp_state = excluded.whatsapp_state, last_seen_at = now()`.execute(tx);
    }
    // Not refreshed by this run: now() is the transaction start, which every row written above carries.
    const sendersMissing = (await sql`update twilio_senders set state = 'missing' where last_seen_at < now() and state <> 'missing'`.execute(tx)).numAffectedRows ?? 0n;
    const templatesMissing = (await sql`update twilio_templates set whatsapp_state = 'missing' where last_seen_at < now() and whatsapp_state <> 'missing'`.execute(tx)).numAffectedRows ?? 0n;
    await sql`update messaging_config set last_synced_at = now(), last_error = null where id = 1`.execute(tx);
    return { ok: true, senders: senders.length, templates: templates.length, sendersMissing: Number(sendersMissing), templatesMissing: Number(templatesMissing) };
  });
}
