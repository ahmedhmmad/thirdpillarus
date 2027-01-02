import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { sql, type Kysely, type RawBuilder } from 'kysely';
import {
  AID_KIND_MAP, EVENT_FLAGS, Money, toUsdMinor, type AidKind,
  type AssistanceCheckQuery, type AssistanceMethod, type AssistanceType, type CurrencyCode, type EventFlag, type Fund, type FundingSource,
  type LogAssistanceInput, type ReviewReason,
} from '@bms/shared';
import type { DB } from '../../platform/db';
import { withTx, type RequestCtx } from '../../platform/tx';
import { clockGap, OFFLINE_CONFLICT_REASON } from '../distributions/offline-policy';
import { FieldError } from '../field/field.errors';
import { RatesService } from '../rates/rates.service';
import { checkEvent, type PreviousEvent, type ZakatCheck } from './assistance.checks';
import { LedgerService } from './ledger.service';
import { assertUsdAllowed } from '../reference/usd-allowed';
import { MoneyCheckError, mapLedgerError } from './money.errors';

/** The item of a distribution, as a collection pays it (one assistance event per item). */
export interface DistributionItemView {
  id: string;
  kind: AidKind;
  money: { amount: string; currency: CurrencyCode };
  item: string | null;
  quantity: number | null;
}

/** Amounts are decimal strings in the currency's digits (Money.toString); usdAmount is USD, null while pending a rate. */
export interface AssistanceEventView {
  id: string;
  personId: string;
  collectedByPersonId: string;
  programId: string;
  type: AssistanceType;
  typeOther: string | null;
  method: AssistanceMethod;
  item: string | null;
  quantity: number | null;
  amount: string;
  currency: CurrencyCode;
  usdAmount: string | null;
  fund: Fund;
  fundingSource: FundingSource;
  eventDate: string;
  status: 'recorded' | 'reversed';
  flags: EventFlag[];
  reversesEventId: string | null;
  /** The held-trust spend journal; null for pool events. */
  journalId: string | null;
  createdBy: string;
  createdAt: string;
}

/** Aid logged on a phone without internet, as the field sync hands it in. The aid was already given. */
export interface FieldAid {
  id: string;
  deviceId: string;
  distributionId: string;
  recipientId: string;
  deviceTime?: string;
  /** The sync's own reasons for review: a revoked phone, a deactivated staff member, a locked country. */
  review: ReviewReason[];
}

export interface AssistanceCheckView {
  zakat: ZakatCheck;
  /** null: no currency asked, or no confirmed rate on or before the date (the event would save as pending_rate). */
  rate: { usdPerUnit: string; stale: boolean } | null;
  duplicate: PreviousEvent | null;
  /** The other hard checks that would refuse saving (the zakat ones are in `zakat`). */
  blocking: string[];
}

/** A rate more than this many days before the event date is stale (the RatesService.rateFor rule). */
const STALE_DAYS = 3;
const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);
const ZAKAT_CODES: ReadonlySet<string> = new Set(['not_eligible', 'no_wakalah', 'wakalah_scope']);

const MESSAGES: Record<string, string> = {
  future_date: 'the event date is after today',
  person_household: 'the collector is not in the same household',
  program_country: 'the program does not run in this country',
  not_enrolled: 'the household is not enrolled in this program',
  not_eligible: 'the person is not eligible for zakat on the event date',
  no_wakalah: 'no wakalah was in force on the event date',
  wakalah_scope: 'no wakalah in force on the event date covers this type and method',
  proof_document: 'the proof document is not an assistance document of this household',
};

/** An event row as `eventCols` reads it. */
export interface EventRow {
  id: string; person_id: string; collected_by_person_id: string; program_id: string; type: AssistanceType; type_other: string | null;
  method: AssistanceMethod; item: string | null; quantity: number | null; amount_minor: string; currency: CurrencyCode;
  usd_amount_minor: string | null; fund: Fund; funding_source: FundingSource; event_date: string; status: 'recorded' | 'reversed';
  flag_pending_rate: boolean; flag_needs_review: boolean; flag_duplicate: boolean; reverses_event_id: string | null;
  journal_id: string | null; created_by: string; created_at: Date;
}

