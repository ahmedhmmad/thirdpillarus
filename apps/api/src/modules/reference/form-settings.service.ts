import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { FORM_QUESTIONS, type FormOverrides, type FormSettings, type FormVersion, type QuestionUses } from '@bms/shared';
import { withTx, type RequestCtx } from '../../platform/tx';
import { FormError } from './form-settings.errors';
import { usedQuestionIds } from './tags.service';

interface Raw {
  id: string; version: number; status: FormVersion['status']; overrides: FormOverrides; note: string | null;
  created_by: string; created_at: string; published_at: string | null; updated_at: string;
}
// Timestamps as exact UTC text: updated_at is the token a save is checked against, so it must not lose microseconds.
const ts = (c: string) => sql.raw(`to_char(${c} at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`);
const COLS = sql`id, version, status, overrides, note, created_by, ${ts('created_at')} as created_at, ${ts('published_at')} as published_at, ${ts('updated_at')} as updated_at`;
const toVersion = (r: Raw): FormVersion => ({
  id: r.id, version: r.version, status: r.status, overrides: r.overrides, note: r.note,
  createdBy: r.created_by, createdAt: r.created_at, publishedAt: r.published_at, updatedAt: r.updated_at,
});

/**
 * The first locked question the overrides make optional where a form asks for it today (staff or public default required).
 * `usedBy`: questions a tag or program rule reads are locked too; one that is optional by default stays editable.
 */
export function lockedViolation(overrides: FormOverrides, usedBy: QuestionUses = {}): string | null {
  for (const [id, o] of Object.entries(overrides)) {
    if (o.required !== false) continue;
    const q = FORM_QUESTIONS.find((x) => x.id === id);
    const used = Object.prototype.hasOwnProperty.call(usedBy, id) && usedBy[id]!.length > 0;
    if (!q || (!q.locked && !used)) continue;
    const requiredSomewhere = q.required || (q.publicDefault?.required ?? q.required);
    if (requiredSomewhere && !q.locked?.conditional) return `${q.labelEn} (${q.labelAr})`;
  }
  return null;
}

const isUnique = (e: unknown) => (e as { code?: string })?.code === '23505';
const audit = (kind: string, tx: Parameters<Parameters<typeof withTx>[1]>[0], ctx: object) =>
  sql`select app.audit_business(${kind}, null, ${JSON.stringify(ctx)}::jsonb)`.execute(tx);

@Injectable()
export class FormSettingsService {
  get(ctx: RequestCtx, countryId: string): Promise<FormSettings> {
    return withTx(ctx, async (tx) => {
      const rows = (await sql<Raw>`select ${COLS} from form_versions where country_id = ${countryId}::uuid order by version desc`.execute(tx)).rows.map(toVersion);
      return {
        published: rows.find((r) => r.status === 'published') ?? null,
        draft: rows.find((r) => r.status === 'draft') ?? null,
        history: rows.filter((r) => r.status !== 'draft'),
        usedBy: await usedQuestionIds(tx),
      };
    });
  }

  /** Creates the draft (numbered max+1) or updates the existing one; a stale `updatedAt` is refused. */
  saveDraft(ctx: RequestCtx, countryId: string, overrides: FormOverrides, updatedAt?: string): Promise<FormVersion> {
    return withTx(ctx, async (tx) => {
      const bad = lockedViolation(overrides, await usedQuestionIds(tx));
      if (bad) {
        throw new FormError('form_question_locked', `The question "${bad}" cannot be made optional: it is required by default and is used by eligibility, duplicate checks, zakat or a tag or program rule. Remove that change and save again.`, { question: bad });
      }
      const cur = (await sql<{ id: string; stale: boolean }>`
        select id, (${updatedAt ?? null}::timestamptz is not null and updated_at <> ${updatedAt ?? null}::timestamptz) as stale
        from form_versions where country_id = ${countryId}::uuid and status = 'draft' for update`.execute(tx)).rows[0];
      if ((updatedAt && !cur) || cur?.stale) throw changed();
      let row: Raw;
      try {
        row = cur
          ? (await sql<Raw>`update form_versions set overrides = ${JSON.stringify(overrides)}::jsonb, updated_at = now() where id = ${cur.id}::uuid returning ${COLS}`.execute(tx)).rows[0]!
          : (await sql<Raw>`insert into form_versions (country_id, version, status, overrides, created_by)
              values (${countryId}::uuid, (select coalesce(max(version), 0) + 1 from form_versions where country_id = ${countryId}::uuid), 'draft', ${JSON.stringify(overrides)}::jsonb, ${ctx.userId}::uuid)
              returning ${COLS}`.execute(tx)).rows[0]!;
      } catch (e) {
        if (isUnique(e)) throw changed(); // two admins created the first draft at once
        throw e;
      }
      await audit('form_draft_saved', tx, { countryId, version: row.version });
      return toVersion(row);
    });
  }

