import { sql, type Kysely } from 'kysely';
import { settle, type ActiveConfig, type TwilioCreds, type TwilioPort } from '@bms/messaging';
import { chooseSender, chooseTemplate } from '../messaging/render';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyDb = Kysely<any>;

export interface ReconcileDeps {
  db: AnyDb;
  config: { current(): Promise<ActiveConfig> };
  twilio: TwilioPort;
  log: (line: Record<string, unknown>) => void;
  now?: () => Date;
}

export interface ReconcileResult { polled: number; attached: number; neverSent: number; ambiguous: number; settled: number }

/** A message with a SID that is neither delivered nor failed this long after it was sent is fetched from Twilio (a callback may have been lost). */
export const NON_FINAL_MINUTES = 30;
/** A row with no SID is looked for in Twilio within this window each side of its claim time. */
export const CLAIM_WINDOW_MINUTES = 5;
/** No message in Twilio this long after the claim: it was never created. */
export const NEVER_SENT_MINUTES = 30;
/** Twilio fills in a price some time after delivery; a final message still without one after this long is settled without it. */
export const PRICE_WAIT_HOURS = 24;
/** The marker on a row more than one Twilio message could belong to: it stays for staff and is not looked at again. */
export const AMBIGUOUS = 'ambiguous_candidates';
const BATCH = 100;
/** Pages of awaiting rows read per run, so skipped rows are paged past without the scan running away. */
const MAX_PAGES = 10;

/**
 * Job `messaging.reconcile`, every 10 minutes (design 5.3, 12.8). Three jobs on family WhatsApp and SMS rows:
 *  1. rows with a SID not final after 30 minutes: ask Twilio for the status (the same monotonic rule as a callback);
 *  2. rows `awaiting_investigation` with no SID: look in Twilio by To, From and the claim window, matched on the Content SID.
 *     Exactly one message that no other row could claim: the row takes its SID. None after 30 minutes: `failed`, `never_sent`
 *     (staff may send it again). More than one, or another row competing for it: it STAYS awaiting_investigation and one
 *     Needs review item is opened. Nothing here ever sends, and nothing falls back while the outcome is unknown;
 *  3. rows in a final state with a reservation: the final price moves it from reserved to spent, once.
 * One failing row never stops the others. Logs carry counts only.
 */