/** Every column an event view needs, for a query over assistance_events aliased `e`. */
export const eventCols = sql`
  e.id, e.person_id, e.collected_by_person_id, e.program_id, e.type, e.type_other, e.method, e.item, e.quantity,
  e.amount_minor::text as amount_minor, trim(e.currency) as currency, e.usd_amount_minor::text as usd_amount_minor, e.fund,
  e.funding_source, to_char(e.event_date, 'YYYY-MM-DD') as event_date, e.status, e.flag_pending_rate, e.flag_needs_review,
  e.flag_duplicate, e.reverses_event_id, e.created_by, e.created_at,
  (select j.id from ledger_journals j where j.event_id = e.id and j.kind = 'spend' order by j.created_at limit 1) as journal_id`;

export function toEventView(e: EventRow): AssistanceEventView {
  const set: Record<EventFlag, boolean> = { pending_rate: e.flag_pending_rate, needs_review: e.flag_needs_review, duplicate: e.flag_duplicate };
  return {
    id: e.id, personId: e.person_id, collectedByPersonId: e.collected_by_person_id, programId: e.program_id, type: e.type,
    typeOther: e.type_other, method: e.method, item: e.item, quantity: e.quantity,
    amount: Money.fromMinor(BigInt(e.amount_minor), e.currency).toString(), currency: e.currency,
    usdAmount: e.usd_amount_minor === null ? null : Money.fromMinor(BigInt(e.usd_amount_minor), 'USD').toString(),
    fund: e.fund, fundingSource: e.funding_source, eventDate: e.event_date, status: e.status,
    flags: EVENT_FLAGS.filter((f) => set[f]), reversesEventId: e.reverses_event_id, journalId: e.journal_id,
    createdBy: e.created_by, createdAt: e.created_at.toISOString(),
  };
}

/** One line of the dashboard's recent assistance events: display names only, amounts as strings. */
export interface RecentEventRow {
  date: string;
  name: string;
  program: string;
  countryCode: string;
  amount: { amount: string; currency: CurrencyCode };
  usd?: string;
  by: string;
}

@Injectable()
export class AssistanceService {
  constructor(
    @Inject(RatesService) private readonly rates: RatesService,
    @Inject(LedgerService) private readonly ledger: LedgerService,
  ) {}

