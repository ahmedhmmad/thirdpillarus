import { Inject, Injectable } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import { MESSAGE_PURPOSES, type MessagePurpose } from '@bms/shared';
import type { EmailKind, EmailTemplate, EmailTexts, EmailTextVersion } from '@bms/shared/src/messaging/family-email-texts';
import { DB_TOKEN, type DB } from '../../platform/db';
import { withTx, type RequestCtx } from '../../platform/tx';
import { requireMessagingSettings } from './messaging-access';
import { MessagingError } from './messaging.errors';

type DbRow = {
  id: string; purpose: EmailKind; template_id: string | null; version: number | null; texts: EmailTexts; edited_at: Date; in_use_from: Date | null;
  edited_by_name: EmailTextVersion['editedByName']; approved_by_name: EmailTextVersion['approvedByName'];
};
const staffName = (column: 'edited_by' | 'approved_by') =>
  sql`(select json_build_object('nameEn', u.name_en, 'nameAr', u.name_ar) from users u where u.id = ${sql.ref(`w.${column}`)})`;
const COLS = sql`w.id, w.purpose, w.template_id, w.version, w.texts, w.edited_at, w.in_use_from, ${staffName('edited_by')} as edited_by_name, ${staffName('approved_by')} as approved_by_name`;
const notFound = () => new MessagingError('email_template_not_found', 'This email was not found. Reload the page and choose an email from the list.');
const toRow = (r: DbRow): EmailTextVersion => ({
  id: r.id, purpose: r.purpose, templateId: r.template_id, version: r.version, texts: r.texts, editedByName: r.edited_by_name, editedAt: r.edited_at.toISOString(),
  approvedByName: r.approved_by_name, inUseFrom: r.in_use_from ? r.in_use_from.toISOString() : null,
});

/** Which email: one of the automatic ones by its purpose, or one a System Admin made by its id. */
export type EmailKey = { purpose: MessagePurpose; templateId: null } | { purpose: 'custom'; templateId: string };
export const emailKey = (key: string): EmailKey => ((MESSAGE_PURPOSES as readonly string[]).includes(key) ? { purpose: key as MessagePurpose, templateId: null } : { purpose: 'custom', templateId: key });
const isOf = (k: EmailKey) => sql`purpose = ${k.purpose} and template_id is not distinct from ${k.templateId}::uuid`;

/** The words of the family emails: one draft per email, approved by a System Admin, kept as versions (owner, 2027-01-02). One person may do both. */
@Injectable()
export class EmailWordingService {
  constructor(@Inject(DB_TOKEN) private readonly db: Kysely<DB>) {}

  /** Every saved text, drafts first, then newest first. An email without a version here has its original words. */
  list(ctx: RequestCtx): Promise<EmailTextVersion[]> {
    return withTx(ctx, async (tx) => (await sql<DbRow>`select ${COLS} from email_wordings w order by w.purpose, w.template_id, w.in_use_from desc nulls first`.execute(tx)).rows.map(toRow));
  }

  /** Saves the one draft of this email (the audit log keeps every earlier save). What families get does not change. */
  async saveDraft(ctx: RequestCtx, key: EmailKey, texts: EmailTexts): Promise<EmailTextVersion> {
    await requireMessagingSettings(this.db, ctx);
    return withTx(ctx, async (tx) => {
      await this.lock(tx, key);
      const json = JSON.stringify(texts);
      const updated = await sql<DbRow>`
        update email_wordings w set texts = ${json}::jsonb, edited_by = ${ctx.userId}::uuid, edited_at = clock_timestamp()
        where ${isOf(key)} and in_use_from is null returning ${COLS}`.execute(tx);
      if (updated.rows[0]) return toRow(updated.rows[0]);
      return toRow((await sql<DbRow>`
        insert into email_wordings as w (purpose, template_id, texts, edited_by) values (${key.purpose}, ${key.templateId}::uuid, ${json}::jsonb, ${ctx.userId}::uuid) returning ${COLS}`.execute(tx)).rows[0]!);
    });
  }

