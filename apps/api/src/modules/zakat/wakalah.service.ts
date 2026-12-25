import { ConflictException, Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { sql, type Kysely, type RawBuilder } from 'kysely';
import { Money, type CurrencyCode, type RecordWakalahInput, type IntakeFileKind, type NamePair, type WakalahScope, type WakalahTerms, type WakalahText } from '@bms/shared';
import type { DB } from '../../platform/db';
import { withTx, type RequestCtx } from '../../platform/tx';
import { FILE_STORE, type FileStore } from '../families/file-store';
import { waitingHandovers } from '../money/ledger.service';
import { HeldHandoversWaiting } from '../money/money.errors';
import { requireWordingInUse, wordingInUse } from './wakalah-wording.service';

export interface WakalahRow {
  id: string;
  personId: string;
  signedByPersonId: string;
  onBehalfOfMinor: boolean;
  scopes: WakalahScope[];
  otherProject: string | null;
  wordingVersion: string;
  consentMethod: string;
  witnessName: string | null;
  witnessName2: string | null;
  staffUserId: string;
  validFrom: string;
  validUntil: string | null;
  revokedAt: string | null;
  revokedBy: string | null;
  revokeReason: string | null;
  createdAt: string;
}
/** A row with what the person's wakalah view shows beside it. */
export interface WakalahView extends WakalahRow {
  active: boolean;
  /** Who signed: the person, or their guardian. */
  signedByName: NamePair;
  /** The signer signed for minor children too, so the guardian text was read. */
  signedAsGuardian: boolean;
  /** The text of `wordingVersion`; null for a label from before the wordings were kept, also when a later version got the same label. */
  acceptedText: { textEn: WakalahText; textAr: WakalahText } | null;
  /** The label in use now, when it is not the one accepted. The wakalah stays valid. */
  newerWording: string | null;
  /** The signature or thumbprint taken on a phone: `waiting` while the picture is still there. Null when only the method was recorded. */
  evidence: EvidenceStatus | null;
}
export type EvidenceStatus = 'waiting' | 'received';
/** One picture behind a wakalah. `url`: a five-minute link, null while it is waiting. */
export interface WakalahEvidenceFile { kind: Exclude<IntakeFileKind, 'consent_strokes' | 'document'>; status: EvidenceStatus; url: string | null }
/** The pictures of the wakalah row `w`. The strokes of a signature are kept with it and never shown. */
const evidenceOf = (w: RawBuilder<unknown>) => sql`intake_files f where ${w} = any (f.wakalah_ids) and f.kind in ('consent_signature', 'consent_thumbprint')`;
type DbRow = {
  id: string; person_id: string; signed_by_person_id: string; on_behalf_of_minor: boolean; scopes: WakalahScope[]; other_project: string | null; wording_version: string;
  consent_method: string; witness_name: string | null; witness_name_2: string | null; staff_user_id: string; valid_from: string; valid_until: string | null;
  revoked_at: Date | null; revoked_by: string | null; revoke_reason: string | null; created_at: Date;
};
const COLS = sql`id, person_id, signed_by_person_id, on_behalf_of_minor, scopes, other_project, wording_version, consent_method, witness_name, witness_name_2, staff_user_id,
  valid_from::text as valid_from, valid_until::text as valid_until, revoked_at, revoked_by, revoke_reason, created_at`;
const toRow = (r: DbRow): WakalahRow => ({
  id: r.id, personId: r.person_id, signedByPersonId: r.signed_by_person_id, onBehalfOfMinor: r.on_behalf_of_minor, scopes: r.scopes, otherProject: r.other_project,
  wordingVersion: r.wording_version, consentMethod: r.consent_method, witnessName: r.witness_name, witnessName2: r.witness_name_2, staffUserId: r.staff_user_id,
  validFrom: r.valid_from, validUntil: r.valid_until, revokedAt: r.revoked_at ? r.revoked_at.toISOString() : null, revokedBy: r.revoked_by, revokeReason: r.revoke_reason,
  createdAt: r.created_at.toISOString(),
});
const day = (d: Date) => d.toISOString().slice(0, 10);
/** The one definition of "in force on a day": not revoked, started, not ended (valid_until is inclusive). */
const activeOn = (on: string): RawBuilder<boolean> =>
  sql<boolean>`(revoked_at is null and valid_from <= ${on}::date and (valid_until is null or valid_until >= ${on}::date))`;

// ---- refusals: a stable `error` code, an English `message` saying why and who can proceed, and the fields the web
// needs to say the same in the user's language.
const wakalahNotFound = () => new NotFoundException({
  error: 'wakalah_not_found',
  message: 'This wakalah does not exist in the selected country. Check the country you are working in.',
});
const wakalahRevoked = (revokedAt: Date) => new ConflictException({
  error: 'wakalah_revoked', revokedAt: revokedAt.toISOString(),
  message: `This wakalah was already revoked on ${revokedAt.toISOString().slice(0, 10)}. There is nothing left to revoke.`,
});
const andList = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
/** Plan call 11: the last active wakalah of a person with zakat held for them is revoked only with the payout. */
const heldBalance = (balances: Array<{ currency: CurrencyCode; amount: string }>) => new ConflictException({
  error: 'held_balance', balances, requiredPermission: 'ledger_payout_revoke',
  message: `This person still has ${andList(balances.map((b) => `${b.amount} ${b.currency}`))} of held zakat. `
    + 'Revoking their last wakalah needs the balance paid out first. '
    + "Ask Finance to use 'Revoke wakalah & pay out balance' on the Wakalah & held zakat page.",
});

/** One wakalah row to write. `signedByPersonId` is the principal themselves, or the guardian for a minor. */
export interface WakalahWrite extends WakalahTerms {
  countryId: string;
  personId: string;
  signedByPersonId: string;
  onBehalfOfMinor: boolean;
  wordingVersion: string;
  validFrom?: string;
}

@Injectable()
export class WakalahService {
  constructor(@Inject(FILE_STORE) private readonly files: FileStore) {}

  /**
   * Inserts one row. Used by intake submit and by `recordFor`. Locks the person's existing wakalah rows first (FOR
   * UPDATE, ordered by id: the one order every path uses), so a revocation that closes the held accounts either
   * finishes first (and this insert then reopens them) or waits and sees this wakalah as still active (ruling R25).
   */
  async record(tx: Kysely<DB>, ctx: RequestCtx, w: WakalahWrite): Promise<WakalahRow> {
    await sql`select id from wakalah_authorizations where person_id = ${w.personId}::uuid order by id for update`.execute(tx);
    const r = await sql<DbRow>`
      insert into wakalah_authorizations (country_id, person_id, signed_by_person_id, on_behalf_of_minor, scopes, other_project, wording_version, consent_method,
                                          witness_name, witness_name_2, staff_user_id, valid_from, valid_until)
      values (${w.countryId}::uuid, ${w.personId}::uuid, ${w.signedByPersonId}::uuid, ${w.onBehalfOfMinor}, ${w.scopes}::text[], ${w.scopes.includes('other') ? w.otherProject ?? null : null},
              ${w.wordingVersion}, ${w.consentMethod}, ${w.witnessName ?? null}, ${w.witnessName2 ?? null}, ${ctx.userId}::uuid,
              ${w.validFrom ?? day(new Date())}::date, ${w.validUntil ?? null}::date)
      returning ${COLS}`.execute(tx);
    // Ruling R21: a new wakalah reopens held accounts closed when the person's last wakalah was revoked and paid out.
    await sql`select app.reopen_held_accounts(${w.personId}::uuid)`.execute(tx);
    return toRow(r.rows[0]!);
  }

  /** The rows in force on `on` (not revoked, started, not ended). */
  async activeFor(tx: Kysely<DB>, personId: string, on: Date): Promise<WakalahRow[]> {
    const r = await sql<DbRow>`
      select ${COLS} from wakalah_authorizations
      where person_id = ${personId}::uuid and ${activeOn(day(on))}
      order by created_at, id`.execute(tx);
    return r.rows.map(toRow);
  }

  /** The union of the active scopes of each person, for the household view. */
  async activeScopesFor(tx: Kysely<DB>, personIds: string[], on: Date): Promise<Map<string, WakalahScope[]>> {
    const out = new Map<string, WakalahScope[]>();
    if (personIds.length === 0) return out;
    const r = await sql<{ person_id: string; scopes: WakalahScope[] }>`
      select w.person_id, array_agg(distinct s order by s) as scopes
      from wakalah_authorizations w, unnest(w.scopes) as s
      where w.person_id = any (${personIds}::uuid[]) and ${activeOn(day(on))}
      group by w.person_id`.execute(tx);
    for (const row of r.rows) out.set(row.person_id, row.scopes);
    return out;
  }

  /** POST /persons/:id/wakalah: the person's own row, plus one row per covered minor signed by this person as guardian. */
  async recordFor(ctx: RequestCtx, countryId: string, personId: string, input: RecordWakalahInput): Promise<WakalahRow[]> {
    return withTx(ctx, async (tx) => {
      await requireWordingInUse(tx, input.wordingVersion);
      const p = await sql<{ id: string; household_id: string; role_in_household: string; is_minor: boolean }>`
        select id, household_id, role_in_household, (dob is not null and dob > current_date - interval '18 years') as is_minor
        from persons where id = ${personId}::uuid and country_id = ${countryId}::uuid for share`.execute(tx);
      const signer = p.rows[0];
      if (!signer) throw new NotFoundException('person not found');
      if (signer.is_minor) throw new UnprocessableEntityException({ error: 'minor_cannot_sign', message: 'a minor does not sign; their guardian signs for them' });

      const kidIds = [...new Set(input.onBehalfOf)].filter((id) => id !== personId);
      const base = { ...input, countryId, wordingVersion: input.wordingVersion };
      const rows: WakalahRow[] = [await this.record(tx, ctx, { ...base, personId, signedByPersonId: personId, onBehalfOfMinor: false })];

      if (kidIds.length) {
        const kids = await sql<{ id: string }>`
          select k.id from persons k
          where k.id = any (${kidIds}::uuid[]) and k.country_id = ${countryId}::uuid and k.household_id = ${signer.household_id}::uuid
            and k.dob is not null and k.dob > current_date - interval '18 years'
            and (${signer.role_in_household} = 'head'
                 or exists (select 1 from person_relations r where r.person_id = k.id and r.related_person_id = ${personId}::uuid and r.country_id = ${countryId}::uuid))`.execute(tx);
        const ok = new Set(kids.rows.map((k) => k.id));
        const bad = kidIds.filter((id) => !ok.has(id));
        if (bad.length) throw new UnprocessableEntityException({ error: 'not_guardian_of_minor', personIds: bad });
        for (const kid of kidIds) rows.push(await this.record(tx, ctx, { ...base, personId: kid, signedByPersonId: personId, onBehalfOfMinor: true }));
      }
      return rows;
    });
  }

  /**
   * POST /wakalah/:id/revoke (plan call 11): refused with 409 held_balance when this is the person's last active
   * wakalah and zakat is still held for them; Finance then uses POST /ledger/revoke-payout.
   */
  async revoke(ctx: RequestCtx, countryId: string, id: string, reason: string): Promise<WakalahRow> {
    return withTx(ctx, async (tx) => (await this.revokeIn(tx, ctx, countryId, id, reason, { refuseHeld: true })).row);
  }

  /**
   * Revokes one wakalah in the caller's transaction. Locks every wakalah row of the person (ordered by id) first, so two
   * revocations of the same person queue and each sees whether the other left an active one; a receipt share-locks the
   * row it relies on (LedgerService.requireWakalah), so a receipt and a revocation of that row never interleave.
   * `othersActive` (ruling R24): another wakalah of the person is not revoked and not ended (valid_until null or on or
   * after today in the country), including one that starts later. With `refuseHeld`, revoking the last one while any
   * held balance is above zero is 409 held_balance, and while offline handovers paid from it wait for their decision
   * 409 held_handovers_waiting (as the payout does): a closed account could never pay for them.
   */
  async revokeIn(
    tx: Kysely<DB>, ctx: RequestCtx, countryId: string, id: string, reason: string, opts: { refuseHeld: boolean },
  ): Promise<{ row: WakalahRow; othersActive: boolean }> {
    const target = await sql<{ person_id: string }>`
      select person_id from wakalah_authorizations where id = ${id}::uuid and country_id = ${countryId}::uuid`.execute(tx);
    const personId = target.rows[0]?.person_id;
    if (!personId) throw wakalahNotFound();
    const locked = await sql<{ id: string; revoked_at: Date | null; other_active: boolean }>`
      select w.id, w.revoked_at,
             (w.revoked_at is null and (w.valid_until is null or w.valid_until >= c.today)) as other_active
      from wakalah_authorizations w
      cross join (select (now() at time zone time_zone)::date as today from countries where id = ${countryId}::uuid) c
      where w.person_id = ${personId}::uuid and w.country_id = ${countryId}::uuid
      order by w.id for update of w`.execute(tx);
    const self = locked.rows.find((r) => r.id === id)!;
    if (self.revoked_at) throw wakalahRevoked(self.revoked_at);
    const othersActive = locked.rows.some((r) => r.id !== id && r.other_active);
    if (opts.refuseHeld && !othersActive) {
      const held = await sql<{ id: string }>`
        select id from ledger_accounts
        where person_id = ${personId}::uuid and kind = 'held' order by id`.execute(tx);
      if (held.rows.length) {
        await sql`select app.lock_ledger_accounts(${held.rows.map((a) => a.id)}::uuid[])`.execute(tx);
        const now = await sql<{ currency: CurrencyCode; balance: string }>`
          select trim(currency) as currency, balance_minor::text as balance from ledger_accounts
          where person_id = ${personId}::uuid and kind = 'held' and balance_minor > 0 order by currency`.execute(tx);
        if (now.rows.length) throw heldBalance(now.rows.map((a) => ({ currency: a.currency, amount: Money.fromMinor(BigInt(a.balance), a.currency).toString() })));
      }
      const waiting = await waitingHandovers(tx, personId);
      if (waiting.count > 0) throw new HeldHandoversWaiting(waiting.count);
    }
    const r = await sql<DbRow>`
      update wakalah_authorizations set revoked_at = now(), revoked_by = ${ctx.userId}::uuid, revoke_reason = ${reason}
      where id = ${id}::uuid and country_id = ${countryId}::uuid
      returning ${COLS}`.execute(tx);
    // The last wakalah is gone with nothing held: close the held accounts, so a later reversal of a held spend credits
    // payout_due (paid out by Finance) instead of a held balance nobody could pay out (plan call 11).
    if (opts.refuseHeld && !othersActive) await sql`select app.close_held_accounts(${personId}::uuid)`.execute(tx);
    return { row: toRow(r.rows[0]!), othersActive };
  }

  /** Every row of the person, newest first, with whether each is in force today. */
  async list(ctx: RequestCtx, countryId: string, personId: string): Promise<WakalahView[]> {
    return withTx(ctx, async (tx) => {
      const p = await sql`select 1 from persons where id = ${personId}::uuid and country_id = ${countryId}::uuid`.execute(tx);
      if (!p.rows[0]) throw new NotFoundException('person not found');
      const current = (await wordingInUse(tx)).label!;
      // Rows recorded together share created_at (one transaction): a minor's row beside the signer's own means the guardian text was read.
      const r = await sql<DbRow & { active: boolean; signed_by_name: NamePair; as_guardian: boolean; accepted: WakalahView['acceptedText']; evidence: EvidenceStatus | null }>`
        select ${COLS}, ${activeOn(day(new Date()))} as active,
          (select json_build_object('nameEn', s.name_en, 'nameAr', s.name_ar) from persons s where s.id = w.signed_by_person_id) as signed_by_name,
          w.on_behalf_of_minor or exists (
            select 1 from persons me join persons kid on kid.household_id = me.household_id and kid.country_id = me.country_id
              join wakalah_authorizations g on g.person_id = kid.id and g.country_id = kid.country_id
            where me.id = w.person_id and g.signed_by_person_id = w.person_id and g.on_behalf_of_minor and g.created_at = w.created_at) as as_guardian,
          (select json_build_object('textEn', t.text_en, 'textAr', t.text_ar) from wakalah_wordings t
            where t.label = w.wording_version and t.in_use_from <= w.created_at) as accepted,
          (select case when count(f.uploaded_at) > 0 then 'received' when count(*) > 0 then 'waiting' end
            from ${evidenceOf(sql`w.id`)} and f.person_id = w.signed_by_person_id) as evidence
        from wakalah_authorizations w where person_id = ${personId}::uuid and country_id = ${countryId}::uuid order by created_at desc, id desc`.execute(tx);
      return r.rows.map((row) => ({
        ...toRow(row), active: row.active, signedByName: row.signed_by_name, signedAsGuardian: row.as_guardian, acceptedText: row.accepted,
        newerWording: row.wording_version === current ? null : current, evidence: row.evidence,
      }));
    });
  }

  /**
   * The signature or thumbprint behind one wakalah of the person, also one a guardian gave for them. As for a document, an opened picture
   * writes a `document_view` audit row; a picture that is still on the phone shows nothing, so nothing is written.
   */
  async evidence(ctx: RequestCtx, countryId: string, personId: string, wakalahId: string): Promise<{ files: WakalahEvidenceFile[] }> {
    return withTx(ctx, async (tx) => {
      const w = (await sql<{ signer: string; household_id: string }>`
        select w.signed_by_person_id as signer, p.household_id from wakalah_authorizations w join persons p on p.id = w.person_id and p.country_id = w.country_id
        where w.id = ${wakalahId}::uuid and w.person_id = ${personId}::uuid and w.country_id = ${countryId}::uuid`.execute(tx)).rows[0];
      if (!w) throw wakalahNotFound();
      const found = (await sql<{ id: string; kind: WakalahEvidenceFile['kind']; s3_key: string; uploaded: boolean }>`
        select f.id, f.kind, f.s3_key, f.uploaded_at is not null as uploaded
        from ${evidenceOf(sql`${wakalahId}::uuid`)} and f.person_id = ${w.signer}::uuid and f.country_id = ${countryId}::uuid order by f.created_at, f.id`.execute(tx)).rows;
      if (found.some((f) => f.uploaded)) {
        await sql`select app.audit_business('document_view', null, ${JSON.stringify({ wakalahId, personId, householdId: w.household_id, countryId, area: 'wakalah' })}::jsonb)`.execute(tx);
      }
      return { files: await Promise.all(found.map(async (f) => ({
        kind: f.kind,
        status: f.uploaded ? 'received' as const : 'waiting' as const,
        url: f.uploaded ? await this.files.presignGet(f.s3_key, `${f.id}.${f.kind === 'consent_signature' ? 'png' : 'jpg'}`) : null,
      }))) };
    });
  }
}