  /**
   * Logs one event in one transaction: hard checks (422), the duplicate warning (409 unless a reason is given), the USD
   * value from the latest confirmed rate on or before the date (or pending_rate), and for held trust the spend journal
   * held -X / zakat_paid_out +X in the event currency. The caller has checked the fund permission.
   *
   * With `field` (aid already given, sent by a phone) a failed check does not refuse: the event is saved and waits in Needs
   * review with the codes of the checks, and a likely repeat gets the duplicate flag (spec section 5). Only a person or program
   * that is not on that list, or the same id with other content, is refused.
   */
  log(ctx: RequestCtx, countryId: string, input: LogAssistanceInput): Promise<AssistanceEventView>;
  log(ctx: RequestCtx, countryId: string, input: LogAssistanceInput, field: FieldAid): Promise<AssistanceEventView & { replayed: boolean; clockGap: boolean }>;
  async log(ctx: RequestCtx, countryId: string, input: LogAssistanceInput, field?: FieldAid): Promise<AssistanceEventView & { replayed?: boolean; clockGap?: boolean }> {
    const money = Money.parse(input.money.amount, input.money.currency);
    try {
      return await withTx(ctx, async (tx) => {
        let digest: string | null = null;
        const reasons = new Set<ReviewReason>(field?.review);
        if (field) {
          if (input.fundingSource !== 'pool') {
            throw new FieldError('held_trust_online_only', 'Aid from held zakat can only be logged while online, by Finance, so this record was not saved.');
          }
          digest = createHash('sha256').update(JSON.stringify([field.distributionId, field.recipientId, input])).digest('hex');
          await sql`select pg_advisory_xact_lock(hashtextextended(${field.id}, 0))`.execute(tx);
          const existing = (await sql<{ matches: boolean; gap: boolean }>`
            select created_by = ${ctx.userId}::uuid and field_device_id = ${field.deviceId}::uuid
              and field_digest = ${digest} and country_id = ${countryId}::uuid as matches, 'clock_gap' = any (review_reasons) as gap
            from assistance_events where id = ${field.id}::uuid`.execute(tx)).rows[0];
          if (existing) {
            if (!existing.matches) {
              throw new FieldError('field_assistance_conflict', 'Aid with this id was already recorded with other details, so this record was not saved and the first one stands. Ask a Country Manager to compare the two.');
            }
            return { ...await this.view(tx, field.id), replayed: true, clockGap: existing.gap };
          }
          const listed = (await sql<{ deceased: boolean; gap: boolean }>`
            select p.deceased, ${field.deviceTime ? clockGap(field.deviceTime) : sql`false`} as gap
            from distributions d join distribution_recipients r on r.distribution_id = d.id join persons p on p.household_id = r.household_id
            where d.id = ${field.distributionId}::uuid and r.id = ${field.recipientId}::uuid and d.country_id = ${countryId}::uuid
              and p.id = ${input.personId}::uuid and d.program_id = ${input.programId}::uuid`.execute(tx)).rows[0];
          if (!listed) {
            throw new FieldError('assistance_not_on_list', 'The person is not in a family on this distribution, or the program is not the one it pays for, so this aid was not saved. Ask a Country Manager to check the list, or log the aid on the web.');
          }
          if (listed.deceased) reasons.add('person_deceased');
          // the event date comes from the same clock, so somebody must look at it
          if (listed.gap) reasons.add('clock_gap');
        }
        // held money is paid out in the currency it was collected in, also where new dollars are off
        if (!field && input.fundingSource !== 'held_trust') await assertUsdAllowed(tx, countryId, input.money.currency);
        const today = await this.today(tx, countryId);
        const c = await checkEvent(tx, { ...input, countryId }, today);
        if (!c.found) throw new NotFoundException('person not found');
        const failed = c.blocking[0];
        if (field) for (const code of c.blocking) reasons.add(code);
        else if (failed) throw new MoneyCheckError(failed, MESSAGES[failed] ?? failed);
        if (c.duplicate && !input.duplicateReason && !field) {
          throw new ConflictException({ error: 'possible_duplicate', message: 'a similar event was logged within 30 days', previous: c.duplicate });
        }

        let rateId: string | null = null;
        let usdPerUnit: string | null = null;
        let usdMinor: bigint | null = null;
        if (money.currency === 'USD') {
          usdPerUnit = '1';
          usdMinor = money.minor;
        } else {
          const r = await this.rates.rateOn(tx, money.currency, input.eventDate, countryId);
          if (r) {
            rateId = r.id;
            usdPerUnit = r.usdPerUnit;
            usdMinor = toUsdMinor(money, r.usdPerUnit);
          }
        }
        const pending = money.currency !== 'USD' && rateId === null;
        const zakat = input.fund === 'zakat';
        const proof = reasons.has('proof_document') ? null : input.proofDocumentId ?? null;

        const ins = await sql<{ id: string }>`
          insert into assistance_events (
            country_id, household_id, person_id, collected_by_person_id, program_id, type, type_other, method, item, quantity,
            amount_minor, currency, fund, funding_source, event_date, eligibility_id, wakalah_id, rate_id, usd_per_unit, usd_amount_minor,
            flag_pending_rate, flag_duplicate, duplicate_reason, reference, notes, proof_document_id,
            id, source, field_device_id, field_digest, field_device_time, flag_needs_review, review_reasons)
          values (
            ${countryId}::uuid, ${c.householdId}::uuid, ${input.personId}::uuid, ${input.collectedByPersonId}::uuid, ${input.programId}::uuid,
            ${input.type}, ${input.typeOther ?? null}, ${input.method}, ${input.item ?? null}, ${input.quantity ?? null}::int,
            ${money.minor.toString()}::bigint, ${money.currency}, ${input.fund}, ${input.fundingSource}, ${input.eventDate}::date,
            ${zakat ? c.eligibilityId : null}::uuid, ${c.wakalah?.id ?? null}::uuid, ${rateId}::uuid, ${usdPerUnit}::numeric,
            ${usdMinor?.toString() ?? null}::bigint, ${pending}, ${c.duplicate !== null}, ${c.duplicate ? input.duplicateReason ?? OFFLINE_CONFLICT_REASON : null},
            ${input.reference ?? null}, ${input.notes ?? null}, ${proof}::uuid,
            coalesce(${field?.id ?? null}::uuid, gen_random_uuid()), ${field ? 'device' : 'web'},
            ${field?.deviceId ?? null}::uuid, ${digest}, ${field?.deviceTime ?? null}::timestamptz, ${reasons.size > 0}, ${[...reasons]}::text[])
          returning id`.execute(tx);
        const eventId = ins.rows[0]!.id;

        if (input.fundingSource === 'held_trust') {
          await this.ledger.post(tx, ctx, {
            kind: 'spend', personId: input.personId, eventId, scope: c.wakalah!.scope, ...(rateId ? { rateId } : {}),
            lines: [{ kind: 'held', money: money.negate() }, { kind: 'zakat_paid_out', money }],
          });
        }
        return { ...await this.view(tx, eventId), ...(field ? { replayed: false, clockGap: reasons.has('clock_gap') } : {}) };
      });
    } catch (e) {
      throw mapLedgerError(e);
    }
  }

