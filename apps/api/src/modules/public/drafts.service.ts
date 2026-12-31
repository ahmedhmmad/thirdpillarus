import { randomUUID } from 'node:crypto';
import { HttpException, Inject, Injectable, UnprocessableEntityException } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import {
  PUBLIC_MAX_DRAFT_BYTES, PUBLIC_WORDING_VERSION, PublicDraftSchema, draftProblems, makeValidatedIntakeSchema, resolveForm, toIntakeInput, type FormOverrides, type PublicDraft,
} from '@bms/shared';
import { DB_TOKEN, type DB } from '../../platform/db';
import { ID_NUMBERS, canonicalIdNumber, type IdNumbers } from '../../platform/id-number';
import { runInRequestTx, type RequestCtx } from '../../platform/tx';
import { ID_TYPE, IntakeService, type SealedId, type SealedIds } from '../families/intake.service';
import { completeInvitationForDraft } from '../invitations/invitation-submit';
import { ConsentService } from '../messaging/consent.service';
import { PublicDb, type DraftWrite } from './public-db';
import type { HumanCheck } from './turnstile';

/** The non-login "Public application" system user (migration 0055): created_by of everything a submit writes. */
export const PUBLIC_APPLICATION_USER_ID = '00000000-0000-0000-0000-00000000b4b0';

/** What a draft row holds: the answers without any ID number, and the sealed ID numbers by member key. */
interface StoredDraft {
  answers: PublicDraft;
  _ids: SealedIds;
}

export type LoadedDraft = { state: 'ok'; answers: PublicDraft; lastSavedAt: string; formVersion: number | null } | { state: 'expired' | 'gone' } | { state: 'submitted'; submitKey: string | null; householdIds: string[] };

export interface SubmitResult {
  householdIds: string[];
  /** True when this answer came from an earlier request with the same submit key. */
  replay: boolean;
}

/** A refusal the controller maps to a bilingual body: `code` picks the text. */
export class DraftRefusal extends HttpException {
  constructor(status: number, public readonly code: string, public readonly extra: Record<string, unknown> = {}) {
    super({ code, ...extra }, status);
  }
}

const EXPIRY_DAYS = 7;
const stale = (lastSaved: Date): boolean => Date.now() - lastSaved.getTime() > EXPIRY_DAYS * 86400_000;

/**
 * The server-side drafts of the public form (design 5.7, 12.10). A draft is reachable only by its id (kept in an HttpOnly cookie).
 * ID numbers are sealed before the draft is written: the row holds ciphertext, the last four characters and a hash, never the number.
 * At submit the draft becomes an ordinary intake submission and goes through IntakeService as the "Public application" user.
 */
@Injectable()
export class DraftsService {
  constructor(
    @Inject(PublicDb) private readonly db: PublicDb,
    @Inject(ID_NUMBERS) private readonly ids: IdNumbers,
    @Inject(DB_TOKEN) private readonly apiDb: Kysely<DB>,
    @Inject(IntakeService) private readonly intake: IntakeService,
    @Inject(ConsentService) private readonly consent: ConsentService,
  ) {}

  async load(id: string, countryId: string): Promise<LoadedDraft> {
    const r = await this.db.draftGet(id, countryId);
    if (r.state !== 'ok') return r.state === 'submitted' ? r : { state: r.state };
    return { state: 'ok', answers: (r.payload as unknown as StoredDraft).answers ?? {}, lastSavedAt: r.lastSavedAt, formVersion: r.formVersion ?? null };
  }

  /**
   * Writes the answers (each save carries all of them). A null id starts a draft, which keeps `formVersion` (the version the page loaded,
   * checked by the caller); an existing draft keeps the version it started on. The version is never stored in the answers.
   */
  async save(id: string | null, countryId: string, body: PublicDraft): Promise<DraftWrite> {
    const { formVersion, ...input } = body;
    let previous: SealedIds = {};
    if (id) {
      const cur = await this.db.draftGet(id, countryId);
      if (cur.state !== 'ok') return cur.state === 'submitted' ? { state: 'submitted' } : { state: cur.state };
      previous = (cur.payload as unknown as StoredDraft)._ids ?? {};
    }
    const stored = await this.seal(input, previous);
    if (Buffer.byteLength(JSON.stringify(stored)) > PUBLIC_MAX_DRAFT_BYTES) throw new DraftRefusal(413, 'draft_too_large');
    return this.db.draftSave(id, countryId, stored as unknown as Record<string, unknown>, formVersion ?? null);
  }

