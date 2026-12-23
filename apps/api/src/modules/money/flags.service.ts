import { ForbiddenException, HttpException, Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import {
  Money, type EventFlag, type HeldDecision, type HeldReviewInput, type Page, type PageQuery, type ResolveFlagInput, type ReviewReason,
} from '@bms/shared';
import type { DB } from '../../platform/db';
import { pgCode } from '../../platform/errors';
import { decodeKeyCursor, toKeyPage } from '../../platform/pagination';
import { permissionDenied } from '../../platform/permission';
import { withTx, type RequestCtx } from '../../platform/tx';
import { checkEvent } from './assistance.checks';
import { AssistanceService, eventCols, toEventView, type AssistanceEventView, type EventRow } from './assistance.service';
import { LedgerService } from './ledger.service';
import { HeldReviewError } from './money.errors';
import { mapReversalError, ReversalService } from './reversal.service';

/** Where held zakat handed over offline stands: waiting for the Country Manager, for Finance, or refused and still to be corrected. */
export type HeldState = 'held' | 'approved' | 'rejected';
interface NamedUser { id: string; nameAr: string | null; nameEn: string | null }

/** A flagged event as the Needs review Money tab lists it: the event view plus who it is for, the household and the program. */
export interface FlaggedEventView extends AssistanceEventView {
  person: { id: string; nameAr: string | null; nameEn: string | null };
  householdRefCode: string | null;
  program: { id: string; nameAr: string; nameEn: string };
  /** The codes of the checks that failed when the server received it (texts `review.money.reason.<code>`). */
  reviewReasons: ReviewReason[];
  /** The staff member who gave the aid; on a handover sent by a hub that is not `createdBy`. */
  recordedBy: NamedUser | null;
  /** Only for held zakat handed over offline whose spend is not in the ledger. */
  heldState?: HeldState;
  /** The Country Manager who approved it for Finance, and why. */
  approvedBy?: (NamedUser & { reason: string }) | null;
  approvedByMe?: boolean;
  /** The handover came from a phone whose clock was far from the server's (over 72 hours behind or 10 minutes ahead). */
  clockGap: boolean;
}

/** The caller's powers in the country: approve_overrides (Country Manager) and ledger_record_spend (Finance). */
export interface FlagPowers { manager: boolean; finance: boolean }

interface FlaggedRow extends EventRow {
  held_state: HeldState | null; held_manager: string | null; held_reason: string | null; manager_ar: string | null; manager_en: string | null;
  review_reasons: ReviewReason[]; staff_id: string | null; staff_ar: string | null; staff_en: string | null;
  name_ar: string | null; name_en: string | null; ref_code: string | null; program_name_ar: string; program_name_en: string; stamp: string; clock_gap: boolean;
}

/** The event of a held journal as decideHeld reads it, under its locks. */
interface HeldRow extends EventRow {
  rate_id: string | null; wakalah_id: string | null; eligibility_id: string | null; collection_id: string; staff_user_id: string;
  held_state: HeldState | 'posted'; held_manager: string | null; duplicate_open: boolean; open_request: string | null;
}

const FLAG_LABEL: Record<EventFlag, string> = { pending_rate: 'pending rate', needs_review: 'needs review', duplicate: 'possible duplicate' };

// ---- refusals: a stable `error` code, an English `message` saying why and who can proceed, and the fields the web needs
// to say the same in the user's language.
const notFound = () => new NotFoundException({
  error: 'event_not_found', message: 'This assistance event does not exist in the selected country. Check the country you are working in.',
});
const useRates = (currency: string, eventDate: string) => new UnprocessableEntityException({
  error: 'use_rates', flag: 'pending_rate', currency, eventDate,
  message: `This event is waiting for a ${currency} rate. The USD value is set automatically when Finance confirms a ${currency} rate `
    + `for ${eventDate} or an earlier date; it cannot be resolved by hand.`,
});
const flagNotSet = (flag: EventFlag) => new UnprocessableEntityException({
  error: 'flag_not_set', flag, message: `This event is not marked "${FLAG_LABEL[flag]}" (any more), so there is nothing to resolve.`,
});
const managerRequired = (flag: EventFlag) => new ForbiddenException({
  error: 'country_manager_required', flag, approverRole: 'country_manager',
  message: `Only a Country Manager can resolve a "${FLAG_LABEL[flag]}" flag. Ask a Country Manager of this country to review it.`,
});
const ownEntry = () => new ForbiddenException({
  error: 'own_entry', createdKind: 'event', approverRole: 'country_manager',
  message: "You logged this event, so you can't resolve its flag. Another Country Manager must review and resolve it.",
});
const useHeldReview = () => new UnprocessableEntityException({
  error: 'held_review_not_available', flag: 'needs_review', fundingSource: 'held_trust',
  message: 'This aid was paid from zakat held in trust, so its flag is not cleared by hand. A Country Manager approves it for Finance, '
    + 'moves it to sadaqah or rejects it, and Finance posts an approved one; the flag clears with that decision.',
});
const zakatNeedsEligibility = () => new UnprocessableEntityException({
  error: 'zakat_needs_eligibility', flag: 'needs_review',
  message: 'This aid was saved as zakat, but the person was not eligible for zakat on that date, so it cannot stay as it is. Ask for a reversal of it, '
    + 'which a Country Manager approves; if the aid was really given, log it again as sadaqah.',
});

// ---- held zakat handed over offline
const heldOwnEntry = (role: 'country_manager' | 'finance') => new ForbiddenException({
  error: 'own_entry', createdKind: 'event', approverRole: role,
  message: `You recorded this handover, so you can't decide it. Another ${role === 'finance' ? 'person with Finance access' : 'Country Manager'} must decide it.`,
});
const STATE_TEXT = {
  held: 'A Country Manager must approve this handover before Finance can post it.',
  approved: 'This handover is already approved. A person with Finance access other than the approver posts or rejects it.',
  posted: 'This handover is already posted to the ledger, so there is nothing left to decide. To correct it, request a reversal of the aid.',
  rejected: 'This handover was already rejected and its spend is never posted. A Country Manager reverses the aid or moves it to sadaqah.',
  reversed: 'This aid was already reversed, so there is nothing left to decide.',
  reversal_open: 'A reversal of this aid is waiting for a Country Manager. Decide that reversal request first.',
} as const;
const heldState = (state: keyof typeof STATE_TEXT) => new HeldReviewError('held_review_state', STATE_TEXT[state], { state });
const duplicateOpen = () => new HeldReviewError('held_duplicate_open',
  'This family collected twice. A Country Manager must first decide the second collection in Needs review, Distributions; nothing else can be done with it until then.');
const heldNotEligible = () => new HeldReviewError('held_not_eligible',
  'The person was not eligible for zakat on the distribution date, so held zakat cannot pay for this aid. Ask a Country Manager to move it to sadaqah or reject it.');
const heldNoWakalah = () => new HeldReviewError('held_no_wakalah',
  'No wakalah in force on the distribution date covers this aid, so held zakat cannot pay for it. Ask a Country Manager to move it to sadaqah or reject it.');
const sameApprover = () => new HeldReviewError('held_same_approver',
  'You approved this handover as Country Manager, so you cannot also post it. A different person with Finance access must do that.');
const balanceTooLow = () => new HeldReviewError('insufficient_balance',
  'The zakat held for this person is less than this aid, so nothing was posted. Finance can record a receipt for them first, or a Country Manager can move this aid to sadaqah.');
const accountClosed = () => new HeldReviewError('account_closed',
  'The held account of this person was paid out and closed, so nothing can be posted to it. A Country Manager can move this aid to sadaqah or reject it.');

/** Database refusals of a held-zakat decision: the guard of 0105 (a race; the API checks first), the ledger, then the reversal. */
function mapHeldError(e: unknown): unknown {
  if (pgCode(e) === 'BR409' && /^held_review_state:/.test((e as Error).message)) return heldState(/reversal request/.test((e as Error).message) ? 'reversal_open' : 'reversed');
  return mapReversalError(e);
}

/** Database refusals of app.resolve_event_flag (0030/0032) that a race can reach after the API's own checks. */
function mapResolveError(e: unknown, flag: EventFlag): unknown {
  const code = pgCode(e);
  const msg = (e as Error | null)?.message ?? '';
  if (code === 'BR422' && /^flag_not_set:/.test(msg)) return flagNotSet(flag);
  if (code === 'P0002' || (code === '42501' && /not in your countries/.test(msg))) return notFound();
  return e;
}

@Injectable()
export class FlagsService {
  constructor(
    @Inject(AssistanceService) private readonly assistance: AssistanceService,
    @Inject(LedgerService) private readonly ledger: LedgerService,
    @Inject(ReversalService) private readonly reversals: ReversalService,
  ) {}

  /**
   * One decision on held zakat that was handed over offline and is not in the ledger yet (completion plan, rules 21 and 22):
   *   approve          a Country Manager confirms the handover for Finance;
   *   post             Finance, another person, posts the spend, and the event leaves Needs review;
   *   reject           nothing is ever posted. The aid is corrected by a reversal (spec section 5), which a Country Manager approves:
   *                    their own rejection reverses it at once, one by Finance opens the request;
   *   move_to_sadaqah  a Country Manager: the zakat event is reversed and the same aid recorded as sadaqah.
   * After a rejection by Finance a Country Manager may still do either of the last two. A second collection first needs its
   * collected-twice decision.
   */
  async decideHeld(ctx: RequestCtx, countryId: string, id: string, input: HeldReviewInput, can: FlagPowers): Promise<AssistanceEventView> {
    const { decision, reason } = input;
    if (decision === 'post' ? !can.finance : decision === 'reject' ? !can.manager && !can.finance : !can.manager) {
      throw permissionDenied(decision === 'post' ? 'ledger_record_spend' : 'approve_overrides', true);
    }
    const asManager = decision !== 'post' && can.manager;
    try {
      return await withTx(ctx, async (tx) => {
        const e = await this.lockHeld(tx, countryId, id);
        if (!e) throw notFound();
        if (e.status !== 'recorded') throw heldState('reversed');
        if (e.held_state === 'posted') throw heldState('posted');
        if (e.duplicate_open) throw duplicateOpen();
        this.refuseState(decision, asManager, e);
        if (e.created_by === ctx.userId || e.staff_user_id === ctx.userId) throw heldOwnEntry(asManager ? 'country_manager' : 'finance');
        if (decision === 'post' && e.held_manager === ctx.userId) throw sameApprover();

        if (decision === 'approve') {
          await this.paidByHeldZakat(tx, countryId, e);
          await sql`update field_held_journals set state = 'approved', manager_id = ${ctx.userId}::uuid, manager_reason = ${reason} where event_id = ${id}::uuid`.execute(tx);
        } else if (decision === 'post') {
          await this.postHeld(tx, ctx, countryId, e, reason);
        } else {
          await this.correctHeld(tx, ctx, countryId, e, input, asManager);
        }
        await sql`select app.audit_business('field_held_decision', ${reason},
          jsonb_build_object('countryId', ${countryId}::uuid, 'eventId', ${id}::uuid, 'decision', ${decision}::text))`.execute(tx);
        return this.assistance.view(tx, id);
      });
    } catch (e) {
      throw mapHeldError(e);
    }
  }

  /**
   * The event of a held journal, with everything a decision reads, under the locks a collection and a reversal take in the same
   * order (distribution, recipient, then the held row), so no two of them decide on the same handover at once.
   */
  private async lockHeld(tx: Kysely<DB>, countryId: string, id: string): Promise<HeldRow | undefined> {
    const c = (await sql<{ distribution_id: string; recipient_id: string }>`
      select ce.distribution_id, ce.recipient_id from field_held_journals j
      join assistance_events e on e.id = j.event_id join collection_events ce on ce.id = e.collection_id
      where j.event_id = ${id}::uuid and j.country_id = ${countryId}::uuid`.execute(tx)).rows[0];
    if (!c) return undefined;
    await sql`select 1 from distributions where id = ${c.distribution_id}::uuid for no key update`.execute(tx);
    await sql`select 1 from distribution_recipients where id = ${c.recipient_id}::uuid for update`.execute(tx);
    await sql`select 1 from field_held_journals where event_id = ${id}::uuid for update`.execute(tx);
    return (await sql<HeldRow>`
      select ${eventCols}, e.rate_id, e.wakalah_id, e.eligibility_id, j.state as held_state, j.manager_id as held_manager, ce.id as collection_id, ce.staff_user_id,
             ce.duplicate and not exists (select 1 from duplicate_decisions x where x.collection_id = ce.id) as duplicate_open,
             (select r.id from reversal_requests r where r.event_id = e.id and r.status = 'open') as open_request
      from assistance_events e join field_held_journals j on j.event_id = e.id join collection_events ce on ce.id = e.collection_id
      where e.id = ${id}::uuid`.execute(tx)).rows[0];
  }

  /** Whether the decision fits where the handover stands. */
  private refuseState(decision: HeldDecision, asManager: boolean, e: HeldRow): void {
    if (decision === 'approve' || decision === 'post') {
      if (e.held_state !== (decision === 'approve' ? 'held' : 'approved')) throw heldState(e.held_state);
      if (e.open_request) throw heldState('reversal_open');
    } else if (!asManager && e.held_state === 'rejected') {
      throw heldState('rejected');
    }
  }

  /**
   * The wakalah scope under which held zakat pays for the aid. The distribution is the authority for the rest, as when it is recorded, so
   * only zakat is checked again: the event relied on an eligibility and a wakalah when it was saved, and the records still show both.
   */
  private async paidByHeldZakat(tx: Kysely<DB>, countryId: string, e: HeldRow) {
    const c = await checkEvent(tx, {
      countryId, personId: e.person_id, collectedByPersonId: e.collected_by_person_id, programId: e.program_id,
      type: e.type, method: e.method, fund: 'zakat', fundingSource: 'held_trust', eventDate: e.event_date,
    }, e.event_date);
    if (!e.eligibility_id || !c.eligibilityId) throw heldNotEligible();
    if (!e.wakalah_id || !c.wakalah) throw heldNoWakalah();
    return c.wakalah.scope;
  }

  private async postHeld(tx: Kysely<DB>, ctx: RequestCtx, countryId: string, e: HeldRow, reason: string): Promise<void> {
    const scope = await this.paidByHeldZakat(tx, countryId, e);
    const money = Money.fromMinor(BigInt(e.amount_minor), e.currency);
    let journalId: string;
    try {
      ({ journalId } = await this.ledger.post(tx, ctx, {
        kind: 'spend', personId: e.person_id, eventId: e.id, scope, ...(e.rate_id ? { rateId: e.rate_id } : {}),
        lines: [{ kind: 'held', money: money.negate() }, { kind: 'zakat_paid_out', money }],
      }));
    } catch (err) {
      const code = err instanceof HttpException ? (err.getResponse() as { error?: string }).error : undefined;
      if (code === 'insufficient_balance') throw balanceTooLow();
      if (code === 'account_closed') throw accountClosed();
      throw err;
    }
    await sql`update field_held_journals set state = 'posted', finance_id = ${ctx.userId}::uuid, finance_reason = ${reason}, journal_id = ${journalId}::uuid
      where event_id = ${e.id}::uuid`.execute(tx);
    await sql`select app.resolve_event_flag(${e.id}::uuid, 'needs_review', ${reason})`.execute(tx);
  }

  /**
   * Ends the wait without a journal and corrects the event by a reversal. A move keeps the handover standing: the family did receive
   * the aid, so the sadaqah event is linked first and the collection is not undone (ReversalService.collectionReversed).
   */
  private async correctHeld(tx: Kysely<DB>, ctx: RequestCtx, countryId: string, e: HeldRow, input: HeldReviewInput, asManager: boolean): Promise<void> {
    const sadaqahId = input.decision === 'move_to_sadaqah'
      ? await this.assistance.copyAsSadaqah(tx, e.id, `Moved to sadaqah from collection ${e.collection_id} (held zakat not charged)`)
      : null;
    if (e.held_state !== 'rejected') {
      await sql`update field_held_journals set state = 'rejected', rejected_by = ${ctx.userId}::uuid, reject_reason = ${input.reason}, sadaqah_event_id = ${sadaqahId}::uuid
        where event_id = ${e.id}::uuid`.execute(tx);
    } else if (sadaqahId) {
      await sql`update field_held_journals set sadaqah_event_id = ${sadaqahId}::uuid where event_id = ${e.id}::uuid`.execute(tx);
    }
    // the reversal asks for at least 10 characters
    const why = input.reason.length >= 10 ? input.reason : `${input.reason} (held zakat review)`;
    const requestId = e.open_request ?? (await this.reversals.requestIn(tx, countryId, { target: 'event', targetId: e.id, reason: why })).id;
    if (asManager) await this.reversals.decideIn(tx, ctx, countryId, requestId, { decision: 'approve' }, { manager: true, finance: false });
  }

  /**
   * Flagged events of the country, oldest first (keyset on created_at, id). Country Managers see every flag; Finance sees
   * pending_rate and held-trust rows; a user holding both sees the union. `flag` narrows to one flag. A reversed event and its
   * reversal row are settled: they are not listed, also while both still wait for a rate.
   */
  async list(ctx: RequestCtx, countryId: string, can: FlagPowers, q: PageQuery & { cursor?: string; flag?: EventFlag }): Promise<Page<FlaggedEventView>> {
    const after = decodeKeyCursor(q.cursor, 1);
    const visible = can.manager ? sql`true` : can.finance ? sql`(e.flag_pending_rate or e.funding_source = 'held_trust')` : sql`false`;
    const flag = q.flag === 'pending_rate' ? sql`e.flag_pending_rate` : q.flag === 'needs_review' ? sql`e.flag_needs_review`
      : q.flag === 'duplicate' ? sql`e.flag_duplicate` : sql`(e.flag_pending_rate or e.flag_needs_review or e.flag_duplicate)`;
    const cursor = after ? sql`(e.created_at, e.id) > (${after.values[0]}::timestamptz, ${after.id}::uuid)` : sql`true`;
    return withTx(ctx, async (tx) => {
      const r = await sql<FlaggedRow>`
        select ${eventCols}, p.name_ar, p.name_en, h.ref_code, pr.name_ar as program_name_ar, pr.name_en as program_name_en,
               j.state as held_state, j.manager_id as held_manager, j.manager_reason as held_reason, m.name_ar as manager_ar, m.name_en as manager_en,
               e.review_reasons, u.id as staff_id, u.name_ar as staff_ar, u.name_en as staff_en, e.created_at::text as stamp,
               coalesce(ce.clock_gap, 'clock_gap' = any (e.review_reasons)) as clock_gap
        from assistance_events e
        left join collection_events ce on ce.id = e.collection_id
        left join field_held_journals j on j.event_id = e.id and j.state <> 'posted'
        left join users m on m.id = j.manager_id
        left join users u on u.id = coalesce(ce.staff_user_id, e.created_by)
        join persons p on p.id = e.person_id
        join households h on h.id = e.household_id
        join programs pr on pr.id = e.program_id
        where e.country_id = ${countryId}::uuid and e.status = 'recorded' and e.reverses_event_id is null
          and (e.flag_pending_rate or e.flag_needs_review or e.flag_duplicate)
          and ${flag} and ${visible} and ${cursor}
        order by e.created_at, e.id
        limit ${q.limit + 1}`.execute(tx);
      const page = toKeyPage(r.rows, q, (x) => [x.stamp]);
      return {
        items: page.items.map((x) => ({
          ...toEventView(x),
          person: { id: x.person_id, nameAr: x.name_ar, nameEn: x.name_en },
          householdRefCode: x.ref_code,
          reviewReasons: x.review_reasons,
          recordedBy: x.staff_id ? { id: x.staff_id, nameAr: x.staff_ar, nameEn: x.staff_en } : null,
          ...(x.held_state ? {
            heldState: x.held_state, approvedByMe: x.held_manager === ctx.userId,
            approvedBy: x.held_manager ? { id: x.held_manager, nameAr: x.manager_ar, nameEn: x.manager_en, reason: x.held_reason! } : null,
          } : {}),
          clockGap: x.clock_gap,
          program: { id: x.program_id, nameAr: x.program_name_ar, nameEn: x.program_name_en },
        })),
        nextCursor: page.nextCursor,
      };
    });
  }

  /**
   * Clears one flag with a reason, through app.resolve_event_flag (an event_resolutions row and an audit entry).
   * pending_rate is never resolved by hand (the sweep sets the USD value when Finance confirms a rate). duplicate and
   * needs_review need a Country Manager who neither logged the event nor gave the aid (a hub sends the handovers of others). Held zakat is decided by decideHeld, a second collection of it
   * in the collected-twice review, and zakat without an eligibility only by a reversal.
   */
  async resolve(ctx: RequestCtx, countryId: string, id: string, input: ResolveFlagInput, can: FlagPowers): Promise<AssistanceEventView> {
    try {
      return await withTx(ctx, async (tx) => {
        const e = await this.event(tx, countryId, id);
        if (!e) throw notFound();
        const set = { pending_rate: e.flag_pending_rate, needs_review: e.flag_needs_review, duplicate: e.flag_duplicate }[input.flag];
        if (!set) throw flagNotSet(input.flag);
        if (input.flag === 'pending_rate') throw useRates(e.currency, e.event_date);
        if (!can.manager) throw managerRequired(input.flag);
        if (e.created_by === ctx.userId || e.staff_user_id === ctx.userId) throw ownEntry();
        if (input.flag === 'needs_review' && e.funding_source === 'held_trust') throw useHeldReview();
        if (input.flag === 'duplicate' && e.funding_source === 'held_trust' && e.collection_id) throw duplicateOpen();
        if (input.flag === 'needs_review' && e.fund === 'zakat' && !e.eligibility_id) throw zakatNeedsEligibility();
        await sql`select app.resolve_event_flag(${id}::uuid, ${input.flag}, ${input.reason})`.execute(tx);
        return this.assistance.view(tx, id);
      });
    } catch (e) {
      throw mapResolveError(e, input.flag);
    }
  }

  private async event(tx: Kysely<DB>, countryId: string, id: string) {
    const r = await sql<{
      currency: string; event_date: string; flag_pending_rate: boolean; flag_duplicate: boolean; flag_needs_review: boolean; created_by: string; funding_source: string;
      fund: string; eligibility_id: string | null; collection_id: string | null; staff_user_id: string | null;
    }>`
      select trim(currency) as currency, to_char(event_date, 'YYYY-MM-DD') as event_date, flag_pending_rate, flag_duplicate, flag_needs_review,
             created_by, funding_source, fund, eligibility_id, collection_id,
             (select ce.staff_user_id from collection_events ce where ce.id = collection_id) as staff_user_id
      from assistance_events where id = ${id}::uuid and country_id = ${countryId}::uuid`.execute(tx);
    return r.rows[0];
  }
}