  /**
   * One event of a collection, for one distribution item, in the caller's transaction. Internal, no permission check: the
   * distribution is the authority (design section 3), so enrollment and the 30-day duplicate warning are not asked; the
   * zakat checks (eligibility on the event date, and for held trust the wakalah) are, and a held-trust event posts its spend
   * journal here. The caller has decided the fund. A duplicate (a second collection) is flagged and carries its reason.
   */
  async recordFromDistribution(tx: Kysely<DB>, ctx: RequestCtx, input: {
    countryId: string; collectionId: string; distributionId: string; personId: string; collectedByPersonId: string; programId: string;
    item: DistributionItemView; eventDate: string; fund: Fund; fundingSource: FundingSource; duplicate?: boolean; duplicateReason?: string;
    /** The event waits in Needs review (3a flag): an offline handover the server re-check or the sync's own rules put there. */
    needsReview?: boolean;
    /** Why it waits, for the reviewer. A failed zakat check of the event itself is added here. */
    reviewReasons?: readonly ReviewReason[];
    /** A zakat event whose eligibility the server could not confirm (offline only): saved without an eligibility id, flagged for review. */
    unverifiedZakat?: boolean;
    holdJournal?: boolean;
  }): Promise<AssistanceEventView> {
    const kind = AID_KIND_MAP[input.item.kind];
    const money = Money.parse(input.item.money.amount, input.item.money.currency);
    const c = await checkEvent(tx, {
      countryId: input.countryId, personId: input.personId, collectedByPersonId: input.collectedByPersonId, programId: input.programId,
      type: kind.type, method: kind.method, fund: input.fund, fundingSource: input.fundingSource, eventDate: input.eventDate,
    }, input.eventDate);
    if (!c.found) throw new NotFoundException('person not found');
    const failed = c.blocking.find((b) => ZAKAT_CODES.has(b));
    const reasons = input.needsReview ? [...new Set<ReviewReason>([...input.reviewReasons ?? [], ...(failed ? [failed] : [])])] : [];
    // Only a missing eligibility may be saved unverified (offline, pool funds); a wakalah problem never is.
    const unverified = input.unverifiedZakat === true && input.needsReview === true && input.fundingSource === 'pool' && failed === 'not_eligible';
    const holdJournal = input.holdJournal && input.needsReview && input.fundingSource === 'held_trust';
    if (failed && !unverified && !holdJournal) throw new MoneyCheckError(failed, MESSAGES[failed] ?? failed);
    if (input.duplicate === true && !input.duplicateReason) throw new Error('a duplicate collection event needs its reason');

    let rateId: string | null = null;
    let usdPerUnit: string | null = null;
    let usdMinor: bigint | null = null;
    if (money.currency === 'USD') {
      usdPerUnit = '1';
      usdMinor = money.minor;
    } else {
      const r = await this.rates.rateOn(tx, money.currency, input.eventDate, input.countryId);
      if (r) {
        rateId = r.id;
        usdPerUnit = r.usdPerUnit;
        usdMinor = toUsdMinor(money, r.usdPerUnit);
      }
    }
    const pending = money.currency !== 'USD' && rateId === null;
    const inKind = kind.method === 'in_kind';
    const itemText = input.item.item ?? (inKind ? (kind.typeOther ?? input.item.kind.replace(/_/g, ' ')) : null);
    const quantity = input.item.quantity ?? (inKind ? 1 : null);
    // `other_aid` has no fixed name: the description of the item says what it is
    const typeOther = kind.typeOther ?? (kind.type === 'other' ? itemText : null);
    const ins = await sql<{ id: string }>`
      insert into assistance_events (
        country_id, household_id, person_id, collected_by_person_id, program_id, type, type_other, method, item, quantity,
        amount_minor, currency, fund, funding_source, event_date, eligibility_id, wakalah_id, rate_id, usd_per_unit, usd_amount_minor,
        flag_pending_rate, flag_needs_review, flag_duplicate, duplicate_reason, source, distribution_id, collection_id, distribution_item_id,
        review_reasons)
      values (
        ${input.countryId}::uuid, ${c.householdId}::uuid, ${input.personId}::uuid, ${input.collectedByPersonId}::uuid, ${input.programId}::uuid,
        ${kind.type}, ${typeOther}, ${kind.method}, ${itemText}, ${quantity}::int,
        ${money.minor.toString()}::bigint, ${money.currency}, ${input.fund}, ${input.fundingSource}, ${input.eventDate}::date,
        ${input.fund === 'zakat' ? c.eligibilityId : null}::uuid, ${c.wakalah?.id ?? null}::uuid, ${rateId}::uuid, ${usdPerUnit}::numeric,
        ${usdMinor?.toString() ?? null}::bigint, ${pending}, ${input.needsReview === true}, ${input.duplicate === true}, ${input.duplicate === true ? input.duplicateReason! : null},
        'distribution', ${input.distributionId}::uuid, ${input.collectionId}::uuid, ${input.item.id}::uuid, ${reasons}::text[])
      returning id`.execute(tx);
    const eventId = ins.rows[0]!.id;
    if (holdJournal) {
      await sql`insert into field_held_journals(event_id,country_id)
        values (${eventId}::uuid,${input.countryId}::uuid)`.execute(tx);
    } else if (input.fundingSource === 'held_trust') {
      if (!c.wakalah) throw new MoneyCheckError('no_wakalah', MESSAGES.no_wakalah ?? 'no_wakalah');
      await this.ledger.post(tx, ctx, {
        kind: 'spend', personId: input.personId, eventId, scope: c.wakalah.scope, ...(rateId ? { rateId } : {}),
        lines: [{ kind: 'held', money: money.negate() }, { kind: 'zakat_paid_out', money }],
      });
    }
    return this.view(tx, eventId);
  }

