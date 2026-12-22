import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import {
  ageOn,
  makeValidatedIntakeSchema,
  resolveForm,
  roleInUnit,
  splitFamilyUnits,
  unitFamilyType,
  type IntakeInput,
  type ConsentSource,
  type FormOverrides,
  type IntakeMessagingConsent,
  type PlannedUnit,
  type UnitMember,
} from '@bms/shared';
import type { DB } from '../../platform/db';
import { ID_NUMBERS, canonicalIdNumber, type IdNumbers } from '../../platform/id-number';
import { WakalahService } from '../zakat/wakalah.service';
import { ConsentService } from '../messaging/consent.service';
import { OutboxService } from '../messaging/outbox.service';
import { ZakatService } from '../zakat/zakat.service';
import { withTx, type RequestCtx } from '../../platform/tx';
import { retagHousehold } from './tagging';
import { HomeMatchesService } from './home-matches.service';
import { openReviewItem } from './review-items';
import { holdsMedical } from './documents.service';

export const ID_TYPE = 'national_id';
const MAX_MATCHES = 20;
/** What the intake messaging boxes grant: every operational purpose except `invitation` (an invitation is sent before registration, under its own consent). */
const INTAKE_CONSENT_PURPOSES = ['application_updates', 'digital_id', 'assistance_notifications', 'distribution_reminders'] as const;

/** An ID number sealed at draft-save time; the plain value is never stored. Kept in payload._ids by member key. */
export interface SealedId {
  personId: string;
  enc: string; // base64
  last4: string;
  hmac: string; // base64
}
export type SealedIds = Record<string, SealedId>;

/** What a submit differs in when it is not a staff entry: the household's source and the source its consent events name. */
export interface SubmitOptions {
  intakeSource?: 'public_link' | 'invitation';
  consentSource?: ConsentSource;
  /** The caller records more consent after this submit (an invitation's carry-over, the public email box) and queues "application received" itself, once that is in place. */
  deferReceived?: boolean;
  /** The form version the answers were given in (null or omitted: none, today's form). Its required flags apply, and each household records it. */
  formVersion?: number | null;
}

export type DuplicateMatch = { householdId: string; refCode: string | null; personName: string; matchedOn: 'id' | 'phone' | 'name_dob' };

/** What submit created, by form key, for the services that attach to it after the units exist (assessments, wakalah, review items). */
export interface CreatedIntake {
  input: IntakeInput;
  units: Array<{ planned: PlannedUnit; householdId: string }>;
  /** member key -> person id */
  personIds: Map<string, string>;
}

class PossibleDuplicateError extends ConflictException {
  constructor(matches: DuplicateMatch[]) {
    super({ error: 'possible_duplicate', matches });
  }
}

/** Removes every `idNumber` key at any depth. */
function stripIdNumbers(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(stripIdNumbers);
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([k]) => k !== 'idNumber').map(([k, x]) => [k, stripIdNumbers(x)]));
  }
  return v;
}

@Injectable()
export class IntakeService {
  constructor(
    @Inject(ID_NUMBERS) private readonly ids: IdNumbers,
    @Inject(ZakatService) private readonly zakat: ZakatService,
    @Inject(WakalahService) private readonly wakalah: WakalahService,
    @Inject(HomeMatchesService) private readonly homeMatches: HomeMatchesService,
    @Inject(ConsentService) private readonly consent: ConsentService,
    @Inject(OutboxService) private readonly outbox: OutboxService,
  ) {}

  async createDraft(ctx: RequestCtx, countryId: string, payload: Record<string, unknown> = {}): Promise<{ id: string }> {
    const stored = await this.storable(payload, {}, holdsMedical(ctx, countryId));
    return withTx(ctx, async (tx) => {
      const rows = await sql<{ id: string }>`
        insert into intake_submissions (country_id, status, payload) values (${countryId}::uuid, 'draft', ${JSON.stringify(stored)}::jsonb)
        returning id`.execute(tx);
      return { id: rows.rows[0]!.id };
    });
  }