  /** Seals each member's new ID number; an omitted one keeps the sealed value, an empty one clears it, a removed member loses it. */
  private async seal(input: PublicDraft, previous: SealedIds): Promise<StoredDraft> {
    const sealed: SealedIds = {};
    const members = [];
    for (const m of input.members ?? []) {
      const { idNumber, ...rest } = m;
      delete rest.idLast4; // never trust the client's last four: it is set from the sealed value
      const keep = previous[m.key];
      let entry: SealedId | undefined = keep;
      if (idNumber !== undefined) {
        if (idNumber.trim() === '') entry = undefined;
        else {
          try {
            canonicalIdNumber(idNumber);
          } catch {
            throw new DraftRefusal(422, 'invalid_id_number', { memberKey: m.key });
          }
          const personId = randomUUID();
          const s = await this.ids.seal(idNumber, `person:${personId}:${ID_TYPE}`);
          entry = { personId, enc: s.enc.toString('base64'), last4: s.last4, hmac: s.hmac.toString('base64') };
        }
      }
      if (entry) sealed[m.key] = entry;
      members.push({ ...rest, ...(entry ? { idLast4: entry.last4.toUpperCase() } : {}) });
    }
    return { answers: { ...input, ...(input.members ? { members } : {}) }, _ids: sealed };
  }

  /**
   * The idempotent submit. One transaction under an advisory lock on the draft: a second request with the same submit key (a double tap, a second
   * tab) waits, then reads the first one's result instead of making another household. Everything the intake service does for staff happens here
   * too, as the system user: sealing, units, assessments, review items. Duplicates are not refused: whoever decides the application sees them
   * in its decision panel (ReviewService.duplicates), and the family sees the same confirmation either way.
   */
  async submit(draftId: string, country: { id: string; phoneCode: string; familyEmailAllowed: boolean }, submitKey: string, verifyHuman: () => Promise<HumanCheck>): Promise<SubmitResult> {
    const ctx: RequestCtx = { userId: PUBLIC_APPLICATION_USER_ID, countryIds: [country.id], requestId: randomUUID() };
    return runInRequestTx(this.apiDb, ctx, async (tx) => {
      await sql`select pg_advisory_xact_lock(hashtextextended(${draftId}, 0))`.execute(tx);
      const row = (await sql<{ payload: StoredDraft; submit_key: string | null; submitted_at: Date | null; household_ids: string[]; last_saved_at: Date; form_version: number | null }>`
        select payload, submit_key, submitted_at, household_ids, last_saved_at, form_version from public_drafts
        where id = ${draftId}::uuid and country_id = ${country.id}::uuid`.execute(tx)).rows[0];
      if (!row) throw new DraftRefusal(410, 'draft_expired');
      if (row.submitted_at) {
        if (row.submit_key === submitKey) return { householdIds: row.household_ids, replay: true };
        throw new DraftRefusal(409, 'already_submitted');
      }
      if (stale(row.last_saved_at)) throw new DraftRefusal(410, 'draft_expired');

      const answers = PublicDraftSchema.parse(row.payload.answers ?? {});
      // the draft's own form version (a draft from before versions has none: today's form), even if a newer one was published since
      const resolved = row.form_version === null ? undefined : resolveForm(await formOverrides(tx, country.id, row.form_version), 'public');
      if (resolved && !country.familyEmailAllowed) resolved.email = { ...resolved.email!, required: false }; // the page does not ask it then
      const missing = draftProblems(answers, resolved);
      if (missing.length > 0) throw new DraftRefusal(422, 'application_incomplete', { fields: missing });
      const members = new Set((answers.members ?? []).map((m) => m.key));
      const sealed = Object.fromEntries(Object.entries(row.payload._ids ?? {}).filter(([k]) => members.has(k)));

      const shaped = toIntakeInput(answers, PUBLIC_WORDING_VERSION);
      const parsed = makeValidatedIntakeSchema(country.phoneCode, resolved, new Set(Object.keys(sealed))).safeParse(shaped);
      if (!parsed.success) {
        throw new UnprocessableEntityException({ code: 'application_invalid', fields: [...new Set(parsed.error.issues.map((i) => publicField(i.path)))] });
      }

      // The human check comes last of the cheap checks and under the draft's lock: a request that would be refused anyway (an incomplete
      // answer) or that is a repeat of one already sent never spends the single-use token, and a concurrent double tap waits here and then
      // answers from the first request's result instead of presenting the same token twice.
      const human = await verifyHuman();
      if (human === 'failed') throw new DraftRefusal(403, 'human_check_failed');
      if (human === 'unavailable') throw new DraftRefusal(503, 'human_check_unavailable');

      const { id } = await this.intake.createSealedDraft(tx, country.id, shaped, sealed);
      const { householdIds } = await this.intake.submit(ctx, country.id, id, true, { intakeSource: 'public_link', consentSource: 'public_form', deferReceived: true, formVersion: row.form_version });
      if (country.familyEmailAllowed) await this.recordEmailConsent(tx, householdIds, answers);
      await completeInvitationForDraft(tx, this.consent, draftId, householdIds);
      // the consent of the form, the email box and an invitation's carry-over is all in place now
      await this.intake.queueApplicationReceived(tx, householdIds);
      await sql`select app.public_draft_finish(${draftId}::uuid, ${submitKey}, ${householdIds}::uuid[])`.execute(tx);
      return { householdIds, replay: false };
    });
  }