export async function reconcileMessages(deps: ReconcileDeps): Promise<ReconcileResult> {
  const now = deps.now ?? (() => new Date());
  const result: ReconcileResult = { polled: 0, attached: 0, neverSent: 0, ambiguous: 0, settled: 0 };
  const c = await deps.config.current();
  if (!c.accountSid || !c.apiKeySid || !c.apiKeySecret) {
    deps.log({ metric: 'messaging_reconcile', skipped: 'no_credentials' });
    return result;
  }
  const creds: TwilioCreds = { accountSid: c.accountSid, apiKeySid: c.apiKeySid, apiKeySecret: c.apiKeySecret };
  const guard = async (what: string, fn: () => Promise<void>): Promise<void> => {
    try {
      await fn();
    } catch (e) {
      // the error text could echo a number or a SID: its class only
      deps.log({ metric: 'messaging_reconcile_error', step: what, kind: e instanceof Error ? e.name : 'unknown' });
    }
  };

  // 1. SID known, not final
  const open = (await sql<{ id: string; provider_id: string }>`
    select id, provider_id from outbox_messages
    where recipient_kind = 'household' and channel in ('whatsapp', 'sms') and status in ('accepted', 'sent') and provider_id is not null
      and coalesce(sent_at, updated_at) < ${new Date(now().getTime() - NON_FINAL_MINUTES * 60_000)}::timestamptz
      and coalesce(sent_at, updated_at) > ${new Date(now().getTime() - 7 * 86_400_000)}::timestamptz
    order by coalesce(sent_at, updated_at) limit ${BATCH}`.execute(deps.db)).rows;
  for (const r of open) {
    await guard('poll', async () => {
      const m = await deps.twilio.fetchMessage(creds, r.provider_id);
      await applyStatus(deps.db, r.id, r.provider_id, m.status, m.errorCode);
      result.polled += 1;
    });
  }

  // 2. no SID, outcome unknown
  // Rows that are skipped (sender or template changed since) stay where they are, so the scan pages past them: they never hold back the
  // rows behind them. At most BATCH rows are looked up in Twilio per run, and at most MAX_PAGES pages are read.
  type Lost = { id: string; channel: 'whatsapp' | 'sms'; purpose: string | null; template: string; body: string | null; country_id: string; language: 'ar' | 'en'; phone_number_id: string; at: Date; at_text: string };
  let looked = 0;
  let cursor: { at: string; id: string } | null = null;
  for (let page = 0; page < MAX_PAGES && looked < BATCH; page++) {
    const lost: Lost[] = (await sql<Lost>`
      select id, channel, purpose, template, body, country_id, language, phone_number_id, coalesce(claimed_at, updated_at) as at,
             coalesce(claimed_at, updated_at)::text as at_text from outbox_messages
      where recipient_kind = 'household' and channel in ('whatsapp', 'sms') and status = 'awaiting_investigation' and provider_id is null
        and last_error is distinct from ${AMBIGUOUS}
        and (${cursor === null}::boolean or (coalesce(claimed_at, updated_at), id) > (${cursor?.at ?? null}::timestamptz, ${cursor?.id ?? null}::uuid))
      order by coalesce(claimed_at, updated_at), id limit ${BATCH}`.execute(deps.db)).rows;
    if (lost.length === 0) break;
    const last: Lost = lost[lost.length - 1]!;
    cursor = { at: last.at_text, id: last.id };
    for (const r of lost) {
      if (looked >= BATCH) break;
      await guard('lookup', async () => {
        const d = (await sql<{ address: string | null }>`select address from app.outbox_delivery(${r.id}::uuid)`.execute(deps.db)).rows[0];
        // a staff free-text reply (no purpose) went from the country's sender with no template: matched on its text instead
        const freeText = r.template === 'free_text' && r.body !== null;
        const choice: { ok: true; from: string; contentSid?: string } | { ok: false; reason: string } = freeText || !r.purpose
          ? await chooseSender(deps.db, { countryId: r.country_id, channel: r.channel })
          : await chooseTemplate(deps.db, { countryId: r.country_id, purpose: r.purpose, language: r.language, channel: r.channel });
        if (!d?.address || !choice.ok) {
          deps.log({ metric: 'messaging_reconcile_skipped', reason: choice.ok || !d?.address ? 'no_address' : choice.reason }); // the sender or template changed since: staff decide
          return;
        }
        looked += 1;
        const after = new Date(r.at.getTime() - CLAIM_WINDOW_MINUTES * 60_000);
        const before = new Date(r.at.getTime() + CLAIM_WINDOW_MINUTES * 60_000);
        const listed = await deps.twilio.listMessages(creds, { to: d.address, from: choice.from, after, before, channel: r.channel });
        // our own: same Content SID when Twilio says which, and not already the SID of another row
        const taken = listed.length === 0 ? new Set<string>() : new Set((await sql<{ provider_id: string }>`
          select provider_id from outbox_messages where provider_id = any(${listed.map((m) => m.sid)}::text[])`.execute(deps.db)).rows.map((x) => x.provider_id));
        const matches = listed.filter((m) => !taken.has(m.sid) && (freeText
          ? m.contentSid === undefined && m.body === r.body
          : m.contentSid === undefined || m.contentSid === choice.contentSid));
        // another row of the same number, channel and time that could just as well be the owner of that message
        const rivals = (await sql<{ n: number }>`
          select count(*)::int as n from outbox_messages
          where id <> ${r.id}::uuid and phone_number_id = ${r.phone_number_id}::uuid and channel = ${r.channel} and provider_id is null
            and status in ('processing', 'awaiting_investigation') and coalesce(claimed_at, updated_at) between ${after}::timestamptz and ${before}::timestamptz`.execute(deps.db)).rows[0]!.n;
  
        if (matches.length === 1 && rivals === 0) {
          const m = matches[0]!;
          await applyStatus(deps.db, r.id, m.sid, m.status, null);
          result.attached += 1;
        } else if (matches.length > 1 || (matches.length === 1 && rivals > 0)) {
          await sql`update outbox_messages set last_error = ${AMBIGUOUS}, updated_at = now() where id = ${r.id}::uuid and status = 'awaiting_investigation' and provider_id is null`.execute(deps.db);
          await sql`select app.open_message_review_item(${r.id}::uuid)`.execute(deps.db);
          result.ambiguous += 1;
        } else if (now().getTime() - r.at.getTime() > NEVER_SENT_MINUTES * 60_000) {
          const failed = await sql`update outbox_messages set status = 'failed', last_error = 'never_sent', updated_at = now()
            where id = ${r.id}::uuid and status = 'awaiting_investigation' and provider_id is null returning id`.execute(deps.db);
          if (failed.rows.length) {
            await settle(deps.db, r.id, null, { at: r.at, log: deps.log }); // nothing was charged: the reservation goes back
            result.neverSent += 1;
          }
        }
      });
    }
  }

  // 3. final, still reserved
  const final = (await sql<{ id: string; provider_id: string; status: string; est: string; claimed_at: Date | null; final_for_hours: number }>`
    select id, provider_id, status, est_cost_micros::text as est, claimed_at, extract(epoch from (${now()}::timestamptz - updated_at)) / 3600 as final_for_hours
    from outbox_messages
    where recipient_kind = 'household' and channel in ('whatsapp', 'sms') and status in ('delivered', 'read', 'failed', 'undelivered')
      and provider_id is not null and est_cost_micros is not null and reconciled_at is null
    order by updated_at limit ${BATCH}`.execute(deps.db)).rows;
  for (const r of final) {
    await guard('price', async () => {
      const m = await deps.twilio.fetchMessage(creds, r.provider_id);
      const at = r.claimed_at ?? undefined;
      if (m.price !== null && m.price !== '') {
        if (m.priceUnit !== 'USD') {
          deps.log({ metric: 'messaging_price_unit', unit: m.priceUnit ?? 'none' }); // never converted by guess: stays reserved for staff
          return;
        }
        if (await settle(deps.db, r.id, Math.round(Math.abs(Number(m.price)) * 1_000_000), { at, log: deps.log })) result.settled += 1;
      } else if (r.final_for_hours >= PRICE_WAIT_HOURS) {
        // Twilio never priced it: a failed message cost nothing; a delivered one is charged at the estimate, not for free.
        const actual = r.status === 'failed' || r.status === 'undelivered' ? 0 : Number(r.est);
        if (await settle(deps.db, r.id, actual, { at, log: deps.log })) result.settled += 1;
      }
    });
  }

  deps.log({ metric: 'messaging_reconcile', ...result });
  return result;
}

/** One status, through the same database rule as a callback: monotonic, once per (SID, status), a SID only on a row without one. */
async function applyStatus(db: AnyDb, outboxId: string, sid: string, status: string, errorCode: number | null): Promise<void> {
  await sql`select app.apply_message_status(${outboxId}::uuid, ${sid}, ${status.toLowerCase()}, ${errorCode === null ? null : String(errorCode)})`.execute(db);
}