  async saveDraft(ctx: RequestCtx, countryId: string, id: string, payload: Record<string, unknown>): Promise<{ id: string }> {
    return withTx(ctx, async (tx) => {
      const draft = await this.lockDraft(tx, ctx, countryId, id);
      if (draft.status !== 'draft') throw new ConflictException({ error: 'already_submitted' });
      const stored = await this.storable(payload, (draft.payload._ids ?? {}) as SealedIds, holdsMedical(ctx, countryId));
      await sql`update intake_submissions set payload = ${JSON.stringify(stored)}::jsonb, updated_at = now() where id = ${id}::uuid`.execute(tx);
      return { id };
    });
  }

  /** The published form version of a country (version null and no overrides when none is published). */
  async publishedForm(ctx: RequestCtx, countryId: string): Promise<{ version: number | null; overrides: FormOverrides }> {
    return withTx(ctx, async (tx) => {
      const r = await sql<{ version: number; overrides: FormOverrides }>`
        select version, overrides from form_versions where country_id = ${countryId}::uuid and status = 'published'`.execute(tx);
      return r.rows[0] ?? { version: null, overrides: {} };
    });
  }

  /** A published or archived form version of this country; anything else is refused (400 form_version_unknown). */
  private async formOverrides(tx: Kysely<DB>, countryId: string, version: number): Promise<FormOverrides> {
    const r = await sql<{ overrides: FormOverrides }>`
      select overrides from form_versions where country_id = ${countryId}::uuid and version = ${version} and status in ('published', 'archived')`.execute(tx);
    if (!r.rows[0]) {
      throw new BadRequestException({
        error: 'form_version_unknown', version,
        message: `Form version ${version} does not exist for this location. Reload the page to load the current form, then submit again.`,
      });
    }
    return r.rows[0].overrides;
  }

  /**
   * An intake draft whose ID numbers are already sealed (the public form seals each one when its own draft is saved), inside the caller's
   * transaction. `payload` is the intake shape without ID numbers; `sealed` rides beside it as `_ids`, as in a staff draft.
   */
  async createSealedDraft(tx: Kysely<DB>, countryId: string, payload: Record<string, unknown>, sealed: SealedIds): Promise<{ id: string }> {
    const rows = await sql<{ id: string }>`
      insert into intake_submissions (country_id, status, payload) values (${countryId}::uuid, 'draft', ${JSON.stringify({ ...payload, _ids: sealed })}::jsonb)
      returning id`.execute(tx);
    return { id: rows.rows[0]!.id };
  }

  async submit(ctx: RequestCtx, countryId: string, id: string, confirmDuplicates: boolean, opts: SubmitOptions = {}): Promise<{ householdIds: string[] }> {
    return withTx(ctx, async (tx) => {
      const draft = await this.lockDraft(tx, ctx, countryId, id);
      if (draft.status !== 'draft') throw new ConflictException({ error: 'already_submitted' });
      const { _ids, ...rest } = draft.payload;
      const sealed = (_ids ?? {}) as SealedIds;

      const phone = await sql<{ phone_code: string }>`select phone_code from countries where id = ${countryId}::uuid`.execute(tx);
      const formVersion = opts.formVersion ?? null;
      const resolved = formVersion === null ? undefined : resolveForm(await this.formOverrides(tx, countryId, formVersion), opts.intakeSource ? 'public' : 'staff');
      const input = makeValidatedIntakeSchema(phone.rows[0]?.phone_code, resolved, new Set(Object.keys(sealed))).parse(rest);

      const unticked = input.consent.perPerson.filter((c) => !c.agreed).map((c) => c.personKey);
      if (unticked.length > 0) throw new UnprocessableEntityException({ error: 'consent_missing', personKeys: unticked });

      const planned = splitFamilyUnits(input);
      if (!confirmDuplicates) {
        const matches = await this.findDuplicates(tx, countryId, input, sealed);
        if (matches.length > 0) throw new PossibleDuplicateError(matches);
      }

      const created = await this.createUnits(tx, countryId, ctx.userId, input, planned, sealed, opts);
      await this.afterUnitsCreated(tx, ctx, countryId, created);
      await this.recordMedical(tx, ctx, countryId, created);
      // possible same home: the new households against the others of the country (Phase 5b Task 7)
      await this.homeMatches.checkHouseholds(tx, countryId, created.units.map((u) => u.householdId));

      const householdIds = created.units.map((u) => u.householdId);
      for (const h of householdIds) await retagHousehold(tx, ctx, h);
      if (!opts.deferReceived) await this.queueApplicationReceived(tx, householdIds);
      // RF4: the medical answers now live in medical_needs (behind app.can_medical); the submission keeps no copy.
      await sql`
        update intake_submissions set status = 'submitted', submitted_at = now(), updated_at = now(), household_ids = ${householdIds}::uuid[],
               payload = payload - 'medical'
        where id = ${id}::uuid`.execute(tx);
      return { householdIds };
    });
  }

