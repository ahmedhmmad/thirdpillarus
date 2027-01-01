import { sql, type Kysely } from 'kysely';
import { recipientNumber } from '../recipient-allowlist';
import { CountryReachSettingsSchema, PURPOSE_CONSENT, purposeDefaultEnabled, smsSegments, type MessagePurpose } from '@bms/shared';
import { TwilioHttpError, hasConsent, quietUntil, reserve, settle, type ActiveConfig, type TwilioPort } from '@bms/messaging';
import type { LinkResolver } from '../messaging/link';
import { buildVariables, chooseSender, chooseTemplate, ORG_SHORT_NAME, reminderDate, TEST_VARIABLES } from '../messaging/render';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyDb = Kysely<any>;

export interface SendHouseholdDeps {
  db: AnyDb;
  config: { current(): Promise<ActiveConfig> };
  /** The port messages go through: the fake unless TWILIO_MODE=live (chosen in main.ts). */
  twilio: TwilioPort;
  /** The public URL of the app; Twilio's status callback is `<baseUrl>/hooks/twilio/status?o=<outbox id>`. */
  baseUrl: string;
  log: (line: Record<string, unknown>) => void;
  now?: () => Date;
  /** Resolves a row's `linkRef` into the link sent to Twilio (unseals the token). Without it a row that carries a link waits. */
  links?: LinkResolver;
  /** Staging: only these numbers may be messaged (MESSAGING_ALLOWED_RECIPIENTS). Null or absent: no allowlist. */
  allowedRecipients?: ReadonlySet<string> | null;
}

export type SendHouseholdOutcome = 'accepted' | 'skipped' | 'held' | 'suppressed' | 'failed' | 'awaiting_investigation';

/** A refusal Twilio itself gave before creating the message (429, 503): safe to try again, so the job fails and pg-boss retries it. */
export class TransientSendError extends Error {
  constructor(readonly status: number) {
    super(`Twilio answered ${status}; the message was not created`);
    this.name = 'TransientSendError';
  }
}

/** A row stuck in `processing` this long with no SID is never sent again: staff check it (Task 8 resolves it). */
export const STUCK_MINUTES = 10;
/** The first run plus three retries (the queue's retryLimit 3). */
export const MAX_ATTEMPTS = 4;
const RETRY_BASE_SECONDS = 60;
/** A row held by a pause looks again after this, so held rows leave the front of the dispatch queue. */
const PAUSE_RECHECK_MS = 5 * 60_000;
/** A staff free text may go this long after the family's last message (WhatsApp's customer service window). */
const REPLY_WINDOW_MS = 24 * 3_600_000;
/** What opens a reminder's message problem: STOP or no consent, no number, a template that cannot go, a permanent failure. */
const REMINDER_PROBLEMS = new Set(['no_consent', 'no_contact', 'template_not_approved', 'failed']);

interface ReminderState { needed: boolean; expired: boolean; before_day: boolean; distribution_date: string; place: string | null }

/** Staff's deliberate resends and the channel fallback are not duplicates of an earlier send. */
const DUPLICATE_EXEMPT = /^(manual|channel|fallback):/;

interface Row {
  id: string;
  idempotency_key: string;
  channel: 'whatsapp' | 'sms';
  recipient_kind: 'household' | 'staff';
  template: string;
  /** A staff free-text reply's text (template `free_text`); null on every other row. */
  body: string | null;
  /** Null on a free-text reply only: it is no message type (no type switch, consent purpose or template). */
  purpose: MessagePurpose | null;
  country_id: string;
  language: 'ar' | 'en';
  phone_number_id: string;
  household_id: string | null;
  person_id: string | null;
  invitation_id: string | null;
  vars: Record<string, unknown>;
  attempts: number;
  claimed_at: Date;
}

/**
 * Job `send-household-message`. Never sends the same row twice:
 *  1. `queued -> processing` is an atomic claim, committed BEFORE anything else; a failed claim stops (another worker has it, or it is not due);
 *  2. the row is rechecked right before sending: pause, type, template and sender, quiet hours, hourly cap, consent, then a budget reservation;
 *     a row that fails a recheck goes back to `queued` with `not_before` and `hold_reason`, or to `suppressed` when it can never go;
 *  3. Twilio is called once; the SID is stored at once (`accepted`);
 *  4. a row whose outcome is unknown (a timeout, a crash after the call, no SID) is never resent: `awaiting_investigation`.
 * Logs carry the status and reason only: never a number, a name or a variable.
 */