  /** The email box: one event on the address, for the head, only when the box is ticked and the country allows family email. */
  private async recordEmailConsent(tx: Kysely<DB>, householdIds: string[], a: PublicDraft): Promise<void> {
    const email = a.email?.trim();
    if (a.emailOptIn !== true || !email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return;
    const head = (await sql<{ id: string }>`
      select id from persons where household_id = any (${householdIds}::uuid[]) and role_in_household = 'head' order by created_at, id limit 1`.execute(tx)).rows[0];
    if (!head) return;
    await this.consent.record(tx, {
      personId: head.id, contact: { email }, status: 'granted', purposes: ['application_updates', 'digital_id', 'assistance_notifications', 'distribution_reminders'],
      channels: ['email'], source: 'public_form', wordingVersion: PUBLIC_WORDING_VERSION, recordedBy: PUBLIC_APPLICATION_USER_ID, consentedOn: new Date().toISOString().slice(0, 10),
    });
  }
}

/** A published or archived version's overrides ({} when it is not there: it was checked when the draft started). */
async function formOverrides(tx: Kysely<DB>, countryId: string, version: number): Promise<FormOverrides> {
  const r = await sql<{ overrides: FormOverrides }>`
    select overrides from form_versions where country_id = ${countryId}::uuid and version = ${version} and status in ('published', 'archived')`.execute(tx);
  return r.rows[0]?.overrides ?? {};
}

/** An intake path as the page's field name: `units.0.members.2.dob` is the third member's date of birth. */
function publicField(path: ReadonlyArray<string | number>): string {
  if (path[0] === 'units' && path[2] === 'members' && typeof path[3] === 'number') {
    const field = String(path[4] ?? '');
    if (field === 'phone') return 'phone';
    if (field === 'nameArParts' || field === 'nameEnParts') return `members.${path[3]}.nameParts.${path[5] ?? 'first'}`;
    return `members.${path[3]}.${{ nameAr: 'nameParts.first', nameEn: 'nameParts.first', roleInHousehold: 'role' }[field] ?? field}`.replace(/\.$/, '');
  }
  if (path[0] === 'units') return 'members';
  if (path[0] === 'address') return String(path[1] ?? 'governorate');
  if (path[0] === 'fatherDetails') return 'otherParentStatus';
  if (path[0] === 'consent') return 'privacyAccepted';
  return String(path[0] ?? 'application');
}
