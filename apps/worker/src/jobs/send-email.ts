import { sql, type Kysely } from 'kysely';
import { createHash, randomBytes } from 'node:crypto';
import QRCode from 'qrcode';
import { CountryReachSettingsSchema, EMAIL_SUBJECTS, familyEmailOn, PURPOSE_CONSENT, purposeDefaultEnabled, STAFF_EMAIL_TEMPLATES, type MessagePurpose, type StaffEmailTemplate } from '@bms/shared';
import { emailStopped, emailWithdrawn, hasConsent, quietUntil } from '@bms/messaging';
import type { AlertHook, EmailSender } from '../email-ports';
import type { LinkResolver } from '../messaging/link';
import { QR_CID, renderFamilyEmail, type FamilyEmailData } from '@bms/shared/src/messaging/family-email';
import { CUSTOM_EMAIL_CONSENT, type EmailKind, type EmailTexts } from '@bms/shared/src/messaging/family-email-texts';
import { renderStaffEmail } from '../render';

export interface SendEmailDeps {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: Kysely<any>;
  sender: EmailSender;
  alert: AlertHook;
  log?: { error(msg: string): void; info(msg: string): void };
  /** Unseals the token behind a family email's `linkRef` (needs ID_NUMBER_KEY_ID). Without it a family email waits. */
  links?: LinkResolver;
  /** The app's public address, for the logo in family emails. */
  baseUrl?: string;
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
  invitation_id: string | null;
  email: string | null;
  /** An email staff sent by hand (0129): it has no purpose, and its words belong to this template. */
  email_template_id: string | null;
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
    returning id, status, template, vars, recipient_user_id, recipient_kind, purpose, country_id, language, person_id, invitation_id, email::text as email, email_template_id`.execute(db);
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
 * A family email: the row is already claimed (`sending`). Rechecked right before it goes: the country still allows family email and its wording
 * is approved (the approval email needs only the first), the type is on, a reminder is still needed, the person or invitation still consents,
 * and the link is still live. A row that can never go becomes `suppressed` with the reason; a link that cannot be read now puts the row back
 * for a retry. The link is composed here, held in memory for the call, and never written back. Logs carry the status only: no address, name or link.
 */
async function sendFamilyEmail(deps: SendEmailDeps, row: Row, fail: (detail: string) => Promise<SendOutcome>): Promise<SendOutcome> {
  const { db, sender } = deps;
  const log = deps.log ?? console_;
  const kind = row.email_template_id ? 'custom' : row.purpose;
  const suppress = async (reason: string): Promise<SendOutcome> => {
    await sql`update outbox_messages set status = 'suppressed', suppress_reason = ${reason}, updated_at = now() where id = ${row.id}::uuid and status = 'sending'`.execute(db);
    log.info(JSON.stringify({ metric: 'messaging_send', status: 'suppressed', channel: 'email', purpose: kind, reason }));
    return 'skipped';
  };
  if (!kind || !row.country_id || !row.language || !row.email || (!row.person_id && !row.invitation_id)) return fail('family email row is incomplete');

  const country = (await sql<{ settings: unknown; locked: boolean; time_zone: string }>`
    select settings, locked_at is not null as locked, time_zone from countries where id = ${row.country_id}::uuid`.execute(db)).rows[0];
  const reach = CountryReachSettingsSchema.parse(country?.settings ?? {});
  if (!reach.familyEmailAllowed) return suppress('no_contact');
  // the switch per type is for automatic messages only
  const type = kind === 'custom' ? { enabled: true } : (await sql<{ enabled: boolean }>`select enabled from messaging_type_settings where country_id = ${row.country_id}::uuid and purpose = ${row.purpose}`.execute(db)).rows[0];
  if (!familyEmailOn(reach, kind) || !(type ? type.enabled : kind !== 'custom' && purposeDefaultEnabled(kind))) return suppress('type_disabled');

  const now = (deps.now ?? (() => new Date()))();
  if (row.purpose === 'distribution_reminder') {
    const r = (await sql<{ needed: boolean; expired: boolean }>`select needed, expired from app.reminder_state(${row.id}::uuid, ${now}::timestamptz)`.execute(db)).rows[0];
    if (!r?.needed) return suppress('reminder_not_needed');
    if (r.expired) return suppress('reminder_expired');
  }

  // the same kill switches, country lock and quiet hours as WhatsApp and SMS: a held row goes back to the queue and the dispatch job releases it
  const g = (await sql<{ global_paused: boolean }>`select global_paused from messaging_config where id = 1`.execute(db)).rows[0];
  const hold = async (reason: string, notBefore: Date | null): Promise<SendOutcome> => {
    await sql`update outbox_messages set status = 'queued', attempts = greatest(attempts - 1, 0), hold_reason = ${reason}, not_before = coalesce(${notBefore}::timestamptz, not_before), updated_at = now()
      where id = ${row.id}::uuid and status = 'sending'`.execute(db);
    log.info(JSON.stringify({ metric: 'messaging_send', status: 'held', channel: 'email', purpose: kind, reason }));
    return 'skipped';
  };
  if (g?.global_paused !== false || reach.messagingPaused || country?.locked) return hold('paused', new Date(now.getTime() + 5 * 60_000));
  const until = quietUntil(now, country!.time_zone, reach.quietStart, reach.quietEnd);
  if (until) return hold('quiet_hours', until);

  if (await emailStopped(db, row.email, row.person_id)) return suppress('no_consent');
  if (row.invitation_id) {
    const i = (await sql<{ ok: boolean; open: boolean }>`
      select ('invitation' = any(c.purposes) and 'email' = any(c.channels)) as ok, (i.status not in ('cancelled', 'expired') and i.expires_at > now()) as open
      from invitations i join invitation_consents c on c.invitation_id = i.id where i.id = ${row.invitation_id}::uuid`.execute(db)).rows[0];
    if (!i?.open) return suppress('invitation_closed');
    if (!i.ok) return suppress('no_consent');
  } else {
    // the approval email to an address given on the application goes whatever was chosen about messages, unless email was withdrawn since
    const given = row.purpose === 'approval_digital_id' && (await sql<{ given: boolean }>`select app.outbox_email_given(${row.id}::uuid) as given`.execute(db)).rows[0]?.given === true;
    const allowed = given ? !(await emailWithdrawn(db, row.person_id!, row.email)) : await hasConsent(db, { personId: row.person_id!, contactKey: `e:${row.email.toLowerCase()}`, channel: 'email', purposes: kind === 'custom' ? [CUSTOM_EMAIL_CONSENT] : PURPOSE_CONSENT[kind] });
    if (!allowed) return suppress('no_consent');
  }

  // a reminder carries a reference to the digital ID for WhatsApp; its email has no link
  let link = '';
  if (typeof row.vars.linkRef === 'string' && row.purpose !== 'distribution_reminder') {
    const l = deps.links ? await deps.links.resolve(db, row.id) : ({ ok: false, reason: 'unavailable' } as const);
    if (l.ok) link = l.link;
    else if (l.reason === 'unavailable') {
      // not sent: back to the queue, and the job fails so the queue tries again
      await sql`update outbox_messages set status = 'queued', attempts = greatest(attempts - 1, 0), updated_at = now() where id = ${row.id}::uuid and status = 'sending'`.execute(db);
      throw new Error('family email link unavailable');
    } else if (row.purpose !== 'application_received') return suppress('link_revoked'); // that one goes without its upload line: nothing is missing any more
  }
  if (!link && LINKED.includes(kind)) return fail(`a '${kind}' email needs a link`);

  const data = (await sql<{ d: FamilyEmailData | null }>`select app.family_email(${row.id}::uuid, ${now}::timestamptz) as d`.execute(db)).rows[0]?.d;
  if (!data) return fail('nothing to show for this email');
  // the text a System Admin approved last (0128); none = the original words
  const texts = (await sql<{ texts: EmailTexts }>`select texts from email_wordings where purpose = ${kind} and template_id is not distinct from ${row.email_template_id}::uuid and in_use_from is not null order by in_use_from desc limit 1`.execute(db)).rows[0]?.texts;
  if (kind === 'custom' && !texts) return fail('this email has no text in use');
  // a new code for each sending; only its hash is kept, and before the email goes, so that the link works from the first moment
  const code = `tp1.${randomBytes(32).toString('base64url')}`;
  const base = (deps.baseUrl ?? '').replace(/\/+$/, '');
  await sql`update outbox_messages set unsubscribe_hash = decode(${createHash('sha256').update(code, 'utf8').digest('hex')}, 'hex') where id = ${row.id}::uuid`.execute(db);
  try {
    const mail = renderFamilyEmail({
      purpose: kind, language: row.language, data, ...(texts ? { texts: texts[row.language] } : {}), link, baseUrl: base, stopLink: `${base}/apply/e#${code}`,
      contact: { helpline: reach.helpline, postalAddress: reach.postalAddress, contactEmail: reach.contactEmail, privacyUrl: reach.privacyUrl, termsUrl: reach.termsUrl },
    });
    const inline = mail.qr ? [{ cid: QR_CID, fileName: 'family-id.png', contentType: 'image/png', data: await QRCode.toBuffer(mail.qr, { width: 336, margin: 1, errorCorrectionLevel: 'M', color: { dark: '#02155A', light: '#FFFFFF' } }) }] : undefined;
    const { messageId } = await sender.send({ to: row.email, subject: mail.subject, html: mail.html, text: mail.text, family: true, unsubscribe: `${base}/api/public/apply/email/one-click/${code}`, ...(inline ? { inline } : {}) });
    await sql`update outbox_messages set status = 'sent', provider_id = ${messageId}, sent_at = now(), updated_at = now() where id = ${row.id}::uuid`.execute(db);
    log.info(JSON.stringify({ metric: 'messaging_send', status: 'sent', channel: 'email', purpose: kind }));
    return 'sent';
  } catch (e) {
    // Whether SES accepted the message is unknown, so it is never retried (as for staff email); the error text could echo the address, so only its class is kept.
    return fail(`send failed: ${e instanceof Error ? e.name : 'error'}`);
  }
}

/** Emails that are about their link: without one there is nothing to send. */
const LINKED: readonly EmailKind[] = ['invitation', 'approval_digital_id', 'additional_document'];