  /**
   * "Application received" (design 5.2) to the head of each new household, when the head has agreed to updates on a phone channel
   * (the message itself picks WhatsApp, then SMS, and the worker checks consent again at send time). A head with no consent gets no row:
   * the application is not a reason to message someone who did not agree. One key per household, so a replay queues nothing twice.
   */
  async queueApplicationReceived(tx: Kysely<DB>, householdIds: string[]): Promise<void> {
    for (const householdId of householdIds) {
      const head = (await sql<{ id: string }>`
        select p.id from persons p
        where p.household_id = ${householdId}::uuid and p.role_in_household = 'head' and not p.deceased
          and exists (select 1 from current_messaging_consent c where c.person_id = p.id and c.purpose = 'application_updates' and c.status = 'granted'
                        and c.channel in ('whatsapp', 'sms') and c.contact_key like 'p:%')
        order by p.id::text limit 1`.execute(tx)).rows[0];
      if (!head) continue;
      await this.outbox.queueHouseholdMessage(tx, { purpose: 'application_received', householdId, personId: head.id, idempotencyKey: `application_received:${householdId}`, trigger: householdId });
    }
  }

  /**
   * Seam for the tasks that hang more records on a submitted intake. Each runs inside the submit transaction
   * after the households and persons exist:
   *  - Task 9 (done below): a zakat assessment of kind 'intake' for every person
   *  - Task 10 (done below): the wakalah each person gave, per person; a minor's is signed by the unit head with on_behalf_of_minor
   *  - Task 13 (done below): review items (`application` per unit, `safeguarding_visit` for nonkin, `missing_documents` when a required document is marked missing)
   */
  private async afterUnitsCreated(tx: Kysely<DB>, ctx: RequestCtx, countryId: string, created: CreatedIntake): Promise<void> {
    await this.assessEveryone(tx, ctx, created);
    await this.recordWakalah(tx, ctx, countryId, created);
    await this.openReviews(tx, countryId, created);
  }

  /**
   * One `application` item per unit, a `safeguarding_visit` item for a non-related caretaker unit, and a `missing_documents` item for each unit
   * whose members have a required document marked missing (the document rows are written as 'missing' slots, general types only).
   */
  private async openReviews(tx: Kysely<DB>, countryId: string, created: CreatedIntake): Promise<void> {
    const missing = created.input.missingDocuments;
    const unitOf = new Map(created.units.flatMap((u) => u.planned.members.map((m) => [m.key, u.householdId] as const)));
    const withMissing = new Set<string>();
    for (const d of missing) {
      const type = await sql<{ id: string; area: string }>`select id, area from document_types where id = ${d.documentTypeId}::uuid and active`.execute(tx);
      if (type.rows[0]?.area !== 'general') throw new UnprocessableEntityException({ error: 'invalid_document_type', personKey: d.personKey });
      const householdId = unitOf.get(d.personKey)!;
      await sql`
        insert into documents (country_id, household_id, person_id, document_type_id, area, status, missing_reason)
        values (${countryId}::uuid, ${householdId}::uuid, ${created.personIds.get(d.personKey)!}::uuid, ${d.documentTypeId}::uuid, 'general', 'missing', ${d.reason})
        on conflict do nothing`.execute(tx);
      withMissing.add(householdId);
    }
    for (const u of created.units) {
      const refs = { countryId, householdId: u.householdId };
      await openReviewItem(tx, 'application', refs);
      if (unitFamilyType(u.planned, created.input.familyType) === 'nonkin') await openReviewItem(tx, 'safeguarding_visit', refs);
      if (withMissing.has(u.householdId)) await openReviewItem(tx, 'missing_documents', refs);
    }
  }

