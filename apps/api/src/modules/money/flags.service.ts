import { ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { Money } from '@bms/shared';
import { checkEvent } from './assistance.checks';
import { LedgerService } from './ledger.service';
import { mapLedgerError } from './money.errors';
import { sql, type Kysely } from 'kysely';
import { type EventFlag, type Page, type PageQuery, type ResolveFlagInput } from '@bms/shared';
import type { DB } from '../../platform/db';
import { pgCode } from '../../platform/errors';
import { decodeKeyCursor, toKeyPage } from '../../platform/pagination';
import { withTx, type RequestCtx } from '../../platform/tx';
import { AssistanceService, eventCols, toEventView, type AssistanceEventView, type EventRow } from './assistance.service';

/** A flagged event as the Needs review Money tab lists it: the event view plus who it is for, the household and the program. */
export interface FlaggedEventView extends AssistanceEventView {
  person: { id: string; nameAr: string | null; nameEn: string | null };
  householdRefCode: string | null;
  program: { id: string; nameAr: string; nameEn: string };
  /** The handover came from a phone whose clock was far from the server's (over 72 hours behind or 10 minutes ahead). */
  heldState?: 'held' | 'approved' | 'rejected';
  approvedByMe?: boolean;
  clockGap: boolean;
}

/** The caller's powers in the country: approve_overrides (Country Manager) and ledger_record_spend (Finance). */
export interface FlagPowers { manager: boolean; finance: boolean }

interface FlaggedRow extends EventRow {
  held_state: FlaggedEventView['heldState'] | null; held_manager: string | null;
  name_ar: string | null; name_en: string | null; ref_code: string | null; program_name_ar: string; program_name_en: string; stamp: string; clock_gap: boolean;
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
const heldReviewNotAvailable = () => new UnprocessableEntityException({
  error: 'held_review_not_available', flag: 'needs_review', fundingSource: 'held_trust',
  message: 'Reviewing aid paid from zakat held in trust (posting it to the ledger or moving it to sadaqah) arrives with the field app '
    + 'and is not available yet. If this aid should not stand, ask a Country Manager and Finance to reverse the event.',
});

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
  constructor(@Inject(AssistanceService) private readonly assistance: AssistanceService,
    @Inject(LedgerService) private readonly ledger: LedgerService) {}

  async decideHeld(ctx: RequestCtx, country: string, id: string,
    input: { decision: 'approve' | 'post' | 'reject'; reason: string }, can: FlagPowers) {
    const manager = input.decision === 'approve';
    if (manager ? !can.manager : !can.finance) throw new ForbiddenException();
    try {
      return await withTx(ctx, async tx => {
        const held = (await sql<{state: string; manager_id: string | null}>`
          select state,manager_id from field_held_journals where country_id=${country}::uuid and event_id=${id}::uuid
          for update`.execute(tx)).rows[0];
        if (!held) throw notFound();
        if (held.state !== (manager ? 'held' : 'approved')) throw new ConflictException({error:'held_review_state'});
        const e = (await sql<EventRow & {rate_id: string | null; wakalah_id: string | null; eligibility_id: string | null}>`
          select ${eventCols}, e.rate_id, e.wakalah_id, e.eligibility_id from assistance_events e
          where e.id=${id}::uuid and e.country_id=${country}::uuid and e.flag_needs_review and e.status='recorded'`.execute(tx)).rows[0];
        if (!e || e.journal_id) throw new ConflictException({error:'held_review_state'});
        if (e.created_by === ctx.userId || held.manager_id === ctx.userId) throw ownEntry();
        if (manager) {
          await sql`update field_held_journals set state='approved', manager_id=${ctx.userId}::uuid,
            manager_reason=${input.reason} where event_id=${id}::uuid`.execute(tx);
        } else {
          let journal: string | null = null;
          if (input.decision === 'post') {
            const check = await checkEvent(tx, {
              countryId:country, personId:e.person_id, collectedByPersonId:e.collected_by_person_id, programId:e.program_id,
              type:e.type, method:e.method, fund:'zakat', fundingSource:'held_trust', eventDate:e.event_date,
            }, e.event_date);
            if (e.flag_duplicate || !check.found || check.blocking.length || !check.wakalah ||
                check.wakalah.id !== e.wakalah_id || !e.eligibility_id || check.eligibilityId !== e.eligibility_id) {
              throw new ConflictException({error:'held_review_checks'});
            }
            const money = Money.fromMinor(BigInt(e.amount_minor),e.currency);
            journal = (await this.ledger.post(tx,ctx,{
              kind:'spend', personId:e.person_id, eventId:id, scope:check.wakalah.scope,
              ...(e.rate_id ? {rateId:e.rate_id} : {}),
              lines:[{kind:'held',money:money.negate()},{kind:'zakat_paid_out',money}],
            })).journalId;
          }
          await sql`update field_held_journals set state=${journal ? 'posted' : 'rejected'},
            finance_id=${ctx.userId}::uuid, finance_reason=${input.reason}, journal_id=${journal}::uuid
            where event_id=${id}::uuid`.execute(tx);
          // A rejected spend remains visible for an event correction. Never
          // clear its review flag or silently change the original fund.
          if (journal) await sql`select app.resolve_event_flag(${id}::uuid,'needs_review',${input.reason})`.execute(tx);
        }
        await sql`select app.audit_business('field_held_decision','Held journal decision',
          jsonb_build_object('eventId',${id}::uuid,'decision',${input.decision}::text))`.execute(tx);
        return this.assistance.view(tx,id);
      });
    } catch (error) { throw mapLedgerError(error); }
  }

  /**
   * Flagged events of the country, oldest first (keyset on created_at, id). Country Managers see every flag; Finance sees
   * pending_rate and held-trust rows; a user holding both sees the union. `flag` narrows to one flag.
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
               j.state as held_state, j.manager_id as held_manager, e.created_at::text as stamp,
               coalesce((select ce.clock_gap from collection_events ce where ce.id = e.collection_id), false) as clock_gap
        from assistance_events e
        left join field_held_journals j on j.event_id=e.id and j.state <> 'posted' and e.status='recorded'
        join persons p on p.id = e.person_id
        join households h on h.id = e.household_id
        join programs pr on pr.id = e.program_id
        where e.country_id = ${countryId}::uuid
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
          ...(x.held_state ? {heldState:x.held_state, approvedByMe:x.held_manager === ctx.userId} : {}),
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
   * needs_review need a Country Manager who did not log the event; a held-trust needs_review waits for 3c (plan call 12).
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
        if (e.created_by === ctx.userId) throw ownEntry();
        if (input.flag === 'needs_review' && e.funding_source === 'held_trust') throw heldReviewNotAvailable();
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
    }>`
      select trim(currency) as currency, to_char(event_date, 'YYYY-MM-DD') as event_date, flag_pending_rate, flag_duplicate, flag_needs_review,
             created_by, funding_source
      from assistance_events where id = ${id}::uuid and country_id = ${countryId}::uuid`.execute(tx);
    return r.rows[0];
  }
}