  /**
   * The same aid again as sadaqah, for aid that cannot stand as zakat: the original's person, items, amount and rate, no eligibility,
   * logged by whoever decided. It is a plain event (an event of a distribution is unique per collection and item, and that slot is
   * the zakat event), with a note that says where it comes from. The caller reverses the zakat event.
   */
  async copyAsSadaqah(tx: Kysely<DB>, eventId: string, note: string): Promise<string> {
    const r = await sql<{ id: string }>`
      insert into assistance_events (
        country_id, household_id, person_id, collected_by_person_id, program_id, type, type_other, method, item, quantity,
        amount_minor, currency, fund, funding_source, event_date, eligibility_id, wakalah_id, rate_id, usd_per_unit, usd_amount_minor,
        flag_pending_rate, notes, source)
      select country_id, household_id, person_id, collected_by_person_id, program_id, type, type_other, method, item, quantity,
             amount_minor, currency, 'sadaqah', 'pool', event_date, null, null, rate_id, usd_per_unit, usd_amount_minor,
             flag_pending_rate, ${note}, 'web'
      from assistance_events where id = ${eventId}::uuid
      returning id`.execute(tx);
    return r.rows[0]!.id;
  }

  /** The save checks without saving, for the form. eventDate defaults to today in the country. */
  async check(ctx: RequestCtx, countryId: string, q: AssistanceCheckQuery): Promise<AssistanceCheckView> {
    return withTx(ctx, async (tx) => {
      const today = await this.today(tx, countryId);
      const eventDate = q.eventDate ?? today;
      const c = await checkEvent(tx, { ...q, countryId, eventDate }, today);
      if (!c.found) throw new NotFoundException('person not found');
      let rate: AssistanceCheckView['rate'] = null;
      if (q.currency === 'USD') {
        rate = { usdPerUnit: '1', stale: false };
      } else if (q.currency) {
        const r = await this.rates.rateOn(tx, q.currency, eventDate, countryId);
        if (r) rate = { usdPerUnit: r.usdPerUnit, stale: daysBetween(r.rateDate, eventDate) > STALE_DAYS };
      }
      return { zakat: c.zakat, rate, duplicate: c.duplicate, blocking: c.blocking.filter((b) => !ZAKAT_CODES.has(b)) };
    });
  }

