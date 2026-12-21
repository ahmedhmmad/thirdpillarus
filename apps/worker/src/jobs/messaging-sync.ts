import type { Kysely } from 'kysely';
import { syncTwilio, type ActiveConfig, type SyncResult, type TwilioPort } from '@bms/messaging';

export interface MessagingSyncDeps {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: Kysely<any>;
  config: { current(): Promise<ActiveConfig> };
  twilio: TwilioPort;
  log: (line: Record<string, unknown>) => void;
}

/**
 * The daily sync: Twilio's senders and templates into `twilio_senders` and `twilio_templates` (the same code the API runs on
 * "Sync now"). It never changes the mappings. Before any credentials are saved there is nothing to do. A failed read is recorded
 * in `messaging_config.last_error` by the sync itself and thrown here, so pg-boss retries it and the failed-jobs watch alerts when
 * the retries run out. One log line, counts only.
 */
export async function runMessagingSync(deps: MessagingSyncDeps): Promise<SyncResult | null> {
  const c = await deps.config.current();
  if (!c.accountSid || !c.apiKeySid || !c.apiKeySecret) {
    deps.log({ event: 'messaging.sync_skipped', reason: 'no_credentials' });
    return null;
  }
  const r = await syncTwilio(deps.db, deps.twilio, { accountSid: c.accountSid, apiKeySid: c.apiKeySid, apiKeySecret: c.apiKeySecret });
  deps.log({ event: 'messaging.sync', ok: r.ok, senders: r.senders, templates: r.templates, sendersMissing: r.sendersMissing, templatesMissing: r.templatesMissing });
  if (!r.ok) throw new Error(r.error ?? 'messaging sync failed');
  return r;
}
