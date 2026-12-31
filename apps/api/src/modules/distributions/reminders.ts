import { sql, type Kysely } from 'kysely';
import { REMINDER_REPEATS, REMINDER_TIMINGS, reminderKey, reminderPrefix, type ReminderRepeat } from '@bms/shared';
import type { DB } from '../../platform/db';
import { openReviewItem } from '../families/review-items';
import type { OutboxService } from '../messaging/outbox.service';

export type ReminderTiming = (typeof REMINDER_TIMINGS)[number];

const DAY = 86_400_000;
const addDays = (iso: string, n: number): string => new Date(Date.parse(`${iso}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
/** Late collection repeats every this many days after the distribution day. */
const LATE_EVERY = 3;

/**
 * The local dates (YYYY-MM-DD) a recipient is reminded on, each sent from 09:00 local (call 4). The timing's date, when already
 * past while the distribution is still ahead, becomes today; then the day itself (`day`), then every 3 days through late collection
 * (`late`). Dates before today are dropped and duplicates collapse, so a distribution already past has none.
 */
export function reminderDates(d: { date: string; lateUntil: string | null }, timing: ReminderTiming, repeat: ReminderRepeat, today: string): string[] {
  const out: string[] = [];
  if (d.date >= today) {
    const before = timing === 'immediate' ? today : addDays(d.date, -Number(timing.slice(1)));
    out.push(before < today ? today : before);
  }
  if (repeat !== 'none') out.push(d.date);
  if (repeat === 'late' && d.lateUntil) for (let x = addDays(d.date, LATE_EVERY); x <= d.lateUntil; x = addDays(x, LATE_EVERY)) out.push(x);
  return [...new Set(out.filter((x) => x >= today))].sort();
}

/**
 * Queues the reminders of a scheduled distribution, for every waiting recipient or only `recipientIds`, at the current schedule
 * version. The person messaged is the one the recipient row names, else the household's living head. A type that is off writes
 * nothing. A reminder that cannot go (no number, no consent, template) opens the household's message problem only when its date
 * is before the distribution day (call 6) and no email goes in its place; on the day a call no longer helps.
 */
export async function queueReminders(tx: Kysely<DB>, outbox: OutboxService, distributionId: string, recipientIds?: string[]): Promise<void> {
  const now = outbox.now();
  const d = (await sql<{ status: string; country_id: string; date: string; late_until: string | null; location_id: string; version: number; time_zone: string; today: string; late_evening: boolean }>`
    select d.status, d.country_id, to_char(d.date, 'YYYY-MM-DD') as date, to_char(d.late_until, 'YYYY-MM-DD') as late_until, d.location_id, d.schedule_version as version, c.time_zone,
           to_char((${now}::timestamptz at time zone c.time_zone)::date, 'YYYY-MM-DD') as today,
           (${now}::timestamptz at time zone c.time_zone)::time >= time '21:00' as late_evening
    from distributions d join countries c on c.id = d.country_id where d.id = ${distributionId}::uuid`.execute(tx)).rows[0];
  if (!d || d.status !== 'scheduled') return;
  if (!(await outbox.typeEnabled(tx, d.country_id, 'distribution_reminder'))) return;

  const s = (await sql<{ timing: string; repeat: string }>`select timing, repeat from messaging_type_settings
    where country_id = ${d.country_id}::uuid and purpose = 'distribution_reminder'`.execute(tx)).rows[0];
  const timing = (REMINDER_TIMINGS as readonly string[]).includes(s?.timing ?? '') ? s!.timing as ReminderTiming : REMINDER_TIMINGS[0];
  const repeat = (REMINDER_REPEATS as readonly string[]).includes(s?.repeat ?? '') ? s!.repeat as ReminderRepeat : 'none';
  // a day already past 21:00 is over for reminders: its row would only expire
  const dates = reminderDates({ date: d.date, lateUntil: d.late_until }, timing, repeat, d.today).filter((x) => !(x === d.today && d.late_evening));
  if (dates.length === 0) return;
  const starts = new Map((await sql<{ day: string; at: Date }>`
    select to_char(x, 'YYYY-MM-DD') as day, (x + time '09:00') at time zone ${d.time_zone} as at from unnest(${dates}::date[]) as x`.execute(tx)).rows.map((r) => [r.day, r.at]));

  const recipients = (await sql<{ id: string; household_id: string; person_id: string | null; link: string | null }>`
    select r.id, r.household_id, coalesce(r.person_id, h.id) as person_id,
           (select di.id from digital_ids di where di.holder_person_id = coalesce(r.person_id, h.id) and di.kind = 'digital' and di.revoked_at is null
             order by di.issued_at desc limit 1) as link
    from distribution_recipients r
    left join lateral (select p.id from persons p where p.household_id = r.household_id and p.role_in_household = 'head' and not p.deceased order by p.id::text limit 1) h on r.person_id is null
    where r.distribution_id = ${distributionId}::uuid and r.status = 'waiting'
      and (${recipientIds ?? null}::uuid[] is null or r.id = any (${recipientIds ?? null}::uuid[]))
    order by r.added_at, r.id`.execute(tx)).rows;

  // Today only because the timing's own day has passed (or the timing is "immediate"): whoever was already told this date and place needs no other.
  const catchUp = d.date >= d.today && !(repeat !== 'none' && d.date === d.today) && (timing === 'immediate' || addDays(d.date, -Number(timing.slice(1))) !== d.today);
  const beforeDay = dates.some((x) => x < d.date);
  // the phone message and the email are counted apart: one never stands for the other
  const out = (await sql<{ k: string; email: boolean }>`
    select channel = 'email' as email, concat_ws(':', vars ->> 'recipientId', vars ->> 'reminderDate', vars ->> 'distributionDate', vars ->> 'locationId') as k from outbox_messages
    where left(idempotency_key, length(${reminderPrefix(distributionId)})) = ${reminderPrefix(distributionId)}
      and status in ('processing', 'sending', 'accepted', 'sent', 'delivered', 'read', 'awaiting_investigation')`.execute(tx)).rows;
  const saidBy = (email: boolean) => {
    const sent = new Set(out.filter((x) => x.email === email).map((x) => x.k));
    const told = new Set([...sent].map((k) => k.replace(/:[^:]*/, ''))); // the same without the reminder's own day
    // the same day's reminder saying the same thing (date and place) already went out under an earlier version: never twice
    return (recipient: string, day: string) => sent.has(`${recipient}:${day}:${d.date}:${d.location_id}`) || (catchUp && day === d.today && told.has(`${recipient}:${d.date}:${d.location_id}`));
  };
  const phoned = saidBy(false);
  const emailed = saidBy(true);
  for (const r of recipients) {
    if (!r.person_id) {
      if (beforeDay) await openReviewItem(tx, 'message_problem', { countryId: d.country_id, householdId: r.household_id });
      continue;
    }
    for (const day of dates) {
      const at = starts.get(day)!;
      const m = {
        purpose: 'distribution_reminder' as const, householdId: r.household_id, personId: r.person_id, trigger: distributionId,
        notBefore: at.getTime() > now.getTime() ? at : null, openProblem: false,
        vars: { distributionId, recipientId: r.id, scheduleVersion: String(d.version), reminderDate: day, distributionDate: d.date, locationId: d.location_id },
      };
      const key = reminderKey(distributionId, d.version, r.id, day);
      const byEmail = emailed(r.id, day) || (await outbox.queueHouseholdEmail(tx, { ...m, idempotencyKey: `${key}:email` }))?.status === 'queued';
      if (phoned(r.id, day)) continue;
      const res = await outbox.queueHouseholdMessage(tx, { ...m, ...(r.link ? { linkRef: `digital:${r.link}` } : {}), idempotencyKey: key });
      if (!byEmail && res.status === 'suppressed' && day < d.date && PROBLEMS.has(res.reason ?? '')) {
        await openReviewItem(tx, 'message_problem', { countryId: d.country_id, householdId: r.household_id });
      }
    }
  }
}

const PROBLEMS = new Set(['no_contact', 'no_consent', 'template_not_approved']);

/**
 * A change that makes queued reminders wrong (date, late collection, place, status, a recipient returning): the version goes up,
 * the reminders not sent yet are cancelled, and a still-scheduled distribution gets a new set. Old keys never block the new ones.
 */
export async function rescheduleReminders(tx: Kysely<DB>, outbox: OutboxService, distributionId: string): Promise<void> {
  await sql`update distributions set schedule_version = schedule_version + 1 where id = ${distributionId}::uuid`.execute(tx);
  await outbox.cancelUnsent(tx, reminderPrefix(distributionId), 'distribution_changed');
  await queueReminders(tx, outbox, distributionId);
}
