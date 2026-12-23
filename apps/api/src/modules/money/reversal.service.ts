import { ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { sql, type Kysely, type RawBuilder } from 'kysely';
import {
  Money, type CurrencyCode, type FundingSource, type JournalKind, type Page, type PageQuery, type ReversalDecisionInput,
  type ReversalRequestInput, type ReversalTarget,
} from '@bms/shared';
import type { DB } from '../../platform/db';
import { pgCode } from '../../platform/errors';
import { decodeKeyCursor, toKeyPage } from '../../platform/pagination';
import { withTx, type RequestCtx } from '../../platform/tx';
import { DistributionError } from '../distributions/distributions.errors';
import { LedgerService, type AccountKind, type Line } from './ledger.service';
import { mapLedgerError } from './money.errors';

/** The two approval sides of plan call 10, and the role that fills each. */
export type ApprovalSide = 'manager' | 'finance';
export type ApproverRole = 'country_manager' | 'finance';
export const SIDE_ROLE: Record<ApprovalSide, ApproverRole> = { manager: 'country_manager', finance: 'finance' };
const ROLE_LABEL: Record<ApproverRole, string> = { country_manager: 'Country Manager', finance: 'Finance' };
export type ReversalStatus = 'open' | 'done' | 'rejected';

/** Amounts are decimal strings in the currency's digits (Money.toString). */
export interface ReversalView {
  id: string;
  status: ReversalStatus;
  target: ReversalTarget;
  targetId: string;
  reason: string;
  /** What is reversed. kind 'event' or the journal kind; for a journal, amount is its first person-account line (the effect on the person's balance). */
  original: {
    kind: 'event' | JournalKind;
    fundingSource: FundingSource | null;
    amount: string;
    currency: CurrencyCode;
    usdAmount: string | null;
    date: string;
    person: { id: string; nameAr: string | null; nameEn: string | null; householdRefCode: string | null };
  };
  /** The approvals this reversal needs (plan call 10). */
  needs: ApproverRole[];
  /** The approvals still missing while open. */
  waitingFor: ApproverRole[];
  approvals: { manager: { by: string; at: string } | null; finance: { by: string; at: string } | null };
  rejected: { by: string; at: string; comment: string } | null;
  requestedBy: string;
  reversalEventId: string | null;
  reversalJournalId: string | null;
  createdAt: string;
  updatedAt: string;
}

/** The caller's approval powers in the request's country. */
export interface ApproverPowers { manager: boolean; finance: boolean }

interface Row {
  id: string; status: ReversalStatus; target: ReversalTarget; event_id: string | null; journal_id: string | null; reason: string;
  needs_manager: boolean; needs_finance: boolean; manager_approved_by: string | null; manager_approved_at: Date | null;
  finance_approved_by: string | null; finance_approved_at: Date | null; rejected_by: string | null; rejected_at: Date | null;
  reject_comment: string | null; reversal_event_id: string | null; reversal_journal_id: string | null; requested_by: string;
  created_at: Date; updated_at: Date; stamp: string;
  o_kind: 'event' | JournalKind; funding_source: FundingSource | null; amount_minor: string; currency: CurrencyCode; usd_amount_minor: string | null;
  o_date: string; person_id: string; name_ar: string | null; name_en: string | null; ref_code: string | null;
}

// Everything a view needs, for the rows `where` selects (alias r = reversal_requests).
const selectViews = (where: RawBuilder<unknown>, order: RawBuilder<unknown>, limit: number) => sql<Row>`
  select r.id, r.status, r.target, r.event_id, r.journal_id, r.reason, r.needs_manager, r.needs_finance, r.manager_approved_by,
         r.manager_approved_at, r.finance_approved_by, r.finance_approved_at, r.rejected_by, r.rejected_at, r.reject_comment,
         r.reversal_event_id, r.reversal_journal_id, r.requested_by, r.created_at, r.updated_at, r.created_at::text as stamp,
         coalesce(j.kind, 'event') as o_kind, e.funding_source,
         coalesce(e.amount_minor, jl.amount_minor)::text as amount_minor, trim(coalesce(e.currency, jl.currency)) as currency,
         e.usd_amount_minor::text as usd_amount_minor,
         to_char(coalesce(e.event_date, (j.created_at at time zone c.time_zone)::date), 'YYYY-MM-DD') as o_date,
         p.id as person_id, p.name_ar, p.name_en, h.ref_code
  from reversal_requests r
  join countries c on c.id = r.country_id
  left join assistance_events e on e.id = r.event_id
  left join ledger_journals j on j.id = r.journal_id
  left join lateral (select le.amount_minor, le.currency from ledger_entries le join ledger_accounts a on a.id = le.account_id
                      where le.journal_id = j.id and a.person_id is not null order by le.id limit 1) jl on true
  join persons p on p.id = coalesce(e.person_id, j.person_id)
  join households h on h.id = p.household_id
  where ${where}
  order by ${order}
  limit ${limit}`;

const iso = (d: Date | null) => (d ? d.toISOString() : null);

function toView(r: Row): ReversalView {
  const needs: ApproverRole[] = [...(r.needs_manager ? ['country_manager' as const] : []), ...(r.needs_finance ? ['finance' as const] : [])];
  const waitingFor = r.status !== 'open' ? [] : missingSides(r).map((s) => SIDE_ROLE[s]);
  return {
    id: r.id, status: r.status, target: r.target, targetId: (r.event_id ?? r.journal_id)!, reason: r.reason,
    original: {
      kind: r.o_kind, fundingSource: r.funding_source, amount: Money.fromMinor(BigInt(r.amount_minor), r.currency).toString(), currency: r.currency,
      usdAmount: r.usd_amount_minor === null ? null : Money.fromMinor(BigInt(r.usd_amount_minor), 'USD').toString(), date: r.o_date,
      person: { id: r.person_id, nameAr: r.name_ar, nameEn: r.name_en, householdRefCode: r.ref_code },
    },
    needs, waitingFor,
    approvals: {
      manager: r.manager_approved_by ? { by: r.manager_approved_by, at: iso(r.manager_approved_at)! } : null,
      finance: r.finance_approved_by ? { by: r.finance_approved_by, at: iso(r.finance_approved_at)! } : null,
    },
    rejected: r.rejected_by ? { by: r.rejected_by, at: iso(r.rejected_at)!, comment: r.reject_comment! } : null,
    requestedBy: r.requested_by, reversalEventId: r.reversal_event_id, reversalJournalId: r.reversal_journal_id,
    createdAt: r.created_at.toISOString(), updatedAt: r.updated_at.toISOString(),
  };
}

function missingSides(r: Pick<Row, 'needs_manager' | 'needs_finance' | 'manager_approved_by' | 'finance_approved_by'>): ApprovalSide[] {
  return [
    ...(r.needs_manager && !r.manager_approved_by ? ['manager' as const] : []),
    ...(r.needs_finance && !r.finance_approved_by ? ['finance' as const] : []),
  ];
}

// ---- refusals: a stable `error` code, an English `message` saying why and who can proceed, and the structured fields
// the web needs to say the same in the user's language.
const notReversible = (what: 'event' | 'journal') => new UnprocessableEntityException({
  error: 'not_reversible', targetKind: what,
  message: `This ${what} is itself a reversal, so it cannot be reversed. To restore the original entry, record it again.`,
});
const alreadyReversed = (what: 'event' | 'journal') => new UnprocessableEntityException({
  error: 'already_reversed', targetKind: what, message: `This ${what} has already been reversed. There is nothing left to reverse.`,
});
const useEvent = (eventId: string | null) => new UnprocessableEntityException({
  error: 'use_event', eventId,
  message: 'This journal pays for an assistance event. Request a reversal of that event instead; reversing the event also reverses this journal.',
});
const reversalOpen = (openRequestId: string | null) => new ConflictException({
  error: 'reversal_open', openRequestId,
  message: 'This entry already has an open reversal request. Approve or reject that request instead of opening a new one.',
});
const reversalClosed = (status: ReversalStatus | null) => new ConflictException({
  error: 'reversal_closed', status,
  message: `This reversal request is already ${status ?? 'closed'}, so there is nothing left to decide. Open a new request if the entry still needs reversing.`,
});
const ownEntry = (createdKind: 'event' | 'journal', approverRole: ApproverRole) => new ForbiddenException({
  error: 'own_entry', createdKind, approverRole,
  message: `You created this ${createdKind}, so you can't approve or reject its reversal. Another ${ROLE_LABEL[approverRole]} ${approverRole === 'finance' ? 'user ' : ''}must decide it.`,
});
const sameApprover = (approvedSide: ApprovalSide, missingRole: ApproverRole | null) => new ForbiddenException({
  error: 'same_approver', approvedSide, missingRole,
  message: `This reversal needs both a Country Manager and a Finance approval, from two different people. You already approved it as ${ROLE_LABEL[SIDE_ROLE[approvedSide]]}; `
    + `another person with ${ROLE_LABEL[missingRole ?? (approvedSide === 'manager' ? 'finance' : 'country_manager')]} access must approve the other side.`,
});
const receiptSpent = (kind: JournalKind) => new ConflictException({
  error: 'receipt_spent', journalKind: kind,
  message: `Part of this ${kind === 'opening_balance' ? 'opening balance' : 'receipt'} has already been spent. Reverse those spends first, then reverse the ${kind === 'opening_balance' ? 'opening balance' : 'receipt'}.`,
});

const closedReceipt = (kind: JournalKind) => {
  const what = kind === 'opening_balance' ? 'opening balance' : 'receipt';
  return new ConflictException({
    error: 'account_closed', journalKind: kind, reason: 'held_account_closed',
    message: `This person's held-zakat account was closed when their last wakalah was revoked and the balance was paid out, so this ${what} `
      + 'can no longer be reversed: the money it brought in has already left the account with that payout.',
  });
};
const notFound = (what: 'event' | 'journal' | 'reversal') => new NotFoundException({
  error: `${what}_not_found`,
  message: what === 'reversal'
    ? 'This reversal request does not exist in the selected country. Check the country you are working in.'
    : `This ${what} does not exist in the selected country. Check the country you are working in.`,
});

/** The caller holds no permission for a side that is still missing: say which approval is awaited and why theirs is not. */
function waitingForOther(missingRole: ApproverRole | null, yourSide: ApprovalSide, yourSideState: 'not_needed' | 'already_approved', targetKind: ReversalTarget): ForbiddenException {
  const what = targetKind === 'journal' ? 'a ledger journal that pays for no assistance event' : 'aid paid from the general fund';
  const why = yourSideState === 'already_approved'
    ? `The ${ROLE_LABEL[SIDE_ROLE[yourSide]]} approval has already been given by another person.`
    : `${ROLE_LABEL[SIDE_ROLE[yourSide]]} approval is not needed for ${what}.`;
  return new ForbiddenException({
    error: 'waiting_for_other_side', missingRole, yourSide, yourSideState,
    message: missingRole ? `This reversal is waiting for a ${ROLE_LABEL[missingRole]} approval. ${why}` : `This reversal is not waiting for any approval. ${why}`,
  });
}

/**
 * Database refusals of 0030/0032. The API pre-checks each of them with the same refusal; this covers races. The decide
 * refusals carry their fields as JSON in the error's DETAIL.
 */
export function mapReversalError(e: unknown): unknown {
  const code = pgCode(e);
  const msg = (e as Error | null)?.message ?? '';
  const d = ((): Record<string, string | null> => {
    try {
      return JSON.parse((e as { detail?: string }).detail ?? '{}') as Record<string, string | null>;
    } catch {
      return {};
    }
  })();
  const target = /journal/.test(msg) ? 'journal' : 'event';
  if (code === '23505' && /^reversal_requests_open_/.test((e as { constraint?: string }).constraint ?? '')) return reversalOpen(null);
  if (code === 'BR422' && /^reversal_not_reversible:/.test(msg)) return notReversible(target);
  if (code === 'BR422' && /^already_reversed:/.test(msg)) return alreadyReversed(target);
  if (code === 'BR422' && /^use_event:/.test(msg)) return useEvent(null);
  if (code === 'BR409' && /^reversal_closed:/.test(msg)) return reversalClosed((d.status as ReversalStatus | undefined) ?? null);
  if (code === 'BR409' && /^side_done:/.test(msg)) {
    return waitingForOther((d.missingRole as ApproverRole | null) ?? null, (d.yourSide as ApprovalSide) ?? 'manager',
      (d.yourSideState as 'not_needed' | 'already_approved') ?? 'already_approved', (d.targetKind as ReversalTarget) ?? 'event');
  }
  if (code === 'BR403' && /^own_entry:/.test(msg)) return ownEntry((d.createdKind as ReversalTarget) ?? 'event', (d.approverRole as ApproverRole) ?? 'country_manager');
  if (code === 'BR403' && /^same_approver:/.test(msg)) return sameApprover((d.approvedSide as ApprovalSide) ?? 'manager', (d.missingRole as ApproverRole | null) ?? null);
  if (code === 'P0002' && /^reversal request/.test(msg)) return notFound('reversal');
  return mapLedgerError(e);
}

@Injectable()
export class ReversalService {
  constructor(@Inject(LedgerService) private readonly ledger: LedgerService) {}

  /** Opens a request (plan call 10: the database sets which approvals it needs from the target). Any requester may later approve, unless they created the entry. */
  async request(ctx: RequestCtx, countryId: string, input: ReversalRequestInput): Promise<ReversalView> {
    return this.run(ctx, (tx) => this.requestIn(tx, countryId, input));
  }

  /** request, in the caller's transaction (the collected-twice review opens its requests inside its own). */
  async requestIn(tx: Kysely<DB>, countryId: string, input: ReversalRequestInput): Promise<ReversalView> {
    {
      if (input.target === 'event') {
        const r = await sql<{ reverses_event_id: string | null; status: string }>`
          select reverses_event_id, status from assistance_events where id = ${input.targetId}::uuid and country_id = ${countryId}::uuid`.execute(tx);
        const e = r.rows[0];
        if (!e) throw notFound('event');
        if (e.reverses_event_id) throw notReversible('event');
        if (e.status !== 'recorded') throw alreadyReversed('event');
        this.refuseSettled(await this.lockCollectionChain(tx, input.targetId, false));
      } else {
        const r = await sql<{ kind: JournalKind; event_id: string | null; reversed: boolean }>`
          select kind, event_id, exists (select 1 from ledger_journals x where x.reverses_journal_id = j.id) as reversed
          from ledger_journals j where id = ${input.targetId}::uuid and country_id = ${countryId}::uuid`.execute(tx);
        const j = r.rows[0];
        if (!j) throw notFound('journal');
        if (j.event_id) throw useEvent(j.event_id);
        if (j.kind === 'reversal') throw notReversible('journal');
        if (j.reversed) throw alreadyReversed('journal');
      }
      const col = input.target === 'event' ? sql`event_id` : sql`journal_id`;
      const open = await sql<{ id: string }>`select id from reversal_requests where ${col} = ${input.targetId}::uuid and status = 'open'`.execute(tx);
      if (open.rows[0]) throw reversalOpen(open.rows[0].id);
      const ins = await sql<{ id: string }>`
        insert into reversal_requests (country_id, target, ${col}, reason, needs_manager, needs_finance)
        values (${countryId}::uuid, ${input.target}, ${input.targetId}::uuid, ${input.reason}, false, false)
        returning id`.execute(tx);
      return this.view(tx, ins.rows[0]!.id);
    }
  }

  /**
   * One decision. The side is picked from what is still missing and what the caller may approve (manager first, one side
   * per call). The last approval posts the reversal in this transaction: the reversal event and mark_event_reversed, and
   * the reversal journal (a restored amount on a closed held account goes to payout_due, plan call 11).
   */
  async decide(ctx: RequestCtx, countryId: string, id: string, input: ReversalDecisionInput, can: ApproverPowers): Promise<ReversalView> {
    return this.run(ctx, (tx) => this.decideIn(tx, ctx, countryId, id, input, can));
  }

  /** decide, in the caller's transaction. `aidMoved`: the caller records the same aid as sadaqah next, so the collection stands. */
  async decideIn(tx: Kysely<DB>, ctx: RequestCtx, countryId: string, id: string, input: ReversalDecisionInput, can: ApproverPowers, aidMoved = false): Promise<ReversalView> {
    {
      const r = await this.row(tx, sql`r.id = ${id}::uuid and r.country_id = ${countryId}::uuid`);
      if (!r) throw notFound('reversal');
      if (r.status !== 'open') throw reversalClosed(r.status);
      const missing = missingSides(r);
      const side = missing.find((s) => can[s]);

      const creators = await sql<{ created_by: string }>`
        select created_by from assistance_events where id = ${r.event_id}::uuid
        union select ce.staff_user_id from assistance_events e join collection_events ce on ce.id = e.collection_id where e.id = ${r.event_id}::uuid
        union select created_by from ledger_journals where id = ${r.journal_id}::uuid or event_id = ${r.event_id}::uuid`.execute(tx);
      if (creators.rows.some((c) => c.created_by === ctx.userId)) {
        throw ownEntry(r.target, SIDE_ROLE[side ?? missing[0] ?? (r.needs_manager ? 'manager' : 'finance')]);
      }
      if (r.manager_approved_by === ctx.userId || r.finance_approved_by === ctx.userId) {
        const approved: ApprovalSide = r.manager_approved_by === ctx.userId ? 'manager' : 'finance';
        throw sameApprover(approved, missing[0] ? SIDE_ROLE[missing[0]] : null);
      }
      if (!side) {
        const yourSide: ApprovalSide = can.manager ? 'manager' : 'finance';
        const needed = yourSide === 'manager' ? r.needs_manager : r.needs_finance;
        throw waitingForOther(missing[0] ? SIDE_ROLE[missing[0]] : null, yourSide, needed ? 'already_approved' : 'not_needed', r.target);
      }

      // before the request itself is locked: a held-zakat decision takes the distribution first and the request last
      if (r.event_id) await this.lockCollectionChain(tx, r.event_id, true);
      const d = await sql<{ s: 'open' | 'ready' | 'rejected' }>`
        select app.decide_reversal(${id}::uuid, ${side}, ${input.decision}, ${input.comment ?? null}) as s`.execute(tx);
      if (d.rows[0]!.s === 'ready') await this.post(tx, ctx, r, aidMoved);
      return this.view(tx, id);
    }
  }

  /** Keyset list of one status: open oldest first (the Needs review Money tab), done and rejected newest first. */
  async list(ctx: RequestCtx, countryId: string, status: ReversalStatus, page: PageQuery & { cursor?: string }): Promise<Page<ReversalView>> {
    const after = decodeKeyCursor(page.cursor, 1);
    const asc = status === 'open';
    return withTx(ctx, async (tx) => {
      const cursor = after
        ? asc
          ? sql`(r.created_at, r.id) > (${after.values[0]}::timestamptz, ${after.id}::uuid)`
          : sql`(r.created_at, r.id) < (${after.values[0]}::timestamptz, ${after.id}::uuid)`
        : sql`true`;
      const rows = await selectViews(
        sql`r.country_id = ${countryId}::uuid and r.status = ${status} and ${cursor}`,
        asc ? sql`r.created_at asc, r.id asc` : sql`r.created_at desc, r.id desc`,
        page.limit + 1,
      ).execute(tx);
      const out = toKeyPage(rows.rows, page, (r) => [r.stamp]);
      return { items: out.items.map(toView), nextCursor: out.nextCursor };
    });
  }

  /**
   * Posts the reversal journal of `journalId` in the caller's transaction: every line negated; a positive line on a
   * closed held account goes to the person's payout_due account (plan call 11). Reversing a receipt or opening balance
   * whose money is spent is 409 receipt_spent; one whose held account was closed (plan call 11) is 409 account_closed.
   * The database refuses it unless an open request for it is fully approved (0032).
   */
  private async reverseJournal(tx: Kysely<DB>, ctx: RequestCtx, journalId: string, memo?: string): Promise<string> {
    const r = await sql<{ kind: JournalKind; person_id: string; account: AccountKind; owner: string | null; closed: boolean; currency: CurrencyCode; amount_minor: string }>`
      select j.kind, j.person_id, a.kind as account, a.person_id as owner, a.closed_at is not null as closed, trim(e.currency) as currency,
             e.amount_minor::text as amount_minor
      from ledger_entries e join ledger_journals j on j.id = e.journal_id join ledger_accounts a on a.id = e.account_id
      where e.journal_id = ${journalId}::uuid order by e.id`.execute(tx);
    const first = r.rows[0];
    if (!first) throw notFound('journal');
    const lines: Line[] = r.rows.map((l) => {
      const money = Money.fromMinor(-BigInt(l.amount_minor), l.currency);
      const kind: AccountKind = l.account === 'held' && l.closed && money.minor > 0n ? 'payout_due' : l.account;
      return { kind, ...(l.owner ? { personId: l.owner } : {}), money };
    });
    try {
      const { journalId: id } = await this.ledger.post(tx, ctx, {
        kind: 'reversal', personId: first.person_id, reversesJournalId: journalId, lines, ...(memo ? { memo } : {}),
      });
      return id;
    } catch (e) {
      const code = e instanceof ConflictException ? (e.getResponse() as { error?: string }).error : undefined;
      if (first.kind === 'receipt' || first.kind === 'opening_balance') {
        // A closed held account has a zero balance, so the closed check fires before the overdraft would.
        if (code === 'account_closed') throw closedReceipt(first.kind);
        if (code === 'insufficient_balance') throw receiptSpent(first.kind);
      }
      throw e;
    }
  }

  private async post(tx: Kysely<DB>, ctx: RequestCtx, r: Row, aidMoved: boolean): Promise<void> {
    const memo = JSON.stringify({ reversalRequestId: r.id });
    let eventId: string | null = null;
    let journalId: string | null = null;
    if (r.target === 'event') {
      this.refuseSettled(await this.lockCollectionChain(tx, r.event_id!, true));
      // The reversal event: the original's details, rate and pending flag, amounts negated, the other flags clear.
      const ins = await sql<{ id: string }>`
        insert into assistance_events (
          country_id, household_id, person_id, collected_by_person_id, program_id, type, type_other, method, item, quantity,
          amount_minor, currency, fund, funding_source, event_date, eligibility_id, wakalah_id, rate_id, usd_per_unit, usd_amount_minor,
          flag_pending_rate, reverses_event_id)
        select country_id, household_id, person_id, collected_by_person_id, program_id, type, type_other, method, item, quantity,
               -amount_minor, currency, fund, funding_source, event_date, eligibility_id, wakalah_id, rate_id, usd_per_unit, -usd_amount_minor,
               flag_pending_rate, id
        from assistance_events where id = ${r.event_id}::uuid
        returning id`.execute(tx);
      eventId = ins.rows[0]!.id;
      await sql`select app.mark_event_reversed(${r.event_id}::uuid)`.execute(tx);
      if (!aidMoved) await this.collectionReversed(tx, r);
      const spend = await sql<{ id: string }>`select id from ledger_journals where event_id = ${r.event_id}::uuid`.execute(tx);
      if (spend.rows[0]) journalId = await this.reverseJournal(tx, ctx, spend.rows[0].id, memo);
    } else {
      journalId = await this.reverseJournal(tx, ctx, r.journal_id!, memo);
    }
    await sql`select app.complete_reversal(${r.id}::uuid, ${eventId}::uuid, ${journalId}::uuid)`.execute(tx);
  }

  /**
   * Takes the locks a collection takes, in the same order (distribution, then recipient; the definer locks the collection after), before anything
   * of the reversal is written, so a collection and a reversal of the same recipient never wait on each other in a cycle.
   */
  private async lockCollectionChain(tx: Kysely<DB>, eventId: string, withRecipient: boolean): Promise<{ status: string; ref_code: string } | undefined> {
    const c = (await sql<{ distribution_id: string; recipient_id: string }>`
      select distribution_id, recipient_id from collection_events where id = ${this.collectionOf(eventId)}`.execute(tx)).rows[0];
    if (!c) return undefined;
    const d = (await sql<{ status: string; ref_code: string }>`select status, ref_code from distributions where id = ${c.distribution_id}::uuid for no key update`.execute(tx)).rows[0];
    if (withRecipient) await sql`select 1 from distribution_recipients where id = ${c.recipient_id}::uuid for update`.execute(tx);
    return d;
  }

  /** The collection an event came from; for aid moved to sadaqah (held zakat, or a second collection), that of the zakat event the sadaqah event replaced. */
  private collectionOf(eventId: string | null): RawBuilder<unknown> {
    return sql`(select coalesce(e.collection_id, (select o.collection_id from field_held_journals j join assistance_events o on o.id = j.event_id where j.sadaqah_event_id = e.id),
        (select x.collection_id from duplicate_decisions x where e.id = any (x.sadaqah_event_ids)))
      from assistance_events e where e.id = ${eventId}::uuid)`;
  }

  /**
   * A closed distribution has its partner allocation stored; a reversal now would make that untrue. Asked and approved under the lock.
   * A cancelled one stores none, and aid sent late by a phone must still be correctable there.
   */
  private refuseSettled(d: { status: string; ref_code: string } | undefined): void {
    if (d?.status === 'closed') {
      throw new DistributionError('distribution_closed',
        `Distribution ${d.ref_code} is closed, so this collection cannot be reversed. Ask a Country Manager to reopen the distribution, then request the reversal again.`,
        { needsPermission: 'approve_overrides' });
    }
  }

  /**
   * A distribution event reversed: once every event of its collection is reversed, the collection is recorded as reversed
   * (collection_reversals, then app.mark_collection_reversed, which puts the recipient back to waiting when no other collection of
   * theirs stands, so a corrected one can follow). A collection with items still standing stays as it is, and so does one whose aid
   * was moved to sadaqah, until that sadaqah event is reversed too: the family received it.
   */
  private async collectionReversed(tx: Kysely<DB>, r: Row): Promise<void> {
    const c = (await sql<{ collection_id: string | null; country_id: string }>`
      select ${this.collectionOf(r.event_id)} as collection_id, country_id from assistance_events where id = ${r.event_id}::uuid`.execute(tx)).rows[0];
    if (!c?.collection_id) return;
    const left = (await sql<{ n: string }>`select count(*)::text as n from assistance_events e
      where e.collection_id = ${c.collection_id}::uuid and e.reverses_event_id is null
        and (e.status <> 'reversed' or exists (
          select 1 from field_held_journals j join assistance_events m on m.id = j.sadaqah_event_id where j.event_id = e.id and m.status <> 'reversed')
          or exists (select 1 from duplicate_decisions x join assistance_events m on m.id = any (x.sadaqah_event_ids)
            where x.collection_id = e.collection_id and m.status <> 'reversed'))`.execute(tx)).rows[0]!;
    if (Number(left.n) > 0) return;
    const ids = (await sql<{ id: string }>`select x.id from assistance_events x join assistance_events o on o.id = x.reverses_event_id
      where o.collection_id = ${c.collection_id}::uuid order by x.created_at, x.id`.execute(tx)).rows.map((x) => x.id);
    await sql`insert into collection_reversals (country_id, collection_id, reversal_event_ids, reason)
      values (${c.country_id}::uuid, ${c.collection_id}::uuid, ${ids}::uuid[], ${r.reason})`.execute(tx);
    await sql`select app.mark_collection_reversed(${c.collection_id}::uuid)`.execute(tx);
  }

  private async row(tx: Kysely<DB>, where: RawBuilder<unknown>): Promise<Row | undefined> {
    return (await selectViews(where, sql`r.id`, 1).execute(tx)).rows[0];
  }

  private async view(tx: Kysely<DB>, id: string): Promise<ReversalView> {
    return toView((await this.row(tx, sql`r.id = ${id}::uuid`))!);
  }

  private async run<T>(ctx: RequestCtx, fn: (tx: Kysely<DB>) => Promise<T>): Promise<T> {
    try {
      return await withTx(ctx, fn);
    } catch (e) {
      throw mapReversalError(e);
    }
  }
}