export async function sendHouseholdMessage(deps: SendHouseholdDeps, outboxId: string): Promise<SendHouseholdOutcome> {
  const { db } = deps;
  const now = deps.now ?? (() => new Date());

  // The claim runs under a transaction lock on the contact point and channel, so two rows for one number are claimed one after the other and
  // `claimed_at` (clock time, not the transaction's start) follows the order they committed in. The duplicate guard below relies on that order.
  const claim = await db.transaction().execute(async (tx) => {
    await sql`select pg_advisory_xact_lock(hashtextextended(coalesce(phone_number_id::text, id::text) || ':' || channel, 0)) from outbox_messages where id = ${outboxId}::uuid`.execute(tx);
    return sql<Row>`
      update outbox_messages set status = 'processing', claimed_at = clock_timestamp(), attempts = attempts + 1, hold_reason = null, updated_at = now()
      where id = ${outboxId}::uuid and status = 'queued' and channel in ('whatsapp', 'sms') and (not_before is null or not_before <= now())
      returning id, idempotency_key, channel, recipient_kind, template, body, purpose, country_id, language, phone_number_id, household_id, person_id, invitation_id, vars, attempts, claimed_at`.execute(tx);
  });
  const row = claim.rows[0];
  if (!row) return 'skipped';
  const test = row.recipient_kind === 'staff';
  // A staff free-text reply (Task 7): a manual message, so no type switch, quiet hours or same-template guard; STOP, the pauses, the budget and the allowlist still apply.
  const freeText = row.template === 'free_text' && row.body !== null;
  const log = (status: string, extra: Record<string, unknown> = {}): void => deps.log({ metric: 'messaging_send', status, channel: row.channel, purpose: row.purpose ?? row.template, ...extra });

  /** Back to the queue: the attempt does not count (it did not reach Twilio), and `claimed_at` clears so it is not counted against the hourly cap. */
  const hold = async (reason: string, notBefore?: Date | null): Promise<SendHouseholdOutcome> => {
    await sql`update outbox_messages set status = 'queued', claimed_at = null, attempts = greatest(attempts - 1, 0), hold_reason = ${reason},
      not_before = coalesce(${notBefore ?? null}::timestamptz, not_before), updated_at = now() where id = ${row.id}::uuid and status = 'processing'`.execute(db);
    log('held', { reason });
    return 'held';
  };
  // A distribution reminder: is it still needed, is its day over, and what it renders (call 4, 5). Null for every other purpose.
  const reminder = row.purpose === 'distribution_reminder'
    ? (await sql<ReminderState>`select needed, expired, before_day, to_char(distribution_date, 'YYYY-MM-DD') as distribution_date, place from app.reminder_state(${row.id}::uuid, ${now()}::timestamptz)`.execute(db)).rows[0] ?? null
    : null;
  /** The household's message problem (call 6): a reminder opens it for any problem, but only before the distribution day; other purposes for a template problem (4b). */
  const problem = async (reason: string): Promise<void> => {
    if (!row.household_id) return;
    const opens = row.purpose === 'distribution_reminder' ? reminder?.before_day === true && REMINDER_PROBLEMS.has(reason) : reason === 'template_not_approved';
    if (opens) await sql`select app.open_message_review_item(${row.id}::uuid)`.execute(db);
  };
  const suppress = async (reason: string): Promise<SendHouseholdOutcome> => {
    await sql`update outbox_messages set status = 'suppressed', suppress_reason = ${reason}, claimed_at = null, updated_at = now() where id = ${row.id}::uuid and status = 'processing'`.execute(db);
    await problem(reason);
    log('suppressed', { reason });
    return 'suppressed';
  };
  const fail = async (detail: string): Promise<SendHouseholdOutcome> => {
    await sql`update outbox_messages set status = 'failed', last_error = ${detail}, updated_at = now() where id = ${row.id}::uuid and status = 'processing'`.execute(db);
    await problem('failed');
    log('failed', { reason: detail });
    return 'failed';
  };

  const cfg = await deps.config.current();
  const country = (await sql<{ time_zone: string; settings: unknown; locked: boolean }>`select time_zone, settings, locked_at is not null as locked from countries where id = ${row.country_id}::uuid`.execute(db)).rows[0]!;
  const parsed = CountryReachSettingsSchema.safeParse(country.settings);
  const reach = parsed.success ? parsed.data : CountryReachSettingsSchema.parse({});

  // 1. kill switches (global, country), a locked country, and a Twilio set to send with
  if (cfg.globalPaused || reach.messagingPaused || country.locked || !cfg.accountSid || !cfg.apiKeySid || !cfg.apiKeySecret) return hold('paused', new Date(now().getTime() + PAUSE_RECHECK_MS));

  // 2. the type (the test message is the admin's own choice) and the template and sender for this country
  if (!test && row.purpose) {
    const type = (await sql<{ enabled: boolean }>`select enabled from messaging_type_settings where country_id = ${row.country_id}::uuid and purpose = ${row.purpose}`.execute(db)).rows[0];
    // no row: the code default (the 4c types start off, call 1); a type switched off after queuing is caught here (call 5)
    if (!(type ? type.enabled : purposeDefaultEnabled(row.purpose))) return suppress('type_disabled');
  }
  // 2a. a reminder for a distribution that moved, ended or no longer lists the family is not sent; nor one whose day is over (21:00 local)
  if (row.purpose === 'distribution_reminder') {
    if (!reminder?.needed) return suppress('reminder_not_needed');
    if (reminder.expired) return suppress('reminder_expired');
    // one reminder per recipient and date, whatever version queued it (a changed late date must not tell the family twice)
    const told = (await sql<{ n: number }>`select count(*)::int as n from outbox_messages o join outbox_messages me on me.id = ${row.id}::uuid
      where o.id <> me.id and o.channel <> 'email' and o.purpose = 'distribution_reminder' and o.status in ('accepted', 'sent', 'delivered', 'read')
        and o.vars ->> 'distributionId' = me.vars ->> 'distributionId' and o.vars ->> 'recipientId' = me.vars ->> 'recipientId'
        and o.vars ->> 'reminderDate' = me.vars ->> 'reminderDate'
        -- only when it said the same thing: a moved date or place sends a corrected reminder
        and o.vars ->> 'distributionDate' is not distinct from me.vars ->> 'distributionDate' and o.vars ->> 'locationId' is not distinct from me.vars ->> 'locationId'`.execute(db)).rows[0]!.n;
    if (told > 0) return suppress('duplicate_recent');
  }
  // a free text needs only the country's sender for the channel; a template also its mapping
  const choice: { ok: true; from: string; contentSid?: string } | { ok: false; reason: 'no_mapping' | 'template_not_approved' } = freeText || !row.purpose
    ? await chooseSender(db, { countryId: row.country_id, channel: row.channel })
    : await chooseTemplate(db, { countryId: row.country_id, purpose: row.purpose, language: row.language, channel: row.channel });
  if (!choice.ok) return suppress(choice.reason);

  // 2b. duplicate guard (R8). Sent: the same contact point already got this template on this channel in the last 24 h, so this row is suppressed.
  // In flight: an earlier-claimed row for it is still processing (claims are serialized per number above, so of two concurrent rows exactly one
  // goes on). Nothing has been sent yet, so this row WAITS and is looked at again: if the earlier row was sent it is suppressed then; if that one
  // failed or was suppressed (say the head never consented and the spouse did) this one goes out.
  if (!test && choice.contentSid !== undefined && !DUPLICATE_EXEMPT.test(row.idempotency_key)) {
    const dup = (await sql<{ sent: boolean }>`
      select (o.status <> 'processing') as sent from outbox_messages o
      join outbox_messages me on me.id = ${row.id}::uuid
      join messaging_mappings m on m.country_id = o.country_id and m.purpose = o.purpose and m.language = o.language
      where o.id <> me.id and o.phone_number_id = ${row.phone_number_id}::uuid and o.channel = ${row.channel}
        and ((o.status in ('accepted', 'sent', 'delivered', 'read') and o.sent_at > now() - interval '24 hours')
             or (o.status = 'processing' and (o.claimed_at, o.id) < (me.claimed_at, me.id)))
        and m.content_sid = ${choice.contentSid}
        -- two reminders of one distribution on different dates are both sent; two on the same date (two children, one number) are one
        and (me.purpose <> 'distribution_reminder' or (o.vars ->> 'distributionId', o.vars ->> 'scheduleVersion', o.vars ->> 'reminderDate')
             is not distinct from (me.vars ->> 'distributionId', me.vars ->> 'scheduleVersion', me.vars ->> 'reminderDate'))
        order by (o.status = 'processing') limit 1`.execute(db)).rows[0];
    if (dup?.sent) return suppress('duplicate_recent');
    if (dup) return hold('duplicate_in_flight', new Date(now().getTime() + PAUSE_RECHECK_MS));
  }

  // 2c. an SMS fallback that waited (a pause, a locked country) while its WhatsApp message arrived after all is not needed any more
  const arrived = (await sql`select 1 from outbox_messages me join outbox_messages o on o.id = me.fallback_of
    where me.id = ${row.id}::uuid and o.status in ('delivered', 'read')`.execute(db)).rows;
  if (arrived.length > 0) return suppress('duplicate_recent');

  // 3. quiet hours (a test message and a staff reply go now: staff were warned when they sent it)
  if (!test && !freeText) {
    const until = quietUntil(now(), country.time_zone, reach.quietStart, reach.quietEnd);
    if (until) return hold('quiet_hours', until);
  }

  // 4. the hourly cap: the rows claimed this hour, counted in claim order, so concurrent workers cannot overshoot it
  const cap = (await sql<{ n: number; next_hour: Date }>`
    select count(*)::int as n, date_trunc('hour', now()) + interval '1 hour' as next_hour
    from outbox_messages o, outbox_messages me
    where me.id = ${row.id}::uuid and o.country_id = me.country_id and o.channel in ('whatsapp', 'sms')
      and o.claimed_at >= date_trunc('hour', now()) and (o.claimed_at, o.id) <= (me.claimed_at, me.id)`.execute(db)).rows[0]!;
  if (cap.n > reach.hourlyCap) return hold('hourly_cap', cap.next_hour);

  // 5. what is sent and to whom
  const d = (await sql<{ address: string | null; first_name: string | null; ref_code: string | null }>`select * from app.outbox_delivery(${row.id}::uuid)`.execute(db)).rows[0];
  if (!d?.address) return suppress('no_contact');
  if (deps.allowedRecipients && !deps.allowedRecipients.has(recipientNumber(d.address))) return suppress('recipient_not_allowed');
  // 5a. a free text may go only inside 24 hours of the family's last message from this number (WhatsApp's service window), re-checked now:
  // a reply queued just inside it but first attempted after it fails, and the thread shows why
  if (freeText) {
    const last = (await sql<{ at: Date | null }>`select app.reply_window_last(${row.id}::uuid) as at`.execute(db)).rows[0]?.at ?? null;
    if (!last || now().getTime() - last.getTime() > REPLY_WINDOW_MS) return fail('reply_window_closed');
  }
  // a link is resolved here, held in memory for the call, and never written back (not to the row, a log or an error)
  let link = '';
  if (!test && !freeText && typeof row.vars.linkRef === 'string') {
    const l = deps.links ? await deps.links.resolve(db, row.id) : ({ ok: false, reason: 'unavailable' } as const);
    if (!l.ok) return l.reason === 'revoked' ? suppress(row.invitation_id ? 'invitation_closed' : 'link_revoked') : hold('link_unavailable', new Date(now().getTime() + PAUSE_RECHECK_MS));
    link = l.link;
  }
  const built = freeText ? { ok: true as const, variables: {} }
    : test ? { ok: true as const, variables: { ...TEST_VARIABLES, orgShortName: ORG_SHORT_NAME[row.language] } }
    : buildVariables(row.vars, { firstName: d.first_name, refCode: d.ref_code }, row.language, link,
      reminder ? { date: reminderDate(reminder.distribution_date, row.language), place: reminder.place ?? '' } : undefined);
  if (!built.ok) return fail(`variable_not_allowed:${built.variable}`);

  // 6. consent, right before the call (it may have been withdrawn while the message was queued); checked before the budget is reserved, so a refusal never touches it
  if (!test && !(await consentHolds(db, row))) {
    return suppress(row.invitation_id ? await invitationReason(db, row.invitation_id) : 'no_consent');
  }

  // 7. the budget: the estimated price is reserved on the country's and the global month, or the message is suppressed
  const price = (await sql<{ est_micros: string }>`select est_micros::text from messaging_prices where country_id = ${row.country_id}::uuid and channel = ${row.channel}`.execute(db)).rows[0];
  // a free text on SMS is priced per segment (plan call 10: 700 Arabic characters are 11); a template keeps the one estimate
  const est = (price ? Number(price.est_micros) : 0) * (freeText && row.channel === 'sms' ? smsSegments(row.body!) : 1);
  const reserved = await db.transaction().execute(async (tx) => {
    await sql`update outbox_messages set est_cost_micros = ${est}, updated_at = now() where id = ${row.id}::uuid`.execute(tx);
    const ok = await reserve(tx, row.country_id, est, { at: row.claimed_at, log: deps.log });
    if (!ok) await sql`update outbox_messages set est_cost_micros = null where id = ${row.id}::uuid`.execute(tx);
    return ok;
  });
  if (!reserved) return suppress('budget_exhausted');

  // 8. the call
  const creds = { accountSid: cfg.accountSid, apiKeySid: cfg.apiKeySid, apiKeySecret: cfg.apiKeySecret };
  try {
    const base = { from: choice.from, to: d.address, statusCallback: `${deps.baseUrl.replace(/\/$/, '')}/hooks/twilio/status?o=${row.id}`, channel: row.channel };
    const sent = await deps.twilio.send(creds, freeText || choice.contentSid === undefined
      ? { ...base, body: row.body ?? '' }
      : { ...base, contentSid: choice.contentSid, variables: built.variables });
    // Stored at once. If this write is lost (a crash here), the row stays `processing` with no SID and the stuck sweep takes it.
    await sql`update outbox_messages set status = 'accepted', provider_id = ${sent.sid}, sent_at = now(), updated_at = now() where id = ${row.id}::uuid and status = 'processing'`.execute(db);
    log('accepted');
    return 'accepted';
  } catch (e) {
    if (e instanceof TwilioHttpError && (e.status === 429 || e.status === 503)) {
      // Twilio said it did not create the message: give the reservation back and let the retry try again.
      await settle(db, row.id, null, { at: row.claimed_at });
      if (row.attempts >= MAX_ATTEMPTS) return fail(`twilio_${e.status}_retries_exhausted`);
      const delay = RETRY_BASE_SECONDS * 2 ** (row.attempts - 1);
      // the next attempt reserves afresh: the settled reservation is cleared with the row
      await sql`update outbox_messages set status = 'queued', claimed_at = null, hold_reason = 'retry', not_before = now() + make_interval(secs => ${delay}),
        est_cost_micros = null, cost_micros = null, reconciled_at = null, updated_at = now() where id = ${row.id}::uuid and status = 'processing'`.execute(db);
      log('retry', { reason: `twilio_${e.status}` });
      throw new TransientSendError(e.status);
    }
    if (e instanceof TwilioHttpError && e.status >= 400 && e.status < 500) {
      // Twilio refused it (bad number, sender not allowed, ...): nothing was sent and a retry would be refused the same way.
      await settle(db, row.id, null, { at: row.claimed_at });
      return fail(e.code ? `twilio_${e.status}_${e.code}` : `twilio_${e.status}`);
    }
    // A timeout, a dropped connection or a 5xx other than 503: Twilio may have created the message. Never resend; the reservation stays until staff resolve it.
    await sql`update outbox_messages set status = 'awaiting_investigation', last_error = 'unknown_outcome', updated_at = now() where id = ${row.id}::uuid and status = 'processing'`.execute(db);
    log('awaiting_investigation', { reason: 'unknown_outcome' });
    return 'awaiting_investigation';
  }
}