  /** The intake Medical section becomes one medical_needs row per person (RLS also requires app.can_medical for the insert). */
  private async recordMedical(tx: Kysely<DB>, ctx: RequestCtx, countryId: string, created: CreatedIntake): Promise<void> {
    const entries = created.input.medical?.persons ?? [];
    if (entries.length === 0) return;
    if (!holdsMedical(ctx, countryId)) throw new ForbiddenException({ error: 'medical_forbidden' });
    for (const m of entries) {
      const personId = created.personIds.get(m.personKey)!;
      const conditions = m.condition ? [m.condition] : [];
      await sql`
        insert into medical_needs (country_id, person_id, conditions, urgency, evacuated, evacuated_on)
        values (${countryId}::uuid, ${personId}::uuid, ${conditions}::text[], ${m.urgency}, ${m.evacuated === true}, ${m.evacuated === true ? m.evacuatedOn ?? null : null}::date)
        on conflict (person_id) do update set conditions = excluded.conditions, urgency = excluded.urgency,
          evacuated = excluded.evacuated, evacuated_on = excluded.evacuated_on`.execute(tx);
    }
  }

  /** One row per person whose consent entry carries a wakalah; the unit head signs for the minors of the unit. */
  private async recordWakalah(tx: Kysely<DB>, ctx: RequestCtx, countryId: string, created: CreatedIntake): Promise<void> {
    const today = new Date();
    const given = new Map(created.input.consent.perPerson.flatMap((c) => (c.agreed && c.wakalah ? [[c.personKey, c.wakalah] as const] : [])));
    for (const u of created.units) {
      const headId = created.personIds.get(u.planned.headKey)!;
      for (const m of u.planned.members) {
        const terms = given.get(m.key);
        if (!terms) continue;
        const personId = created.personIds.get(m.key)!;
        const minor = ageOn(m.dob, today) < 18 && m.key !== u.planned.headKey;
        await this.wakalah.record(tx, ctx, {
          ...terms,
          countryId,
          personId,
          signedByPersonId: minor ? headId : personId,
          onBehalfOfMinor: minor,
          wordingVersion: created.input.consent.wakalahWordingVersion,
        });
      }
    }
  }

  /** Adults first so each child can follow a guardian who already has a determination. */
  private async assessEveryone(tx: Kysely<DB>, ctx: RequestCtx, created: CreatedIntake): Promise<void> {
    const today = new Date();
    const entries = created.units.flatMap((u) =>
      u.planned.members.map((m) => {
        const role = roleInUnit(u.planned, m);
        return { m, personId: created.personIds.get(m.key)!, child: (role === 'child' || role === 'other_child') && ageOn(m.dob, today) < 18 };
      }),
    );
    for (const e of [...entries.filter((x) => !x.child), ...entries.filter((x) => x.child)]) {
      await this.zakat.assess(tx, ctx, e.personId, { muslim: e.m.muslim, sayyid: e.m.sayyid, wealth: e.m.wealth ?? null }, 'intake');
    }
  }

  private async lockDraft(tx: Kysely<DB>, ctx: RequestCtx, countryId: string, id: string) {
    const r = await sql<{ status: 'draft' | 'submitted'; payload: Record<string, unknown> }>`
      select status, payload from intake_submissions
      where id = ${id}::uuid and country_id = ${countryId}::uuid and created_by = ${ctx.userId}::uuid
      for update`.execute(tx);
    if (!r.rows[0]) throw new NotFoundException('draft not found');
    return r.rows[0];
  }