  /** The draft becomes the text in use: the next email sent has it, whatever was queued before. */
  async approve(ctx: RequestCtx, key: EmailKey, editedAt: string): Promise<EmailTextVersion> {
    await requireMessagingSettings(this.db, ctx);
    return withTx(ctx, async (tx) => {
      await this.lock(tx, key);
      const draft = (await sql<{ edited_at: Date }>`select edited_at from email_wordings where ${isOf(key)} and in_use_from is null`.execute(tx)).rows[0];
      if (!draft) throw new MessagingError('email_text_no_draft', 'There is no saved draft of this email. Save the text first, then use it. A System Admin can do both.');
      if (draft.edited_at.toISOString() !== new Date(editedAt).toISOString()) throw new MessagingError('email_text_changed', 'Somebody saved this text again after you opened it. Read the new text, then use it.');
      // version 1 is the original, which has no row; the guard trigger sets the server's time
      const row = toRow((await sql<DbRow>`
        update email_wordings w
        set version = (select coalesce(max(a.version), 1) + 1 from email_wordings a where a.purpose = ${key.purpose} and a.template_id is not distinct from ${key.templateId}::uuid), in_use_from = clock_timestamp(), approved_by = ${ctx.userId}::uuid
        where ${isOf(key)} and in_use_from is null returning ${COLS}`.execute(tx)).rows[0]!);
      await sql`select app.audit_business('email_wording_approved', null, ${JSON.stringify({ wordingId: row.id, purpose: key.purpose, ...(key.templateId ? { templateId: key.templateId } : {}), version: row.version })}::jsonb)`.execute(tx);
      return row;
    });
  }

  /** One writer at a time, so a save never lands between an approver's check and the approval. */
  private async lock(tx: Kysely<DB>, key: EmailKey): Promise<void> {
    if (key.templateId && !(await sql`select 1 from email_templates where id = ${key.templateId}::uuid`.execute(tx)).rows[0]) throw notFound();
    await sql`select pg_advisory_xact_lock(hashtextextended(${`email_wordings:${key.templateId ?? key.purpose}`}, 0))`.execute(tx);
  }

  // ---- the emails staff send by hand (owner, 2027-01-02)

  /** Every one, with the text in use (never a draft): what staff choose from on a family's page. */
  templates(ctx: RequestCtx): Promise<EmailTemplate[]> {
    return withTx(ctx, async (tx) => (await sql<EmailTemplate>`
      select t.id, t.name, t.hidden, (select w.texts from email_wordings w where w.template_id = t.id and w.in_use_from is not null order by w.in_use_from desc limit 1) as texts
      from email_templates t order by lower(t.name)`.execute(tx)).rows);
  }

  async createTemplate(ctx: RequestCtx, name: string): Promise<EmailTemplate> {
    await requireMessagingSettings(this.db, ctx);
    return withTx(ctx, async (tx) => {
      await this.nameFree(tx, name, null);
      const r = (await sql<{ id: string }>`insert into email_templates (name, created_by) values (${name}, ${ctx.userId}::uuid) returning id`.execute(tx)).rows[0]!;
      return { id: r.id, name, hidden: false, texts: null };
    });
  }

  async editTemplate(ctx: RequestCtx, id: string, to: { name: string; hidden: boolean }): Promise<void> {
    await requireMessagingSettings(this.db, ctx);
    await withTx(ctx, async (tx) => {
      await this.nameFree(tx, to.name, id);
      const r = await sql`update email_templates set name = ${to.name}, hidden = ${to.hidden} where id = ${id}::uuid returning id`.execute(tx);
      if (!r.rows[0]) throw notFound();
    });
  }

  /** Two with one name would look the same in the list staff choose from. */
  private async nameFree(tx: Kysely<DB>, name: string, self: string | null): Promise<void> {
    await sql`select pg_advisory_xact_lock(hashtextextended('email_templates:name', 0))`.execute(tx);
    const taken = (await sql`select 1 from email_templates where lower(name) = lower(${name}) and id is distinct from ${self}::uuid`.execute(tx)).rows[0];
    if (taken) throw new MessagingError('email_template_name_taken', `Another email is already named "${name}". It may be hidden. Choose another name, or show that one again.`, { name });
  }
}
