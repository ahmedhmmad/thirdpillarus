import { sql, type Kysely } from 'kysely';
import { CountryReachSettingsSchema, EMAIL_SUBJECTS, PURPOSE_CONSENT, purposeDefaultEnabled, STAFF_EMAIL_TEMPLATES, type MessagePurpose, type StaffEmailTemplate } from '@bms/shared';
import { emailWithdrawn, hasConsent, quietUntil } from '@bms/messaging';
import type { AlertHook, EmailSender } from '../email-ports';
import type { LinkResolver } from '../messaging/link';
import { renderApprovalEmail } from '../messaging/approval-email';
import { ORG_SHORT_NAME } from '../messaging/render';
import { renderStaffEmail } from '../render';

export interface SendEmailDeps {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: Kysely<any>;
  sender: EmailSender;
  alert: AlertHook;
  log?: { error(msg: string): void; info(msg: string): void };
  /** Unseals the token behind a family email's `linkRef` (needs ID_NUMBER_KEY_ID). Without it a family email waits. */
  links?: LinkResolver;
  now?: () => Date;
}

export type SendOutcome = 'sent' | 'skipped' | 'failed';

interface Row {
  id: string;
  status: string;
  template: string;
  vars: Record<string, string | number>;
  recipient_user_id: string | null;
  recipient_kind: 'household' | 'staff';
  purpose: MessagePurpose | null;
  country_id: string | null;
  language: 'ar' | 'en' | null;
  person_id: string | null;
  email: string | null;
}

const console_ = { error: (m: string) => console.error(m), info: (m: string) => console.log(m) };

/**
 * Job `email.send`. Never sends the same outbox row twice:
 *  1. queued -> sending is an atomic claim, committed BEFORE the SES call;
 *  2. the SES MessageId is stored on return;
 *  3. a row found in `sending` (crash between SES and step 2, or an earlier SES error) is marked
 *     `failed` and alerted, never resent: SES has no lookup to tell whether it went out.
 */
export async function sendEmail(deps: SendEmailDeps, outboxId: string): Promise<SendOutcome> {
  const { db, sender, alert } = deps;
  const log = deps.log ?? console_;

  const claimed = await sql<Row>`
    update outbox_messages set status = 'sending', attempts = attempts + 1, updated_at = now()
    where id = ${outboxId}::uuid and status = 'queued' and channel = 'email' and (not_before is null or not_before <= now())
    returning id, status, template, vars, recipient_user_id, recipient_kind, purpose, country_id, language, person_id, email::text as email`.execute(db);
  const row = claimed.rows[0];

  if (!row) {
    const cur = await sql<{ status: string }>`select status from outbox_messages where id = ${outboxId}::uuid`.execute(db);
    const status = cur.rows[0]?.status;
    if (status === 'sending') {
      const detail = `outbox ${outboxId} was found in 'sending' on a retry; marked failed and NOT resent (SES cannot confirm delivery)`;
      await sql`update outbox_messages set status = 'failed', last_error = ${detail}, updated_at = now()
                where id = ${outboxId}::uuid and status = 'sending'`.execute(db);
      log.error(detail);
      await alert({ alert: 'email_send_failed', detail, outboxId });
      return 'failed';
    }
    if (status === undefined) throw new Error(`outbox row ${outboxId} not found`);
    return 'skipped'; // already sent / failed / delivered: nothing to do
  }

  const fail = async (detail: string): Promise<SendOutcome> => {
    await sql`update outbox_messages set status = 'failed', last_error = ${detail}, updated_at = now() where id = ${row.id}::uuid`.execute(db);
    log.error(`outbox ${row.id}: ${detail}`);
    await alert({ alert: 'email_send_failed', detail, outboxId: row.id });
    return 'failed';
  };

  if (row.recipient_kind === 'household') return sendFamilyEmail(deps, row, fail);

  if (!(STAFF_EMAIL_TEMPLATES as readonly string[]).includes(row.template)) return fail(`unknown template '${row.template}'`);
  const template = row.template as StaffEmailTemplate;

  const u = (await sql<{ email: string; name_en: string; name_ar: string | null; locale: 'ar' | 'en'; deactivated_at: Date | null }>`
    select email, name_en, name_ar, locale, deactivated_at from users where id = ${row.recipient_user_id!}::uuid`.execute(db)).rows[0];
  if (!u) return fail('recipient not found');
  if (u.deactivated_at) return fail('recipient is deactivated');

  try {
    const name = u.locale === 'ar' && u.name_ar ? u.name_ar : u.name_en;
    const { html, text } = await renderStaffEmail(template, u.locale, { recipientName: name, ...row.vars });
    const { messageId } = await sender.send({ to: u.email, subject: EMAIL_SUBJECTS[template][u.locale], html, text });
    await sql`update outbox_messages set status = 'sent', provider_id = ${messageId}, sent_at = now(), updated_at = now()
              where id = ${row.id}::uuid`.execute(db);
    return 'sent';
  } catch (e) {
    // Whether SES accepted the message is unknown, so do not leave it for a retry to resend.
    return fail(`send failed: ${(e as Error).message}`);
  }
}

/**
 * A family email (the approval with the digital ID): the row is already claimed (`sending`). Rechecked right before it goes: the country still
 * allows family email, the type is on, the person still consents to email for this purpose, and the link is still live. A row that can never
 * go becomes `suppressed` with the reason; a link that cannot be read now puts the row back for a retry. The link is composed here, held in
 * memory for the call, and never written back. Logs carry the status only: no address, name or link.
 */
