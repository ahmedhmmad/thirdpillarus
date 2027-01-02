import { Inject, Injectable } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import type { MessagePurpose } from '@bms/shared';
import type { EmailTexts, EmailTextVersion } from '@bms/shared/src/messaging/family-email-texts';
import { DB_TOKEN, type DB } from '../../platform/db';
import { withTx, type RequestCtx } from '../../platform/tx';
import { requireMessagingSettings } from './messaging-access';
import { MessagingError } from './messaging.errors';

type DbRow = {
  id: string; purpose: MessagePurpose; version: number | null; texts: EmailTexts; edited_at: Date; in_use_from: Date | null;
  edited_by_name: EmailTextVersion['editedByName']; approved_by_name: EmailTextVersion['approvedByName'];
};
const staffName = (column: 'edited_by' | 'approved_by') =>
  sql`(select json_build_object('nameEn', u.name_en, 'nameAr', u.name_ar) from users u where u.id = ${sql.ref(`w.${column}`)})`;
const COLS = sql`w.id, w.purpose, w.version, w.texts, w.edited_at, w.in_use_from, ${staffName('edited_by')} as edited_by_name, ${staffName('approved_by')} as approved_by_name`;
const toRow = (r: DbRow): EmailTextVersion => ({
  id: r.id, purpose: r.purpose, version: r.version, texts: r.texts, editedByName: r.edited_by_name, editedAt: r.edited_at.toISOString(),
  approvedByName: r.approved_by_name, inUseFrom: r.in_use_from ? r.in_use_from.toISOString() : null,
});

/** The words of the family emails: one draft per email, approved by a System Admin, kept as versions (owner, 2027-01-02). One person may do both. */
@Injectable()
export class EmailWordingService {
  constructor(@Inject(DB_TOKEN) private readonly db: Kysely<DB>) {}

  /** Every saved text, drafts first, then newest first. An email without a version here has its original words. */
  list(ctx: RequestCtx): Promise<EmailTextVersion[]> {
    return withTx(ctx, async (tx) => (await sql<DbRow>`select ${COLS} from email_wordings w order by w.purpose, w.in_use_from desc nulls first`.execute(tx)).rows.map(toRow));
  }

  /** Saves the one draft of this email (the audit log keeps every earlier save). What families get does not change. */
  async saveDraft(ctx: RequestCtx, purpose: MessagePurpose, texts: EmailTexts): Promise<EmailTextVersion> {
    await requireMessagingSettings(this.db, ctx);
    return withTx(ctx, async (tx) => {
      await this.lock(tx, purpose);
      const json = JSON.stringify(texts);
      const updated = await sql<DbRow>`
        update email_wordings w set texts = ${json}::jsonb, edited_by = ${ctx.userId}::uuid, edited_at = clock_timestamp()
        where w.purpose = ${purpose} and w.in_use_from is null returning ${COLS}`.execute(tx);
      if (updated.rows[0]) return toRow(updated.rows[0]);
      return toRow((await sql<DbRow>`
        insert into email_wordings as w (purpose, texts, edited_by) values (${purpose}, ${json}::jsonb, ${ctx.userId}::uuid) returning ${COLS}`.execute(tx)).rows[0]!);
    });
  }

  /** The draft becomes the text in use: the next email sent has it, whatever was queued before. */
  async approve(ctx: RequestCtx, purpose: MessagePurpose, editedAt: string): Promise<EmailTextVersion> {
    await requireMessagingSettings(this.db, ctx);
    return withTx(ctx, async (tx) => {
      await this.lock(tx, purpose);
      const draft = (await sql<{ edited_at: Date }>`select edited_at from email_wordings where purpose = ${purpose} and in_use_from is null`.execute(tx)).rows[0];
      if (!draft) throw new MessagingError('email_text_no_draft', 'There is no saved draft of this email. Save the text first, then use it. A System Admin can do both.');
      if (draft.edited_at.toISOString() !== new Date(editedAt).toISOString()) throw new MessagingError('email_text_changed', 'Somebody saved this text again after you opened it. Read the new text, then use it.');
      // version 1 is the original, which has no row; the guard trigger sets the server's time
      const row = toRow((await sql<DbRow>`
        update email_wordings w
        set version = (select coalesce(max(a.version), 1) + 1 from email_wordings a where a.purpose = ${purpose}), in_use_from = clock_timestamp(), approved_by = ${ctx.userId}::uuid
        where w.purpose = ${purpose} and w.in_use_from is null returning ${COLS}`.execute(tx)).rows[0]!);
      await sql`select app.audit_business('email_wording_approved', null, ${JSON.stringify({ wordingId: row.id, purpose, version: row.version })}::jsonb)`.execute(tx);
      return row;
    });
  }

  /** One writer at a time, so a save never lands between an approver's check and the approval. */
  private async lock(tx: Kysely<DB>, purpose: MessagePurpose): Promise<void> {
    await sql`select pg_advisory_xact_lock(hashtextextended(${`email_wordings:${purpose}`}, 0))`.execute(tx);
  }
}