  /** Seals each member's ID number and drops every plain `idNumber`, so the draft never holds one. */
  private async storable(payload: Record<string, unknown>, previous: SealedIds = {}, medicalOk = false): Promise<Record<string, unknown>> {
    const rest = { ...payload };
    delete rest._ids; // never trust a client-supplied sidecar
    if (rest.consent && typeof rest.consent === 'object') {
      const consent = { ...(rest.consent as Record<string, unknown>) };
      delete consent.wakalahDeferred; // only the public form defers the wakalah, and it does not come through here
      rest.consent = consent;
    }
    if (!medicalOk) delete rest.medical; // RF4: medical answers are kept only for a caller holding `medical`
    const sealed: SealedIds = {};
    const units = Array.isArray(rest.units) ? rest.units : [];
    const present = new Set<string>();
    const cleared = new Set<string>();
    for (const u of units as Array<{ members?: unknown }>) {
      for (const m of Array.isArray(u?.members) ? (u.members as Array<Record<string, unknown>>) : []) {
        if (typeof m?.key !== 'string') continue;
        present.add(m.key);
        if (!('idNumber' in m) || m.idNumber === undefined) continue; // omitted: keep the sealed one
        if (m.idNumber === null || (typeof m.idNumber === 'string' && m.idNumber.trim() === '')) {
          cleared.add(m.key); // '' clears it
          continue;
        }
        try {
          if (typeof m.idNumber !== 'string') throw new Error('not a string');
          canonicalIdNumber(m.idNumber);
        } catch {
          throw new UnprocessableEntityException({ error: 'invalid_id_number', memberKey: m.key });
        }
        const personId = randomUUID();
        const s = await this.ids.seal(m.idNumber as string, `person:${personId}:${ID_TYPE}`);
        sealed[m.key] = { personId, enc: s.enc.toString('base64'), last4: s.last4, hmac: s.hmac.toString('base64') };
      }
    }
    // A member still on the form that sent no idNumber keeps its sealed one; removed members lose theirs.
    for (const [k, v] of Object.entries(previous)) if (present.has(k) && !cleared.has(k) && !sealed[k]) sealed[k] = v;
    return { ...(stripIdNumbers(rest) as Record<string, unknown>), _ids: sealed };
  }

  private async findDuplicates(tx: Kysely<DB>, countryId: string, input: IntakeInput, sealed: SealedIds): Promise<DuplicateMatch[]> {
    // id_hmac matches across every country in the session scope (RLS bounds the rows to the user's countries);
    // phone and name+dob stay within the submit country.
    const members = input.units.flatMap((u) => u.members);
    const hmacs = members.flatMap((m) => (sealed[m.key] ? [Buffer.from(sealed[m.key]!.hmac, 'base64').toString('hex')] : []));
    const phones = members.flatMap((m) => (m.phone ? [m.phone] : []));
    const namesAr = members.map((m) => m.nameAr ?? '');
    const namesEn = members.map((m) => m.nameEn ?? '');
    const dobs = members.map((m) => m.dob);

    const rows = await sql<{ household_id: string; ref_code: string | null; person_name: string; matched_on: DuplicateMatch['matchedOn'] }>`
      select household_id, ref_code, person_name, matched_on from (
        select p.household_id, h.ref_code, coalesce(p.name_ar, p.name_en) as person_name, 'id' as matched_on, 1 as rank, p.created_at, p.id
        from persons p join households h on h.id = p.household_id
        where p.id_hmac = any (select decode(x, 'hex') from unnest(${hmacs}::text[]) as x)
        union all
        select p.household_id, h.ref_code, coalesce(p.name_ar, p.name_en), 'phone', 2, p.created_at, p.id
        from persons p join households h on h.id = p.household_id
          join person_contacts c on c.person_id = p.id join phone_numbers n on n.id = c.phone_number_id
        where p.country_id = ${countryId}::uuid and n.e164 = any (${phones}::text[])
        union all
        select p.household_id, h.ref_code, coalesce(p.name_ar, p.name_en), 'name_dob', 3, p.created_at, p.id
        from persons p join households h on h.id = p.household_id
          -- each normalized name exactly, against either column (as the import does): an Arabic-only or English-only member
          -- matches a bilingual person, which the combined name_search never did (RF1)
          join (select nullif(app.normalize_name(u.ar), '') as ar, nullif(app.normalize_name(u.en), '') as en, u.dob
                from unnest(${namesAr}::text[], ${namesEn}::text[], ${dobs}::date[]) as u (ar, en, dob)) q
            on p.dob = q.dob
           and (q.ar in (app.normalize_name(p.name_ar), app.normalize_name(p.name_en))
                or q.en in (app.normalize_name(p.name_ar), app.normalize_name(p.name_en)))
        where p.country_id = ${countryId}::uuid
      ) m order by rank, created_at, id`.execute(tx);

    const seen = new Set<string>();
    const out: DuplicateMatch[] = [];
    for (const r of rows.rows) {
      const k = `${r.household_id}:${r.person_name}:${r.matched_on}`;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({ householdId: r.household_id, refCode: r.ref_code, personName: r.person_name, matchedOn: r.matched_on });
      if (out.length >= MAX_MATCHES) break;
    }
    return out;
  }