  /** One event's view, read in the caller's transaction (RLS applies). */
  async view(tx: Kysely<DB>, id: string): Promise<AssistanceEventView> {
    const r = await sql<EventRow>`select ${eventCols} from assistance_events e where e.id = ${id}::uuid`.execute(tx);
    return toEventView(r.rows[0]!);
  }

  /**
   * The newest assistance events across `countryIds` (the caller has checked `records` in each), for the dashboard's recent list:
   * recorded events only (neither a reversed event nor its reversal is aid given), newest first by `created_at`. Names are display names in
   * `lang` (the other language when one is missing).
   */
  async recent(ctx: RequestCtx, countryIds: string[], limit: number, lang: 'ar' | 'en' = 'en'): Promise<RecentEventRow[]> {
    if (countryIds.length === 0) return [];
    return withTx(ctx, async (tx) => {
      const pick = (ar: RawBuilder<unknown>, en: RawBuilder<unknown>) => (lang === 'ar' ? sql`coalesce(${ar}, ${en})` : sql`coalesce(${en}, ${ar})`);
      const r = await sql<{
        event_date: string; name: string; program: string; country_code: string; amount_minor: string; currency: CurrencyCode; usd_amount_minor: string | null; by: string | null;
      }>`
        select to_char(e.event_date, 'YYYY-MM-DD') as event_date, coalesce(${pick(sql`pf.name_ar`, sql`pf.name_en`)}, '') as name,
               ${pick(sql`pr.name_ar`, sql`pr.name_en`)} as program, c.code as country_code, e.amount_minor::text, e.currency, e.usd_amount_minor::text,
               ${pick(sql`u.name_ar`, sql`u.name_en`)} as by
        from assistance_events e
        join countries c on c.id = e.country_id
        join programs pr on pr.id = e.program_id
        join persons pf on pf.id = e.person_id
        left join users u on u.id = e.created_by
        where e.country_id = any (${countryIds}::uuid[]) and e.status = 'recorded' and e.reverses_event_id is null
        order by e.created_at desc, e.id desc
        limit ${limit}`.execute(tx);
      return r.rows.map((x) => ({
        date: x.event_date, name: x.name, program: x.program, countryCode: x.country_code,
        amount: { amount: Money.fromMinor(BigInt(x.amount_minor), x.currency).toString(), currency: x.currency },
        usd: x.usd_amount_minor === null ? undefined : Money.fromMinor(BigInt(x.usd_amount_minor), 'USD').toString(),
        by: x.by ?? '',
      }));
    });
  }

  /** Today in the country's time zone. */
  private async today(tx: Kysely<DB>, countryId: string): Promise<string> {
    const r = await sql<{ d: string }>`select to_char((now() at time zone time_zone)::date, 'YYYY-MM-DD') as d from countries where id = ${countryId}::uuid`.execute(tx);
    return r.rows[0]!.d;
  }
}