async function sendFamilyEmail(deps: SendEmailDeps, row: Row, fail: (detail: string) => Promise<SendOutcome>): Promise<SendOutcome> {
  const { db, sender } = deps;
  const log = deps.log ?? console_;
  const suppress = async (reason: string): Promise<SendOutcome> => {
    await sql`update outbox_messages set status = 'suppressed', suppress_reason = ${reason}, updated_at = now() where id = ${row.id}::uuid and status = 'sending'`.execute(db);
    log.info(JSON.stringify({ metric: 'messaging_send', status: 'suppressed', channel: 'email', purpose: row.purpose, reason }));
    return 'skipped';
  };
  if (!row.purpose || !row.country_id || !row.language || !row.person_id || !row.email) return fail('family email row is incomplete');

  const country = (await sql<{ settings: unknown; locked: boolean }>`select settings, locked_at is not null as locked from countries where id = ${row.country_id}::uuid`.execute(db)).rows[0];
  if (!CountryReachSettingsSchema.parse(country?.settings ?? {}).familyEmailAllowed) return suppress('no_contact');
  const type = (await sql<{ enabled: boolean }>`select enabled from messaging_type_settings where country_id = ${row.country_id}::uuid and purpose = ${row.purpose}`.execute(db)).rows[0];
  if (!(type ? type.enabled : purposeDefaultEnabled(row.purpose as MessagePurpose))) return suppress('type_disabled');

  // the same kill switches, country lock and quiet hours as WhatsApp and SMS: a held row goes back to the queue and the dispatch job releases it
  const reach = CountryReachSettingsSchema.parse(country?.settings ?? {});
  const g = (await sql<{ global_paused: boolean }>`select global_paused from messaging_config where id = 1`.execute(db)).rows[0];
  const now = (deps.now ?? (() => new Date()))();
  const hold = async (reason: string, notBefore: Date | null): Promise<SendOutcome> => {
    await sql`update outbox_messages set status = 'queued', attempts = greatest(attempts - 1, 0), hold_reason = ${reason}, not_before = coalesce(${notBefore}::timestamptz, not_before), updated_at = now()
      where id = ${row.id}::uuid and status = 'sending'`.execute(db);
    log.info(JSON.stringify({ metric: 'messaging_send', status: 'held', channel: 'email', purpose: row.purpose, reason }));
    return 'skipped';
  };
  if (g?.global_paused !== false || reach.messagingPaused || country?.locked) return hold('paused', new Date(now.getTime() + 5 * 60_000));
  const tz = (await sql<{ time_zone: string }>`select time_zone from countries where id = ${row.country_id}::uuid`.execute(db)).rows[0]!.time_zone;
  const until = quietUntil(now, tz, reach.quietStart, reach.quietEnd);
  if (until) return hold('quiet_hours', until);
  // the approval email to an address given on the application goes whatever was chosen about messages, unless email was withdrawn since
  const given = row.purpose === 'approval_digital_id' && (await sql<{ given: boolean }>`select app.outbox_email_given(${row.id}::uuid) as given`.execute(db)).rows[0]?.given === true;
  const allowed = given ? !(await emailWithdrawn(db, row.person_id, row.email)) : await hasConsent(db, { personId: row.person_id, contactKey: `e:${row.email.toLowerCase()}`, channel: 'email', purposes: PURPOSE_CONSENT[row.purpose] });
  if (!allowed) return suppress('no_consent');

  let link = '';
  if (typeof row.vars.linkRef === 'string') {
    const l = deps.links ? await deps.links.resolve(db, row.id) : ({ ok: false, reason: 'unavailable' } as const);
    if (!l.ok) {
      if (l.reason === 'revoked') return suppress('link_revoked');
      // not sent: back to the queue, and the job fails so the queue tries again
      await sql`update outbox_messages set status = 'queued', attempts = greatest(attempts - 1, 0), updated_at = now() where id = ${row.id}::uuid and status = 'sending'`.execute(db);
      throw new Error('family email link unavailable');
    }
    link = l.link;
  }
  if (row.purpose !== 'approval_digital_id') return fail(`no family email template for '${row.purpose}'`);

  const d = (await sql<{ first_name: string | null; ref_code: string | null }>`select first_name, ref_code from app.outbox_delivery(${row.id}::uuid)`.execute(db)).rows[0];
  try {
    const mail = renderApprovalEmail({ language: row.language, firstName: d?.first_name ?? null, refCode: d?.ref_code ?? null, link, orgShortName: ORG_SHORT_NAME[row.language] });
    const { messageId } = await sender.send({ to: row.email, subject: mail.subject, html: mail.html, text: mail.text });
    await sql`update outbox_messages set status = 'sent', provider_id = ${messageId}, sent_at = now(), updated_at = now() where id = ${row.id}::uuid`.execute(db);
    log.info(JSON.stringify({ metric: 'messaging_send', status: 'sent', channel: 'email', purpose: row.purpose }));
    return 'sent';
  } catch (e) {
    // Whether SES accepted the message is unknown, so it is never retried (as for staff email); the error text could echo the address, so only its class is kept.
    return fail(`send failed: ${e instanceof Error ? e.name : 'error'}`);
  }
}
