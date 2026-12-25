import { ConflictException, Injectable } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import type { ApproveWakalahDraftInput, SaveWakalahDraftInput, NamePair, WakalahText, WakalahWordingVersion } from '@bms/shared';
import type { DB } from '../../platform/db';
import { withTx, type RequestCtx } from '../../platform/tx';

type DbRow = {
  id: string; label: string | null; text_en: WakalahText; text_ar: WakalahText; edited_by: string | null; edited_at: Date;
  used_from: Date | null; approved_by: string | null; approved_at: Date | null; reference: string | null; edited_by_name: NamePair | null; approved_by_name: NamePair | null;
};
const staffName = (column: 'edited_by' | 'approved_by') =>
  sql`(select json_build_object('nameEn', u.name_en, 'nameAr', u.name_ar) from users u where u.id = ${sql.ref(`w.${column}`)})`;
// v0.1 is in use since '-infinity', which is no date to show: null.
const COLS = sql`w.id, w.label, w.text_en, w.text_ar, w.edited_by, w.edited_at, nullif(w.in_use_from, '-infinity') as used_from, w.approved_by, w.approved_at, w.reference,
  ${staffName('edited_by')} as edited_by_name, ${staffName('approved_by')} as approved_by_name`;
const toRow = (r: DbRow): WakalahWordingVersion => ({
  id: r.id, label: r.label, textEn: r.text_en, textAr: r.text_ar, editedBy: r.edited_by, editedByName: r.edited_by_name, editedAt: r.edited_at.toISOString(),
  inUseFrom: r.used_from ? r.used_from.toISOString() : null, approvedBy: r.approved_by, approvedByName: r.approved_by_name, approvedAt: r.approved_at ? r.approved_at.toISOString() : null, reference: r.reference,
});

const noDraft = () => new ConflictException({
  error: 'wakalah_no_draft',
  message: 'There is no draft of the wakalah text to approve. Save the text first, then approve it. A Sharia Reviewer or a System Admin can do both.',
});
const draftChanged = () => new ConflictException({
  error: 'wakalah_draft_changed',
  message: 'Somebody saved the draft again after you opened it. Read the new text, then approve it.',
});
/** The form keeps its answers: only the text has to be read and accepted again. */
const wordingChanged = (current: string, sent: string) => new ConflictException({
  error: 'wakalah_wording_changed',
  params: { current, sent },
  message: `The wakalah text in use is ${current}, and this form shows ${sent}. Load the text in use, read it to the person, and confirm again. Your other answers are kept.`,
});

/** The version in use at a moment (default now). There always is one: v0.1 is in use since the beginning. */
export async function wordingInUse(tx: Kysely<DB>, at?: Date): Promise<WakalahWordingVersion> {
  const r = await sql<DbRow>`
    select ${COLS} from wakalah_wordings w
    where w.in_use_from <= coalesce(${at?.toISOString() ?? null}::timestamptz, clock_timestamp())
    order by w.in_use_from desc limit 1`.execute(tx);
  return toRow(r.rows[0]!);
}

/**
 * Refuses a wakalah whose wording is not the one in use now. `signedAt` is for a phone that recorded it offline: the version in use when
 * the person signed is accepted too, whatever was approved since. The version in use now always passes, so a phone clock that runs
 * behind never refuses a text the phone could only have after its approval. The caller bounds `signedAt`: it comes from the phone.
 */
export async function requireWordingInUse(tx: Kysely<DB>, label: string, signedAt?: Date): Promise<void> {
  const current = (await wordingInUse(tx)).label!;
  if (label === current) return;
  if (signedAt && label === (await wordingInUse(tx, signedAt)).label) return;
  throw wordingChanged(current, label);
}

/** The wakalah wording: one draft, approved with a reference, kept as versions (owner's decision, 2026-12-25). One person may do both. */
@Injectable()
export class WakalahWordingService {
  /** What the forms show. */
  current(ctx: RequestCtx): Promise<WakalahWordingVersion> {
    return withTx(ctx, (tx) => wordingInUse(tx));
  }

  /** The admin page: the version in use, the draft, and every version that is or was in use, newest first. */
  async history(ctx: RequestCtx): Promise<{ current: WakalahWordingVersion; draft: WakalahWordingVersion | null; versions: WakalahWordingVersion[] }> {
    return withTx(ctx, async (tx) => {
      const rows = (await sql<DbRow>`select ${COLS} from wakalah_wordings w order by w.in_use_from desc nulls first`.execute(tx)).rows.map(toRow);
      const versions = rows.filter((r) => r.label !== null);
      return { current: versions[0]!, draft: rows.find((r) => r.label === null) ?? null, versions };
    });
  }

  /** Saves the one draft (the audit log keeps every earlier save). The forms do not change. */
  async saveDraft(ctx: RequestCtx, input: SaveWakalahDraftInput): Promise<WakalahWordingVersion> {
    return withTx(ctx, async (tx) => {
      await this.lock(tx);
      const [en, ar] = [JSON.stringify(input.textEn), JSON.stringify(input.textAr)];
      const updated = await sql<DbRow>`
        update wakalah_wordings w set text_en = ${en}::jsonb, text_ar = ${ar}::jsonb, edited_by = ${ctx.userId}::uuid, edited_at = clock_timestamp()
        where w.in_use_from is null returning ${COLS}`.execute(tx);
      if (updated.rows[0]) return toRow(updated.rows[0]);
      const inserted = await sql<DbRow>`
        insert into wakalah_wordings as w (text_en, text_ar, edited_by) values (${en}::jsonb, ${ar}::jsonb, ${ctx.userId}::uuid) returning ${COLS}`.execute(tx);
      return toRow(inserted.rows[0]!);
    });
  }

  /** The draft becomes the version in use, from this moment. Consents given on earlier versions stay valid. */
  async approve(ctx: RequestCtx, input: ApproveWakalahDraftInput): Promise<WakalahWordingVersion> {
    return withTx(ctx, async (tx) => {
      await this.lock(tx);
      const draft = (await sql<{ edited_at: Date }>`select edited_at from wakalah_wordings where in_use_from is null`.execute(tx)).rows[0];
      if (!draft) throw noDraft();
      if (draft.edited_at.toISOString() !== new Date(input.editedAt).toISOString()) throw draftChanged();
      // The guard trigger puts the server's time in both columns.
      const r = await sql<DbRow>`
        update wakalah_wordings w
        set label = 'v' || (select count(*) + 1 from wakalah_wordings a where a.approved_by is not null) || '.0',
            in_use_from = clock_timestamp(), approved_at = clock_timestamp(), approved_by = ${ctx.userId}::uuid, reference = ${input.reference}
        where w.in_use_from is null returning ${COLS}`.execute(tx);
      const row = toRow(r.rows[0]!);
      await sql`select app.audit_business('wakalah_wording_approved', null, ${JSON.stringify({ wordingId: row.id, label: row.label, reference: row.reference })}::jsonb)`.execute(tx);
      return row;
    });
  }

  /** One writer at a time, so a save never lands between an approver's check and the approval. */
  private async lock(tx: Kysely<DB>): Promise<void> {
    await sql`select pg_advisory_xact_lock(hashtextextended('wakalah_wordings', 0))`.execute(tx);
  }
}