  private async createUnits(
    tx: Kysely<DB>,
    countryId: string,
    userId: string,
    input: IntakeInput,
    planned: PlannedUnit[],
    sealed: SealedIds,
    opts: SubmitOptions,
  ): Promise<CreatedIntake> {
    const schooling = new Map(input.children.map((c) => [c.personKey, c.schooling]));
    const personIds = new Map<string, string>();
    const units: CreatedIntake['units'] = [];

    for (const unit of planned) {
      const h = await sql<{ id: string }>`
        insert into households (country_id, status, family_type, intake_source, preferred_language, case_worker_id, address, housing, form_version)
        values (${countryId}::uuid, 'pending_review', ${unitFamilyType(unit, input.familyType)}, ${opts.intakeSource ?? 'staff'}, ${input.preferredLanguage}, ${userId}::uuid,
                ${JSON.stringify(input.address)}::jsonb, ${JSON.stringify({ type: input.housing })}::jsonb, ${opts.formVersion ?? null}::int)
        returning id`.execute(tx);
      const householdId = h.rows[0]!.id;
      units.push({ planned: unit, householdId });

      for (const m of unit.members) {
        const s = sealed[m.key];
        const personId = s?.personId ?? randomUUID();
        personIds.set(m.key, personId);
        const consent = input.consent.perPerson.find((c) => c.personKey === m.key);
        const details = {
          ...(m.relationToHead ? { relationToHead: m.relationToHead } : {}),
          ...(schooling.get(m.key) ? { schooling: schooling.get(m.key) } : {}),
          consent: { agreed: consent?.agreed === true, privacyNoticeVersion: input.consent.privacyNoticeVersion, wakalahWordingVersion: input.consent.wakalahWordingVersion },
        };
        await sql`
          insert into persons (id, country_id, household_id, role_in_household, name_ar, name_en, dob, gender, marital_status, id_number_enc, id_last4, id_hmac, details)
          values (${personId}::uuid, ${countryId}::uuid, ${householdId}::uuid, ${roleInUnit(unit, m)}, ${m.nameAr ?? null}, ${m.nameEn ?? null}, ${m.dob}::date, ${m.gender},
                  ${m.maritalStatus ?? null}, ${s ? Buffer.from(s.enc, 'base64') : null}, ${s?.last4 ?? null}, ${s ? Buffer.from(s.hmac, 'base64') : null}, ${JSON.stringify(details)}::jsonb)`.execute(tx);
        if (m.phone) {
          const phoneId = await this.addContact(tx, countryId, personId, m.phone, details.consent);
          // a person whose own consent is not ticked records no messaging consent, whatever their boxes say
          if (consent?.agreed === true) await this.recordMessagingConsent(tx, userId, personId, phoneId, consent.messaging, opts.consentSource ?? 'staff_intake');
        }
      }
    }

    const main = units[0]!;
    for (const u of units.slice(1)) {
      await sql`
        insert into household_links (country_id, household_id, linked_household_id, reason)
        values (${countryId}::uuid, ${u.householdId}::uuid, ${main.householdId}::uuid, ${u.planned.linkReason})`.execute(tx);
    }
    for (const u of units) await this.addRelations(tx, countryId, input, u.planned, personIds);

    if (input.caseWorkerNotes) {
      await sql`insert into case_notes (country_id, household_id, body) values (${countryId}::uuid, ${main.householdId}::uuid, ${input.caseWorkerNotes})`.execute(tx);
    }
    return { input, units, personIds };
  }