/** A household row needs every consent purpose of its message type for the person, number and channel; an invitation row needs its stored invitation consent. */
export async function consentHolds(db: AnyDb, row: Pick<Row, 'invitation_id' | 'channel' | 'person_id' | 'phone_number_id' | 'purpose'>): Promise<boolean> {
  if (row.invitation_id) {
    const r = (await sql<{ ok: boolean; open: boolean }>`
      select ('invitation' = any(c.purposes) and ${row.channel} = any(c.channels)) as ok,
             (i.status not in ('cancelled', 'expired') and i.expires_at > now()) as open
      from invitations i join invitation_consents c on c.invitation_id = i.id where i.id = ${row.invitation_id}::uuid`.execute(db)).rows[0];
    if (!(r?.ok === true && r.open)) return false;
    // a STOP on the number beats the stored invitation consent (design 12.6, 12.7)
    const stopped = (await sql<{ s: boolean }>`select app.messaging_number_stopped(${row.phone_number_id}::uuid, ${row.channel}) as s`.execute(db)).rows[0];
    return stopped?.s !== true;
  }
  // a staff reply has no message type, so no consent purpose: only a STOP on the number stops it (the family wrote to us first)
  if (!row.purpose) {
    const stopped = (await sql<{ s: boolean }>`select app.messaging_number_stopped(${row.phone_number_id}::uuid, ${row.channel}) as s`.execute(db)).rows[0];
    return stopped?.s !== true;
  }
  return hasConsent(db, { personId: row.person_id!, contactKey: `p:${row.phone_number_id}`, channel: row.channel, purposes: PURPOSE_CONSENT[row.purpose] });
}

