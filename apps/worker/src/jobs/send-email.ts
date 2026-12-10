import { sql, type Kysely } from 'kysely';
import { EMAIL_SUBJECTS, STAFF_EMAIL_TEMPLATES, type StaffEmailTemplate } from '@bms/shared';
import type { AlertHook, EmailSender } from '../email-ports';
import { renderStaffEmail } from '../render';

export interface SendEmailDeps {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: Kysely<any>;
  sender: EmailSender;
  alert: AlertHook;
  log?: { error(msg: string): void; info(msg: string): void };
}

export type SendOutcome = 'sent' | 'skipped' | 'failed';

interface Row {
  id: string;
  status: string;
  template: string;
  vars: Record<string, string | number>;
  recipient_user_id: string;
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
    where id = ${outboxId}::uuid and status = 'queued' and channel = 'email'
    returning id, status, template, vars, recipient_user_id`.execute(db);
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

  if (!(STAFF_EMAIL_TEMPLATES as readonly string[]).includes(row.template)) return fail(`unknown template '${row.template}'`);
  const template = row.template as StaffEmailTemplate;

  const u = (await sql<{ email: string; name_en: string; name_ar: string | null; locale: 'ar' | 'en'; deactivated_at: Date | null }>`
    select email, name_en, name_ar, locale, deactivated_at from users where id = ${row.recipient_user_id}::uuid`.execute(db)).rows[0];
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