  discardDraft(ctx: RequestCtx, countryId: string): Promise<{ discarded: boolean }> {
    return withTx(ctx, async (tx) => {
      const r = await sql<{ version: number }>`delete from form_versions where country_id = ${countryId}::uuid and status = 'draft' returning version`.execute(tx);
      if (r.rows[0]) await audit('form_draft_discarded', tx, { countryId, version: r.rows[0].version });
      return { discarded: r.rows.length > 0 };
    });
  }

  /** Draft to published, the old published to archived, in one transaction. A second publish at the same moment is refused. */
  publish(ctx: RequestCtx, countryId: string, note?: string): Promise<FormVersion> {
    return withTx(ctx, async (tx) => {
      const seen = (await sql<{ id: string }>`select id from form_versions where country_id = ${countryId}::uuid and status = 'draft'`.execute(tx)).rows[0];
      if (!seen) throw new FormError('form_no_draft', 'There is no draft to publish. Save your changes as a draft first, then publish.');
      // Waits if another publish holds the draft; once that one commits the draft is no longer one, and this publish is refused.
      const locked = (await sql<{ id: string; overrides: FormOverrides }>`select id, overrides from form_versions where id = ${seen.id}::uuid and status = 'draft' for update`.execute(tx)).rows[0];
      if (!locked) throw conflict();
      // A rule saved since the draft (or a restored old version) may now use a question the draft makes optional.
      const bad = lockedViolation(locked.overrides, await usedQuestionIds(tx));
      if (bad) throw new FormError('form_question_locked', `The question "${bad}" cannot be made optional: a tag or program rule or eligibility uses it. Make it required in the draft, then publish.`, { question: bad });
      try {
        await sql`update form_versions set status = 'archived', updated_at = now() where country_id = ${countryId}::uuid and status = 'published'`.execute(tx);
        const r = await sql<Raw>`update form_versions set status = 'published', published_at = now(), updated_at = now(), note = ${note?.trim() || null}
          where id = ${seen.id}::uuid returning ${COLS}`.execute(tx);
        await audit('form_published', tx, { countryId, version: r.rows[0]!.version });
        return toVersion(r.rows[0]!);
      } catch (e) {
        if (isUnique(e)) throw conflict();
        throw e;
      }
    });
  }

  /** Copies that version's overrides into the draft (creating it if needed). Does not publish. */
  restore(ctx: RequestCtx, countryId: string, version: number): Promise<FormVersion> {
    return withTx(ctx, async (tx) => {
      const src = (await sql<{ overrides: FormOverrides }>`select overrides from form_versions where country_id = ${countryId}::uuid and version = ${version} and status <> 'draft'`.execute(tx)).rows[0];
      if (!src) throw new FormError('form_version_not_found', `Version ${version} does not exist for this location. Pick a version from the history.`, { version });
      let row: Raw;
      try {
        const upd = await sql<Raw>`update form_versions set overrides = ${JSON.stringify(src.overrides)}::jsonb, updated_at = now()
          where country_id = ${countryId}::uuid and status = 'draft' returning ${COLS}`.execute(tx);
        row = upd.rows[0] ?? (await sql<Raw>`insert into form_versions (country_id, version, status, overrides, created_by)
          values (${countryId}::uuid, (select coalesce(max(version), 0) + 1 from form_versions where country_id = ${countryId}::uuid), 'draft', ${JSON.stringify(src.overrides)}::jsonb, ${ctx.userId}::uuid)
          returning ${COLS}`.execute(tx)).rows[0]!;
      } catch (e) {
        if (isUnique(e)) throw changed();
        throw e;
      }
      await audit('form_version_restored', tx, { countryId, from: version, draft: row.version });
      return toVersion(row);
    });
  }
}

const changed = () => new FormError('form_draft_changed', 'Another admin changed this draft. Reload to see their changes.');
const conflict = () => new FormError('form_publish_conflict', 'Another admin published at the same moment. Reload to see the current published version.');