async function invitationReason(db: AnyDb, invitationId: string): Promise<'invitation_closed' | 'no_consent'> {
  const r = (await sql<{ open: boolean }>`select (status not in ('cancelled', 'expired') and expires_at > now()) as open from invitations where id = ${invitationId}::uuid`.execute(db)).rows[0];
  return r?.open === false ? 'invitation_closed' : 'no_consent';
}

/**
 * Rows `processing` for more than 10 minutes with no SID: the call may have gone out (a crash between Twilio and the SID write). They
 * become `awaiting_investigation` and are never sent again by this job. Returns how many.
 */
export async function sweepStuckProcessing(db: AnyDb, log: (line: Record<string, unknown>) => void): Promise<number> {
  const r = await sql<{ id: string }>`
    update outbox_messages set status = 'awaiting_investigation', last_error = 'no_sid_after_10_minutes', updated_at = now()
    where status = 'processing' and provider_id is null and channel in ('whatsapp', 'sms') and claimed_at < now() - make_interval(mins => ${STUCK_MINUTES})
    returning id`.execute(db);
  if (r.rows.length) log({ metric: 'messaging_send', status: 'awaiting_investigation', reason: 'stuck_processing', count: r.rows.length });
  return r.rows.length;
}

/**
 * Hands the queued rows that are due to the send queue: past `not_before`, and neither paused (globally or
 * for the country), in a locked country, nor without a Twilio set (a row held for a retry is due again at its own `not_before`). This is how a held row (quiet hours, cap, pause) goes out when its time comes; a row
 * queued with nothing holding it was already given its job by the API. A second job for the same row does nothing (the claim).
 */
