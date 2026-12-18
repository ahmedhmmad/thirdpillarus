import { sql, type Kysely } from 'kysely';
import { CountryReachSettingsSchema, type MessagePurpose } from '@bms/shared';
import type { ActiveConfig, TwilioCreds, TwilioPort } from '@bms/messaging';
import { consentHolds } from './send-household-message';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyDb = Kysely<any>;

export interface FallbackDeps {
  db: AnyDb;
  config: { current(): Promise<ActiveConfig> };
  twilio: TwilioPort;
  /** Hands a new row to the send queue. Best effort: the dispatcher also picks up every queued row within a minute. */
  enqueue: (outboxId: string) => Promise<void>;
  log: (line: Record<string, unknown>) => void;
}

export interface FallbackResult { created: number; checked: number; skipped: number }

interface Candidate {
  id: string;
  status: 'failed' | 'undelivered' | 'accepted' | 'sent';
  provider_id: string | null;
  sent_at: Date | null;
  purpose: MessagePurpose;
  person_id: string | null;
  phone_number_id: string;
  invitation_id: string | null;
  settings: unknown;
}

const BATCH = 200;
/** A message older than this is no longer chased with a fallback: the family would be surprised by it. */
const MAX_AGE_DAYS = 7;

/**
 * Job `messaging.fallback`, every 15 minutes (design 5.3). A WhatsApp message that failed or was not delivered, or is still not
 * delivered after the country's `fallbackHours`, gets ONE SMS to the same number when SMS consent exists. Before a message is called
 * late its current status is fetched from Twilio (a lost callback is not a failure). A row whose outcome is unknown
 * (`awaiting_investigation`) is never a candidate: it may have been delivered. Staff who already sent it again or on another channel
 * are not second-guessed. The key `fallback:<id>:sms` makes a second fallback for the same message impossible.
 */
export async function fallbackCheck(deps: FallbackDeps): Promise<FallbackResult> {
  const result: FallbackResult = { created: 0, checked: 0, skipped: 0 };
  const rows = (await sql<Candidate>`
    select o.id, o.status, o.provider_id, o.sent_at, o.purpose, o.person_id, o.phone_number_id, o.invitation_id, c.settings
    from outbox_messages o join countries c on c.id = o.country_id
    where o.recipient_kind = 'household' and o.channel = 'whatsapp' and o.fallback_of is null and o.phone_number_id is not null
      and o.status in ('failed', 'undelivered', 'accepted', 'sent') and o.created_at > now() - make_interval(days => ${MAX_AGE_DAYS})
      and (o.last_error is null or o.last_error <> all (array['never_sent', 'unknown_outcome', 'no_sid_after_10_minutes', 'ambiguous_candidates']))
      and not exists (select 1 from outbox_messages f where f.fallback_of = o.id)
      and not exists (select 1 from outbox_messages m where m.idempotency_key like 'manual:' || o.id || ':%' or m.idempotency_key like 'channel:' || o.id || ':%')
    order by o.created_at limit ${BATCH}`.execute(deps.db)).rows;

  let creds: TwilioCreds | null = null;
  for (const o of rows) {
    try {
      const reach = CountryReachSettingsSchema.safeParse(o.settings);
      const hours = reach.success ? reach.data.fallbackHours : CountryReachSettingsSchema.parse({}).fallbackHours;
      let status: Candidate['status'] = o.status;
      if (status === 'accepted' || status === 'sent') {
        if (!o.sent_at || Date.now() - o.sent_at.getTime() < hours * 3_600_000) continue; // still inside the window
        result.checked += 1;
        // the window is over: what does Twilio say now?
        if (!creds) {
          const c = await deps.config.current();
          if (!c.accountSid || !c.apiKeySid || !c.apiKeySecret) { result.skipped += 1; continue; }
          creds = { accountSid: c.accountSid, apiKeySid: c.apiKeySid, apiKeySecret: c.apiKeySecret };
        }
        if (!o.provider_id) { result.skipped += 1; continue; }
        const m = await deps.twilio.fetchMessage(creds, o.provider_id);
        await sql`select app.apply_message_status(${o.id}::uuid, ${o.provider_id}, ${m.status.toLowerCase()}, ${m.errorCode === null ? null : String(m.errorCode)})`.execute(deps.db);
        status = (await sql<{ status: Candidate['status'] | 'delivered' | 'read' }>`select status from outbox_messages where id = ${o.id}::uuid`.execute(deps.db)).rows[0]!.status as Candidate['status'];
        if ((status as string) === 'delivered' || (status as string) === 'read') continue;
      }
      // consent for SMS, for this person (or invitation) and number, now
      if (!(await consentHolds(deps.db, { invitation_id: o.invitation_id, channel: 'sms', person_id: o.person_id, phone_number_id: o.phone_number_id, purpose: o.purpose }))) {
        result.skipped += 1;
        continue;
      }
      const ins = await sql<{ id: string }>`
        insert into outbox_messages (idempotency_key, channel, recipient_kind, template, vars, status, purpose, country_id, language, contact_kind,
                                     phone_number_id, household_id, person_id, invitation_id, fallback_of)
        select 'fallback:' || o.id || ':sms', 'sms', 'household', o.template, o.vars, 'queued', o.purpose, o.country_id, o.language, 'phone',
               o.phone_number_id, o.household_id, o.person_id, o.invitation_id, o.id
        from outbox_messages o where o.id = ${o.id}::uuid
        on conflict (idempotency_key) do nothing
        returning id`.execute(deps.db);
      const created = ins.rows[0];
      if (!created) continue;
      result.created += 1;
      await deps.enqueue(created.id).catch(() => undefined); // the dispatcher finds a queued row that was not handed over
    } catch (e) {
      result.skipped += 1;
      deps.log({ metric: 'messaging_fallback_error', kind: e instanceof Error ? e.name : 'unknown' });
    }
  }
  deps.log({ metric: 'messaging_fallback', ...result });
  return result;
}
