import { Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import {
  AID_KIND_MAP, decideFund, fieldPolicy, Money,
  type AidKind, type CollectionInput, type CurrencyCode, type MarkInput, type OverrideAddInput, type OverrideDuplicateInput,
} from '@bms/shared';
import type { DB } from '../../platform/db';
import { pgCode } from '../../platform/errors';
import { withTx, type RequestCtx } from '../../platform/tx';
import { checkEvent } from '../money/assistance.checks';
import { AssistanceService, type AssistanceEventView, type DistributionItemView } from '../money/assistance.service';
import { HeldHandoversWaiting, mapLedgerError } from '../money/money.errors';
import { COLLECTION_FILE_TYPES, collectionFileKey } from './collection-files';
import { DistributionError, type DistributionErrorCode } from './distributions.errors';
import { assertOfflineAllowed, clockGap, OFFLINE_CONFLICT_REASON, reviewReceipt, ReviewTrail, type OfflineOptions } from './offline-policy';
import { CLOSED_MESSAGE, lockOpenDistribution } from './distributions.service';
import { itemsFor, totalMinor } from './recipient-amount';
import { RecipientsService, type RecipientRow } from './recipients.service';

export interface CollectionView {
  id: string;
  distributionId: string;
  recipientId: string;
  householdId: string;
  stationId: string;
  method: 'scan' | 'manual';
  mode: 'online' | 'offline';
  staffUserId: string;
  deviceTime: string;
  receivedAt: string;
  late: boolean;
  /** A second collection by a recipient who had already collected; it waits in Needs review. */
  duplicate: boolean;
  overrideReason: string | null;
  otherStationReason: string | null;
  collectedByPersonId: string;
  reversed: boolean;
  /** How the family acknowledged, for a cash handover made on a phone. */
  receipt: 'signature' | 'thumbprint' | 'paper' | null;
  /** The phone's clock was far from the server's (more than 72 hours behind or 10 minutes ahead). */
  clockGap: boolean;
}

/** What the controller knows about the caller: whether they hold `approve_overrides` in the country (a Country Manager). */
export interface Caller { lead: boolean }

interface Dist {
  id: string; country_id: string; ref_code: string; status: string; program_id: string; unit: string; fund_rule: string; funding_source: string;
  currency: CurrencyCode; date: string; late_until: string | null; today: string;
}
interface Rec { id: string; household_id: string; person_id: string | null; station_id: string; status: string; station_name: string; ref: string | null; amount_minor: string | null }
interface Known { distributionId: string; householdId: string | null; stationId: string | null }
interface CollRow {
  id: string; distribution_id: string; recipient_id: string; household_id: string; station_id: string; method: 'scan' | 'manual'; mode: 'online' | 'offline';
  staff_user_id: string; device_time: Date; received_at: Date; late: boolean; duplicate: boolean; override_reason: string | null;
  other_station_reason: string | null; collected_by_person_id: string; reversed: boolean; receipt: CollectionView['receipt']; clock_gap: boolean;
}
type Recorded = { collection: CollectionView; events: AssistanceEventView[]; replay: boolean };
type RecordedInTx = Recorded & { needsReview: boolean };

const COLL_COLS = sql`id, distribution_id, recipient_id, household_id, station_id, method, mode, staff_user_id, device_time, received_at, late, duplicate,
  override_reason, other_station_reason, collected_by_person_id, reversed, receipt, clock_gap`;
const toView = (c: CollRow): CollectionView => ({
  id: c.id, distributionId: c.distribution_id, recipientId: c.recipient_id, householdId: c.household_id, stationId: c.station_id, method: c.method,
  mode: c.mode, staffUserId: c.staff_user_id, deviceTime: c.device_time.toISOString(), receivedAt: c.received_at.toISOString(), late: c.late,
  duplicate: c.duplicate, overrideReason: c.override_reason, otherStationReason: c.other_station_reason, collectedByPersonId: c.collected_by_person_id,
  reversed: c.reversed, receipt: c.receipt, clockGap: c.clock_gap,
});

/** Refusals that are also written to scan_log (when the recipient is known), in a statement that commits even though the request fails. */
const LOGGED: ReadonlySet<DistributionErrorCode> = new Set([
  'already_collected', 'not_started', 'collection_window_closed', 'not_eligible_for_fund', 'no_wakalah_for_distribution', 'insufficient_balance',
  'held_handovers_waiting',
  'station_reason_required', 'recipient_not_waiting', 'identity_not_checked', 'held_duplicate_blocked', 'staff_not_assigned', 'collector_not_in_household',
  'not_a_duplicate', 'not_scheduled', 'no_head_of_household',
]);

/** The online routes record online handovers only; offline ones arrive through the field sync (Phase 3c). */
function assertOnlineMode(input: { mode: string }): void {
  if (input.mode !== 'online') {
    throw new DistributionError('offline_mode_not_here', 'This request records an online handover, so it cannot carry mode offline. Handovers made offline are sent from the field app in its own batch; nothing was saved.');
  }
}

const distributionNotFound = () => new NotFoundException({ error: 'distribution_not_found', message: 'This distribution does not exist in this country. Reload the list; it may belong to another country.' });
const recipientNotFound = () => new NotFoundException({ error: 'recipient_not_found', message: 'This recipient is not on this distribution. Reload the list; they may have been removed.' });

@Injectable()
export class CollectionsService {
  private readonly log = new Logger(CollectionsService.name);

  constructor(
    @Inject(AssistanceService) private readonly assistance: AssistanceService,
    @Inject(RecipientsService) private readonly recipients: RecipientsService,
  ) {}

  /**
   * Records a collection (scan or manual) in one transaction. The caller never decides the fund or the eligibility: both
   * are re-read here on the distribution date. A blocked attempt is written to scan_log on its own before the refusal.
   */
  record(ctx: RequestCtx, countryId: string, distributionId: string, input: CollectionInput, caller: Caller): Promise<Recorded>;
  /** With `offline` (the field sync): the handover is also reported with whether it waits for review. */
  record(ctx: RequestCtx, countryId: string, distributionId: string, input: CollectionInput, caller: Caller, offline: OfflineOptions): Promise<RecordedInTx>;
  async record(ctx: RequestCtx, countryId: string, distributionId: string, input: CollectionInput, caller: Caller, offline?: OfflineOptions): Promise<Recorded | RecordedInTx> {
    if (!offline) assertOnlineMode(input);
    const r = await this.guarded(ctx, countryId, distributionId, (tx, known) =>
      this.recordInTx(tx, ctx, countryId, distributionId, input, caller, { duplicate: false, ...(offline ? { offline } : {}) }, known));
    if (offline) return r;
    const { needsReview: _needsReview, ...online } = r; // eslint-disable-line @typescript-eslint/no-unused-vars
    return online;
  }

  /** A second collection by a recipient who has already collected: recorded, flagged, and sent to Needs review. Country lead only. */
  async overrideDuplicate(ctx: RequestCtx, countryId: string, distributionId: string, input: OverrideDuplicateInput, caller: Caller): Promise<CollectionView> {
    assertOnlineMode(input);
    const { reason, ...rest } = input;
    const r = await this.guarded(ctx, countryId, distributionId, (tx, known) =>
      this.recordInTx(tx, ctx, countryId, distributionId, rest, caller, { duplicate: true, reason }, known));
    return r.collection;
  }

  /** Denied or Not present: the status, and a scan_log row. Denied needs its reason. */
  async mark(ctx: RequestCtx, countryId: string, distributionId: string, input: MarkInput, caller: Caller): Promise<RecipientRow> {
    const known: Known = { distributionId, householdId: null, stationId: null };
    return this.guardedWith(ctx, countryId, known, () => withTx(ctx, async (tx) => {
      const d = await this.openDist(tx, countryId, distributionId);
      await this.assertAssigned(tx, ctx, d, caller);
      const r = await this.lockRecipient(tx, countryId, distributionId, input.recipientId);
      known.householdId = r.household_id;
      known.stationId = r.station_id;
      if (r.status !== 'waiting') throw this.notWaiting(r);
      if (input.status === 'denied' && input.reason === undefined) {
        throw new DistributionError('deny_reason_required', 'Choose why this person was denied (for example outside the area or photo does not match) before saving the mark.');
      }
      await sql`update distribution_recipients set status = ${input.status}, denied_reason = ${input.status === 'denied' ? input.reason! : null} where id = ${r.id}::uuid`.execute(tx);
      await this.scanLog(tx, countryId, distributionId, r, input.status, [input.reason, input.note].filter(Boolean).join(': ') || null);
      return (await this.recipients.rowById(tx, countryId, distributionId, r.id))!;
    }));
  }

  /** Undo of a Denied or Not present mark: back to waiting. A received collection is undone by a reversal request instead. */
  async undoMark(ctx: RequestCtx, countryId: string, distributionId: string, recipientId: string, caller: Caller): Promise<RecipientRow> {
    const known: Known = { distributionId, householdId: null, stationId: null };
    return this.guardedWith(ctx, countryId, known, () => withTx(ctx, async (tx) => {
      const d = await this.openDist(tx, countryId, distributionId);
      await this.assertAssigned(tx, ctx, d, caller);
      const r = await this.lockRecipient(tx, countryId, distributionId, recipientId);
      known.householdId = r.household_id;
      known.stationId = r.station_id;
      if (r.status !== 'denied' && r.status !== 'absent') {
        throw new DistributionError('not_marked', `This person is marked ${r.status}, and only a denied or not-present mark can be undone here. A collection that was recorded is corrected by a reversal request from the person's record.`, { status: r.status });
      }
      await sql`update distribution_recipients set status = 'waiting', denied_reason = null where id = ${r.id}::uuid`.execute(tx);
      await this.scanLog(tx, countryId, distributionId, r, 'mark_undone', r.status);
      return (await this.recipients.rowById(tx, countryId, distributionId, r.id))!;
    }));
  }

  /** A family that was not on the list is added at the table, optionally marked as received now (one transaction). */
  async overrideAdd(ctx: RequestCtx, countryId: string, distributionId: string, input: OverrideAddInput, caller: Caller): Promise<{ recipient: RecipientRow; collection?: CollectionView }> {
    return withTx(ctx, async (tx) => {
      const d = await lockOpenDistribution(tx, countryId, distributionId);
      await this.assertAssignedId(tx, ctx, d.id, countryId, caller);
      const recipientId = await this.recipients.addOverride(tx, ctx, countryId, d, input);
      await sql`select app.notify_override_added(${d.id}::uuid, ${recipientId}::uuid)`.execute(tx);
      let collection: CollectionView | undefined;
      if (input.markReceived && input.collection) {
        const known: Known = { distributionId, householdId: null, stationId: null };
        collection = (await this.recordInTx(tx, ctx, countryId, distributionId, {
          ...input.collection, recipientId, method: 'manual', mode: 'online',
        }, caller, { duplicate: false }, known)).collection;
      }
      const recipient = (await this.recipients.rowById(tx, countryId, distributionId, recipientId))!;
      return { recipient, ...(collection ? { collection } : {}) };
    });
  }

  // ---- the core

  private async recordInTx(
    tx: Kysely<DB>, ctx: RequestCtx, countryId: string, distributionId: string, input: CollectionInput, caller: Caller,
    opts: { duplicate: boolean; reason?: string; offline?: OfflineOptions }, known: Known,
  ): Promise<RecordedInTx> {
    const off = opts.offline;
    // Why this handover waits in Needs review (offline only: see offline-policy.ts).
    const review = new ReviewTrail(off);
    const d = await this.loadDist(tx, countryId, distributionId);
    const r = await this.lockRecipient(tx, countryId, distributionId, input.recipientId);
    known.householdId = r.household_id;
    known.stationId = r.station_id;

    // The same collection id again returns the first result; for another recipient it is refused.
    const prior = (await sql<CollRow>`select ${COLL_COLS} from collection_events where id = ${input.id}::uuid`.execute(tx)).rows[0];
    if (prior) {
      if (prior.recipient_id !== r.id) throw this.reused();
      const events = await this.eventsOf(tx, prior.id);
      return { collection: toView(prior), events, replay: true, needsReview: events.some((e) => e.flags.includes('needs_review')) };
    }
    if (d.status === 'cancelled') {
      review.instead('distribution_cancelled', () => new DistributionError('distribution_cancelled', 'This distribution was cancelled, so nothing can be collected. Create a new distribution instead.'));
    }
    if (d.status === 'closed') review.instead('distribution_closed', () => new DistributionError('distribution_closed', CLOSED_MESSAGE, { needsPermission: 'approve_overrides' }));

    const holdJournal = !!off && input.mode === 'offline' && d.funding_source === 'held_trust';
    if (!holdJournal) assertOfflineAllowed(off, d.funding_source);
    if (holdJournal) review.holdJournal();
    await reviewReceipt(tx, off, review, distributionId, input.receipt);
    if (input.identityChecked !== true) {
      throw new DistributionError('identity_not_checked', 'Confirm that the person at the table matches the record (photo or ID) before recording the collection; nothing was saved.');
    }
    if (opts.duplicate) {
      if (!caller.lead) {
        throw new DistributionError('override_needs_lead', 'A second collection can only be recorded by a Country Manager, because the aid was already handed over. Ask a Country Manager to record it.', { needsPermission: 'approve_overrides' });
      }
      if (d.funding_source === 'held_trust') {
        throw new DistributionError('held_duplicate_blocked', 'A second collection cannot be recorded on a distribution paid from held zakat, because that would spend the family\'s held zakat twice. Ask Finance to record the spend on the ledger page if it is really owed.');
      }
    }
    await this.assertAssigned(tx, ctx, d, caller, off?.downloaded ? review : undefined);
    if (d.status === 'pending') {
      review.instead('not_scheduled', () => new DistributionError('not_scheduled', 'This distribution is still pending, so collections cannot be recorded yet. Ask whoever manages it to schedule it first.'));
    }
    // Offline, a conflict with an accepted collection is saved as a duplicate and reaches the collected-twice review.
    const conflict = off !== undefined && !opts.duplicate && r.status === 'collected';
    const duplicate = opts.duplicate || conflict;
    const duplicateReason = opts.reason ?? OFFLINE_CONFLICT_REASON;
    if (opts.duplicate) {
      if (r.status !== 'collected') {
        throw new DistributionError('not_a_duplicate', 'This family has not collected yet, so there is no second collection to record. Record a normal collection instead.');
      }
    } else if (conflict) {
      // saved below as a duplicate
    } else if (r.status === 'collected') {
      const first = (await sql<{ at: Date; station: string; staff: string }>`
        select ce.received_at as at, s.name as station, u.name_en as staff
        from collection_events ce join distribution_stations s on s.id = ce.station_id join users u on u.id = ce.staff_user_id
        where ce.recipient_id = ${r.id}::uuid and not ce.reversed order by ce.duplicate, ce.received_at limit 1`.execute(tx)).rows[0];
      throw new DistributionError('already_collected',
        `This family already collected${first ? ` at ${first.at.toISOString()} at ${first.station}, recorded by ${first.staff}` : ''}. Only a Country Manager can override a second collection; ask them if it is needed.`,
        { at: first?.at.toISOString() ?? '', stationName: first?.station ?? r.station_name, staffName: first?.staff ?? '' });
    } else if (r.status !== 'waiting') {
      if (r.status !== 'denied' && r.status !== 'absent') throw this.notWaiting(r);
      // marked at the table by someone else; offline the aid was handed over anyway
      review.instead('recipient_marked', () => this.notWaiting(r));
    }

    if (d.today < d.date) {
      review.instead('not_started', () => new DistributionError('not_started', `This distribution starts on ${d.date}. Collections can be recorded from that date.`, { date: d.date }));
    }
    const until = d.late_until ?? d.date;
    if (d.today > until) {
      review.instead('collection_window_closed', () => new DistributionError('collection_window_closed', `Collections for this distribution closed on ${until}. Ask a Country Manager to reopen it if a collection is still needed.`, { until }));
    }
    // A handover made on a phone is late by the day it was made (its clock), unless that clock is far off; then by the day it arrived.
    const gap = (await sql<{ gap: boolean; day: string }>`
      select ${clockGap(input.deviceTime)} as gap,
             to_char((${input.deviceTime}::timestamptz at time zone c.time_zone)::date, 'YYYY-MM-DD') as day
      from countries c where c.id = ${countryId}::uuid`.execute(tx)).rows[0]!;
    const late = off && !gap.gap ? gap.day > d.date : d.today > d.date;

    // Station: the recipient's own unless another is named, which needs its reason.
    let stationId = r.station_id;
    let stationName = r.station_name;
    if (input.stationId !== undefined && input.stationId !== r.station_id) {
      const st = (await sql<{ id: string; name: string }>`select id, name from distribution_stations where id = ${input.stationId}::uuid and distribution_id = ${distributionId}::uuid`.execute(tx)).rows[0];
      if (!st) throw new NotFoundException({ error: 'station_not_found', message: 'This station is not on this distribution. Reload the distribution; it may have been changed.' });
      stationId = st.id;
      stationName = st.name;
      known.stationId = st.id;
      if (input.otherStationReason === undefined) {
        throw new DistributionError('station_reason_required', `This family is listed at ${r.station_name}, not at ${st.name}. Give the reason they are collecting here.`, { stationName: st.name });
      }
      if (off) {
        const country = (await sql<{code: string; settings: Record<string, unknown>}>`
          select code,settings from countries where id = ${countryId}::uuid`.execute(tx)).rows[0]!;
        const approved = off.supervisorId && (await sql<{ ok: boolean }>`
          select app.field_pin_approves(${distributionId}::uuid, ${off.deviceId}::uuid, ${off.supervisorId}::uuid) as ok`.execute(tx)).rows[0]!.ok;
        if (approved) {
          await sql`select app.audit_business('field_pin_used','Offline station override',
            jsonb_build_object('countryId',${countryId}::uuid,'distributionId',${distributionId}::uuid,'collectionId',${input.id}::uuid,
              'deviceId',${off.deviceId}::uuid,'supervisorId',${off.supervisorId}::uuid))`.execute(tx);
        } else if (off.supervisorId || fieldPolicy(country.code, country.settings).supervisorPinRequired) {
          review.missingApproval();
        }
      }
    }

    const collector = (await sql<{ household_id: string }>`select household_id from persons where id = ${input.collectedByPersonId}::uuid and country_id = ${countryId}::uuid`.execute(tx)).rows[0];
    if (!collector || collector.household_id !== r.household_id) {
      throw new DistributionError('collector_not_in_household', 'The person collecting must be a member of this recipient\'s household. Pick the household member who is here, or record who they are first.');
    }

    // The fund, decided now on the distribution date from the person the aid is for.
    const items = itemsFor((await sql<{ id: string; kind: AidKind; amount_minor: string; item: string | null; quantity: number | null }>`
      select id, kind, amount_minor::text, item, quantity from distribution_items where distribution_id = ${distributionId}::uuid order by kind`.execute(tx)).rows, r.amount_minor);
    const itemViews: DistributionItemView[] = items.map((i) => ({
      id: i.id, kind: i.kind, money: { amount: Money.fromMinor(BigInt(i.amount_minor), d.currency).toString(), currency: d.currency }, item: i.item, quantity: i.quantity,
    }));
    const total = totalMinor(items);
    const heldTrust = d.funding_source === 'held_trust';
    // The aid is for the person on the list: the child on a person distribution, else the living head of household. With no
    // living head the fund and zakat eligibility would be decided on someone the aid is not for: refused online.
    let beneficiary = d.unit === 'person' && r.person_id
      ? r.person_id
      : (await sql<{ id: string }>`select id from persons where household_id = ${r.household_id}::uuid and role_in_household = 'head' and not deceased order by created_at, id limit 1`.execute(tx)).rows[0]?.id;
    if (!beneficiary) {
      review.instead('no_head_of_household', () => new DistributionError('no_head_of_household', `The household ${r.ref ?? ''} has no living head of household on record, so the fund and zakat eligibility cannot be decided and nothing was recorded. A case worker needs to record who the head of household is first.`.replace('  ', ' '), { householdRef: r.ref ?? '' }));
      // Offline the aid is already given: it is the aid of the head who died since, or, with no head on record, of the member who took it.
      beneficiary = (await sql<{ id: string }>`select id from persons where household_id = ${r.household_id}::uuid and role_in_household = 'head' order by created_at desc, id limit 1`.execute(tx)).rows[0]?.id
        ?? input.collectedByPersonId;
    }
    const who = (await sql<{ name: string }>`select coalesce(name_ar, name_en, '') as name from persons where id = ${beneficiary}::uuid`.execute(tx)).rows[0]?.name || (r.ref ?? 'this family');

    let eligible = false;
    let serverEligibilityId: string | null = null;
    let zakat: string = 'not_eligible';
    for (const it of items) {
      const m = AID_KIND_MAP[it.kind];
      const c = await checkEvent(tx, {
        countryId, personId: beneficiary, collectedByPersonId: input.collectedByPersonId, programId: d.program_id, type: m.type, method: m.method,
        fund: 'zakat', fundingSource: heldTrust ? 'held_trust' : 'pool', eventDate: d.date,
      }, d.date);
      eligible = c.eligibilityId !== null;
      serverEligibilityId = c.eligibilityId;
      zakat = c.zakat;
      // pool: eligibility does not depend on the item; held trust: every item needs its wakalah
      if (!heldTrust || c.zakat !== 'ok') break;
    }
    let fund = decideFund(d.fund_rule as 'zakat_and_sadaqah' | 'zakat_only' | 'sadaqah_only', eligible);
    review.eligibility(input.eligibilityId, serverEligibilityId);
    // Zakat only and the server finds the person ineligible: offline the aid is already given, so it is saved as zakat without an
    // eligibility and reviewed (the only refusal the leniency of the asset layer covers).
    let unverifiedZakat = false;
    if (fund === null) {
      review.instead('not_eligible_for_fund', () => new DistributionError('not_eligible_for_fund',
        `${who} is not eligible for zakat on the distribution date (${d.date}), and this distribution is Zakat only, so nothing was recorded. Ask someone with the Zakat assessment permission to review ${who}, or use a distribution that also gives sadaqah.`,
        { names: who }));
      fund = 'zakat';
      unverifiedZakat = true;
    }
    if (heldTrust && !holdJournal) {
      if (zakat === 'no_wakalah' || zakat === 'wakalah_scope') {
        throw new DistributionError('no_wakalah_for_distribution', `${who} has no wakalah in force on the distribution date that covers this aid, so held zakat cannot be spent and nothing was recorded. Record a wakalah on their page first.`, { names: who });
      }
      // Held balance is not reserved when a family is added, so it is checked again now.
      const held = (await sql<{ b: string }>`select balance_minor::text as b from ledger_accounts
        where person_id = ${beneficiary}::uuid and kind = 'held' and currency = ${d.currency} and closed_at is null limit 1`.execute(tx)).rows[0];
      if (BigInt(held?.b ?? '0') < total) {
        throw new DistributionError('insufficient_balance',
          `${who} now has ${Money.fromMinor(BigInt(held?.b ?? '0'), d.currency).toString()} ${d.currency} of held zakat, less than the ${Money.fromMinor(total, d.currency).toString()} ${d.currency} this distribution pays, so nothing was recorded. Finance can record a receipt for them, or pay them another way.`,
          { names: who });
      }
    }

    // Writes: the collection, one event per item, the recipient and the counters.
    let coll: CollRow;
    try {
      coll = (await sql<CollRow>`
        insert into collection_events (id, country_id, distribution_id, recipient_id, household_id, station_id, method, mode, device_time, late, duplicate,
                                       override_reason, other_station_reason, collected_by_person_id, device_id, staff_user_id, receipt, token_hash,
                                       phone_eligibility_id, clock_gap, batch_id)
        values (${input.id}::uuid, ${countryId}::uuid, ${distributionId}::uuid, ${r.id}::uuid, ${r.household_id}::uuid, ${stationId}::uuid, ${input.method}, ${input.mode},
                ${input.deviceTime}::timestamptz, ${late}, ${duplicate}, ${duplicate ? duplicateReason : null}, ${input.otherStationReason ?? null}, ${input.collectedByPersonId}::uuid,
                ${off?.deviceId ?? input.deviceId ?? null}::uuid, ${off ? sql`${off.staffUserId}::uuid` : sql`default`}, ${input.receipt ?? null}, ${input.tokenHash ?? null},
                ${input.eligibilityId ?? null}::uuid, ${gap.gap}, ${off?.batchId ?? null}::uuid)
        returning ${COLL_COLS}`.execute(tx)).rows[0]!;
    } catch (e) {
      const c = (e as { constraint?: string }).constraint;
      if (pgCode(e) === '23505' && c === 'collection_events_pkey') throw this.reused();
      if (pgCode(e) === '23505' && c === 'collection_events_one_accepted') {
        throw new DistributionError('already_collected', 'This family has just been recorded as collected by someone else. Open the recipient to see when and where.', { at: '', stationName, staffName: '' });
      }
      throw e;
    }
    // The files this handover declared: each is expected from the phone (POST /api/field/files/presign and /complete) before the distribution closes.
    for (const f of new Map((input.files ?? []).map((x) => [x.kind, x])).values()) {
      await sql`insert into collection_files (collection_id, country_id, distribution_id, kind, sha256, size, content_type, s3_key)
        values (${input.id}::uuid, ${countryId}::uuid, ${distributionId}::uuid, ${f.kind}, ${f.sha256}, ${f.size}::int, ${COLLECTION_FILE_TYPES[f.kind]}, ${collectionFileKey(countryId, distributionId, input.id, f.kind)})`.execute(tx);
    }
    const events: AssistanceEventView[] = [];
    try {
      for (const item of itemViews) {
        events.push(await this.assistance.recordFromDistribution(tx, ctx, {
          countryId, collectionId: input.id, distributionId, personId: beneficiary, collectedByPersonId: input.collectedByPersonId, programId: d.program_id,
          item, eventDate: d.date, fund, fundingSource: heldTrust ? 'held_trust' : 'pool',
          ...(duplicate ? { duplicate: true, duplicateReason } : {}),
          ...(holdJournal ? { holdJournal: true } : {}),
          ...(review.needed ? { needsReview: true, reviewReasons: [...review.reasons] } : {}), ...(unverifiedZakat ? { unverifiedZakat: true } : {}),
        }));
      }
    } catch (e) {
      if (e instanceof HeldHandoversWaiting) {
        throw new DistributionError('held_handovers_waiting',
          `${who} has ${e.count} earlier handover(s) paid from held zakat that still wait for a decision, and what is left would not cover this one, so nothing was recorded. A Country Manager decides them in Needs review, and Finance posts the approved ones; then record this again.`,
          { names: who, count: e.count });
      }
      const mapped = mapLedgerError(e) as { getResponse?: () => { error?: string } };
      if (mapped?.getResponse?.().error === 'insufficient_balance') {
        throw new DistributionError('insufficient_balance', `${who} no longer has enough held zakat for this distribution, so nothing was recorded. Finance can record a receipt for them, or pay them another way.`, { names: who });
      }
      throw mapped;
    }
    if (!duplicate) {
      await sql`update distribution_recipients set status = 'collected' where id = ${r.id}::uuid`.execute(tx);
      await sql`update distributions set recipients_collected = recipients_collected + 1 where id = ${distributionId}::uuid`.execute(tx);
    }
    await off?.recorded?.(tx);
    return { collection: toView(coll), events, replay: false, needsReview: review.needed };
  }

  // ---- helpers

  private reused(): DistributionError {
    return new DistributionError('collection_id_reused', 'This collection id was already used for a different recipient, so nothing was saved. Reload the page and try again.');
  }

  private notWaiting(r: Rec): DistributionError {
    return new DistributionError('recipient_not_waiting', `This person is already marked ${r.status}, so this cannot be recorded. Undo that mark first if it was a mistake.`, { status: r.status });
  }

  private async eventsOf(tx: Kysely<DB>, collectionId: string): Promise<AssistanceEventView[]> {
    const ids = (await sql<{ id: string }>`select id from assistance_events where collection_id = ${collectionId}::uuid order by distribution_item_id`.execute(tx)).rows;
    const out: AssistanceEventView[] = [];
    for (const e of ids) out.push(await this.assistance.view(tx, e.id));
    return out;
  }

  /** The distribution for a read-only look at its state: locked against concurrent counter updates, refused when closed or cancelled. */
  private async loadDist(tx: Kysely<DB>, countryId: string, id: string): Promise<Dist> {
    const d = (await sql<Dist>`
      select d.id, d.country_id, d.ref_code, d.status, d.program_id, d.unit, d.fund_rule, d.funding_source, trim(d.currency) as currency,
             to_char(d.date, 'YYYY-MM-DD') as date, to_char(d.late_until, 'YYYY-MM-DD') as late_until,
             to_char((now() at time zone c.time_zone)::date, 'YYYY-MM-DD') as today
      from distributions d join countries c on c.id = d.country_id
      where d.id = ${id}::uuid and d.country_id = ${countryId}::uuid for no key update of d`.execute(tx)).rows[0];
    if (!d) throw distributionNotFound();
    return d;
  }

  private async openDist(tx: Kysely<DB>, countryId: string, id: string): Promise<Dist> {
    const d = await this.loadDist(tx, countryId, id);
    if (d.status === 'cancelled') throw new DistributionError('distribution_cancelled', 'This distribution was cancelled, so it cannot be changed. Create a new distribution instead.');
    if (d.status === 'closed') throw new DistributionError('distribution_closed', CLOSED_MESSAGE, { needsPermission: 'approve_overrides' });
    return d;
  }

  private async lockRecipient(tx: Kysely<DB>, countryId: string, distributionId: string, recipientId: string): Promise<Rec> {
    const r = (await sql<Rec>`select r.id, r.household_id, r.person_id, r.station_id, r.status, s.name as station_name, h.ref_code as ref, r.amount_minor::text
      from distribution_recipients r join distribution_stations s on s.id = r.station_id join households h on h.id = r.household_id
      where r.id = ${recipientId}::uuid and r.distribution_id = ${distributionId}::uuid and r.country_id = ${countryId}::uuid for update of r`.execute(tx)).rows[0];
    if (!r || r.status === 'removed') throw recipientNotFound();
    return r;
  }

  /** A held-trust distribution has an assigned-staff list: only those staff, or a Country Manager, record collections on it. */
  private async assertAssigned(tx: Kysely<DB>, ctx: RequestCtx, d: Pick<Dist, 'id' | 'funding_source' | 'ref_code'>, caller: Caller, review?: ReviewTrail): Promise<void> {
    if (d.funding_source !== 'held_trust' || caller.lead) return;
    const ok = (await sql`select 1 from distribution_staff where distribution_id = ${d.id}::uuid and user_id = ${ctx.userId}::uuid`.execute(tx)).rows.length > 0;
    if (!ok) {
      const refusal = () => new DistributionError('staff_not_assigned', `You are not assigned to the distribution ${d.ref_code}, which pays from held zakat, so only its assigned staff or a Country Manager can record collections on it. Ask a Country Manager to add you to its staff.`, { distributionRef: d.ref_code });
      if (!review) throw refusal();
      review.instead('staff_not_assigned', refusal);
    }
  }

  private async assertAssignedId(tx: Kysely<DB>, ctx: RequestCtx, distributionId: string, countryId: string, caller: Caller): Promise<void> {
    const d = (await sql<Pick<Dist, 'id' | 'funding_source' | 'ref_code'>>`select id, funding_source, ref_code from distributions where id = ${distributionId}::uuid and country_id = ${countryId}::uuid`.execute(tx)).rows[0];
    if (!d) throw distributionNotFound();
    await this.assertAssigned(tx, ctx, d, caller);
  }

  private async scanLog(tx: Kysely<DB>, countryId: string, distributionId: string, r: Pick<Rec, 'household_id' | 'station_id'>, result: string, reason: string | null): Promise<void> {
    await sql`insert into scan_log (country_id, distribution_id, household_id, result, station_id, reason)
      values (${countryId}::uuid, ${distributionId}::uuid, ${r.household_id}::uuid, ${result}, ${r.station_id}::uuid, ${reason})`.execute(tx);
  }

  private guarded<T>(ctx: RequestCtx, countryId: string, distributionId: string, fn: (tx: Kysely<DB>, known: Known) => Promise<T>): Promise<T> {
    const known: Known = { distributionId, householdId: null, stationId: null };
    return this.guardedWith(ctx, countryId, known, () => withTx(ctx, (tx) => fn(tx, known)));
  }

  /** Runs the transaction; a refusal of the logged kinds leaves a scan_log row of its own (committed after the rollback). */
  private async guardedWith<T>(ctx: RequestCtx, countryId: string, known: Known, run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (e) {
      if (e instanceof DistributionError && LOGGED.has(e.code) && known.householdId !== null) {
        try {
          await withTx(ctx, (tx) => this.scanLog(tx, countryId, known.distributionId, { household_id: known.householdId!, station_id: known.stationId! }, e.code, (e.getResponse() as { message?: string }).message ?? null));
        } catch (logErr) {
          this.log.warn(`scan_log write failed for ${e.code}: ${(logErr as Error).message}`);
        }
      }
      throw e;
    }
  }
}