  private async addContact(tx: Kysely<DB>, countryId: string, personId: string, e164: string, consent: object): Promise<string> {
    await sql`insert into phone_numbers (e164) values (${e164}) on conflict (e164) do nothing`.execute(tx);
    const r = await sql<{ phone_number_id: string }>`
      insert into person_contacts (country_id, person_id, phone_number_id, contact_role, consent)
      select ${countryId}::uuid, ${personId}::uuid, id, 'own', ${JSON.stringify(consent)}::jsonb from phone_numbers where e164 = ${e164}
      returning phone_number_id`.execute(tx);
    return r.rows[0]!.phone_number_id;
  }

  /**
   * The ticked WhatsApp and SMS boxes become one `staff_intake` grant on the person's own phone. An unticked box writes nothing (it is not a
   * withdrawal). The email box has no contact point to attach to at intake (members have a phone only), so it records nothing here.
   */
  private async recordMessagingConsent(tx: Kysely<DB>, userId: string, personId: string, phoneId: string, m: IntakeMessagingConsent | undefined, source: ConsentSource): Promise<void> {
    const channels = (['whatsapp', 'sms'] as const).filter((c) => m?.[c]);
    if (channels.length === 0) return;
    await this.consent.record(tx, {
      personId, contact: { phoneNumberId: phoneId }, status: 'granted', purposes: [...INTAKE_CONSENT_PURPOSES], channels, source,
      wordingVersion: m?.wordingVersion ?? null, recordedBy: userId, consentedOn: new Date().toISOString().slice(0, 10),
    });
  }

  /** Parent and guardian relations of each child in the unit; a parent who is not in the form is a row with status only. */
  private async addRelations(tx: Kysely<DB>, countryId: string, input: IntakeInput, unit: PlannedUnit, personIds: Map<string, string>): Promise<void> {
    const byKey = new Map(unit.members.map((m) => [m.key, m]));
    const head = byKey.get(unit.headKey)!;
    const spouse = unit.members.find((m) => m.key !== head.key && roleInUnit(unit, m) === 'spouse');
    const kids = unit.members.filter((m) => {
      const r = roleInUnit(unit, m);
      return r === 'child' || r === 'other_child';
    });
    const add = (personKey: string, relation: 'father' | 'mother' | 'guardian', related: UnitMember | null, status: string | null, details?: object) =>
      sql`
        insert into person_relations (country_id, person_id, related_person_id, relation, status, details)
        values (${countryId}::uuid, ${personIds.get(personKey)}::uuid, ${related ? personIds.get(related.key)! : null}::uuid, ${relation}, ${status}, ${details ? JSON.stringify(details) : null}::jsonb)`.execute(tx);
    const parentRelation = (m: UnitMember) => (m.gender === 'male' ? 'father' : 'mother') as 'father' | 'mother';
    const caretaker = unit.kind === 'main' ? input.caretaker : undefined;

    for (const kid of kids) {
      if (caretaker) {
        await add(kid.key, 'guardian', head, null, { relationship: caretaker.relationship ?? null, related: caretaker.related });
        await add(kid.key, 'father', null, caretaker.fatherStatus?.status ?? null, caretaker.fatherStatus?.explanation ? { explanation: caretaker.fatherStatus.explanation } : undefined);
        await add(kid.key, 'mother', null, caretaker.motherStatus?.status ?? null, caretaker.motherStatus?.explanation ? { explanation: caretaker.motherStatus.explanation } : undefined);
      } else if (roleInUnit(unit, kid) === 'other_child') {
        await add(kid.key, 'guardian', head, null);
      } else {
        await add(kid.key, parentRelation(head), head, null);
        if (spouse && parentRelation(spouse) !== parentRelation(head)) await add(kid.key, parentRelation(spouse), spouse, null);
        else if (unit.kind === 'main' && input.fatherDetails?.status) {
          const other = parentRelation(head) === 'mother' ? 'father' : 'mother';
          const d = input.fatherDetails;
          await add(kid.key, other, null, d.status!.status, { ...(d.sayyid ? { sayyid: d.sayyid } : {}), ...(d.status!.explanation ? { explanation: d.status!.explanation } : {}) });
        }
      }
    }
  }
}