export async function dispatchDue(db: AnyDb, enqueue: (outboxId: string) => Promise<void>, limit = 200, enqueueEmail?: (outboxId: string) => Promise<void>): Promise<number> {
  // family email held by a pause or quiet hours: due again at its own time, with the same switches (it needs no Twilio)
  let sentEmail = 0;
  if (enqueueEmail) {
    const mail = await sql<{ id: string }>`
      select o.id from outbox_messages o
      join countries c on c.id = o.country_id
      cross join messaging_config g
      where o.status = 'queued' and o.channel = 'email' and o.recipient_kind = 'household' and (o.not_before is null or o.not_before <= now())
        and not g.global_paused and coalesce((c.settings->>'messagingPaused')::boolean, false) = false and c.locked_at is null
      order by coalesce(o.not_before, o.created_at), o.id limit ${limit}`.execute(db);
    for (const r of mail.rows) await enqueueEmail(r.id);
    sentEmail = mail.rows.length;
  }
  const due = await sql<{ id: string }>`
    select o.id from outbox_messages o
    join countries c on c.id = o.country_id
    cross join messaging_config g
    where o.status = 'queued' and o.channel in ('whatsapp', 'sms') and (o.not_before is null or o.not_before <= now())
      and not g.global_paused and g.account_sid is not null and g.api_key_sid is not null and g.api_key_secret_version is not null
      and coalesce((c.settings->>'messagingPaused')::boolean, false) = false and c.locked_at is null
    order by coalesce(o.not_before, o.created_at), o.id limit ${limit}`.execute(db);
  for (const r of due.rows) await enqueue(r.id);
  return due.rows.length + sentEmail;
}
