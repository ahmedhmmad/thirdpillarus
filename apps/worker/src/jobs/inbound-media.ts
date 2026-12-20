import { sql, type Kysely } from 'kysely';
import type { ActiveConfig, TwilioPort } from '@bms/messaging';
import type { InboundMediaJob } from '@bms/shared';

/** What a family may send us and we keep (design: pictures, PDFs, voice notes). Anything else is refused and still removed from Twilio. */
export const ALLOWED_MEDIA_TYPES: readonly string[] = ['image/jpeg', 'image/png', 'application/pdf', 'audio/ogg', 'audio/mpeg'];
export const MAX_MEDIA_BYTES = 10 * 1024 * 1024;
/** Twilio sends at most 10 attachments with one message (MediaUrl0..9). */
const MAX_MEDIA = 10;

/** The files (documents) bucket. */
export interface MediaStore { put(key: string, body: Buffer, contentType: string): Promise<void> }

export interface InboundMediaDeps {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: Kysely<any>;
  config: { current(): Promise<ActiveConfig> };
  twilio: TwilioPort;
  store: MediaStore;
  log: (line: Record<string, unknown>) => void;
}

/**
 * Copies each attachment of one reply to S3 (`inbound/<inbound id>/<n>`, one copy per inbound row of the SID: a number shared by two
 * countries has a row in each) and only then deletes it from Twilio. A failure throws so pg-boss retries; a retry skips what is recorded
 * and still does the delete. The S3 write always comes before the delete, so nothing is lost if either fails.
 */
export async function copyInboundMedia(deps: InboundMediaDeps, job: InboundMediaJob): Promise<void> {
  const cfg = await deps.config.current();
  if (!cfg.accountSid || !cfg.apiKeySid || !cfg.apiKeySecret) throw new Error('Twilio is not configured: reply media waits for the API key');
  const creds = { accountSid: cfg.accountSid, apiKeySid: cfg.apiKeySid, apiKeySecret: cfg.apiKeySecret };
  for (const [n, m] of job.media.slice(0, MAX_MEDIA).entries()) {
    const targets = (await sql<{ inbound_id: string; done: boolean }>`
      select inbound_id::text, done from app.inbound_media_targets(${job.sid}, ${n}::int)`.execute(deps.db)).rows;
    const pending = targets.filter((t) => !t.done).map((t) => t.inbound_id);
    const type = m.contentType.split(';')[0]!.trim().toLowerCase();
    if (pending.length > 0) {
      let refused: 'type' | 'size' | null = ALLOWED_MEDIA_TYPES.includes(type) ? null : 'type';
      let body: Buffer | null = null;
      if (!refused) {
        // the port stops reading past the limit, so a huge file is never held in memory
        const got = await deps.twilio.fetchMedia(creds, m.url, MAX_MEDIA_BYTES);
        if ('tooLarge' in got) refused = 'size';
        else body = got.body;
      }
      for (const id of pending) {
        const key = refused ? null : `inbound/${id}/${n}`;
        if (key && body) await deps.store.put(key, body, type);
        await sql`select app.record_inbound_media(${id}::bigint, ${n}::int, ${key}, ${type}, ${body ? body.length : null}::bigint, ${refused})`.execute(deps.db);
      }
      deps.log({ msg: 'messaging.inbound_media', sid: job.sid, n, kept: !refused, ...(refused ? { refused } : {}) });
    }
    await deps.twilio.deleteMedia(creds, m.url);
  }
}
