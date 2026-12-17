import { Inject, Injectable } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import { Money, type DuplicateDecisionInput, type DuplicateOutcome, type DuplicateReason, type Page, type PageQuery } from '@bms/shared';
import type { DB } from '../../platform/db';
import { pgCode } from '../../platform/errors';
import { decodeKeyCursor, toKeyPage } from '../../platform/pagination';
import { withTx, type RequestCtx } from '../../platform/tx';
import { FILE_STORE, type FileStore } from '../families/file-store';
import { mapReversalError, ReversalService } from '../money/reversal.service';
import { collectionFileLinks, type CollectionFileLinks } from './collection-files';
import { DistributionError } from './distributions.errors';

export type ReviewKind = 'duplicate' | 'override' | 'missing_sheet';

/** One line of the distribution part of Needs review. `id` is the collection (duplicate), the recipient (override) or the distribution (missing_sheet). */
export interface DistributionReviewItem {
  kind: ReviewKind;
  id: string;
  distributionId: string;
  distributionRef: string;
  distributionTitle: string;
  householdId: string | null;
  householdRef: string | null;
  headNameAr: string | null;
  headNameEn: string | null;
  /** When it happened: the handover, the override, or the close. */
  at: string;
  /** The override reason as the Country Manager gave it (a duplicate) or the Case Worker chose it (an override). */
  reason: string | null;
}

export interface CollectionItemView { eventId: string; type: string; method: string; amount: string; currency: string; fund: 'zakat' | 'sadaqah'; status: 'recorded' | 'reversed'; item: string | null; quantity: number | null }
export interface CollectionDetail {
  id: string;
  receivedAt: string;
  deviceTime: string;
  late: boolean;
  /** Made on the server's side of a screen (`online`) or on a phone without a connection and sent later (`offline`). */
  mode: 'online' | 'offline';
  /** How the family acknowledged a cash handover made on a phone. */
  receipt: 'signature' | 'thumbprint' | 'paper' | null;
  /** The phone's clock was far from the server's when it was sent (over 72 hours behind or 10 minutes ahead): the times above are the phone's. */
  clockGap: boolean;
  duplicate: boolean;
  reversed: boolean;
  overrideReason: string | null;
  station: { id: string; name: string };
  staff: { id: string; name: string | null };
  collectedBy: { personId: string; nameAr: string | null; nameEn: string | null };
  items: CollectionItemView[];
  /** Five-minute links to the signature and the thumbprint photo, only for a viewer who holds `records`, and only once uploaded. */
  files: CollectionFileLinks;
}
export interface DecisionView {
  id: string;
  collectionId: string;
  outcome: DuplicateOutcome;
  reason: DuplicateReason | null;
  note: string | null;
  decidedBy: string;
  decidedAt: string;
  /** The 3a reversal requests this decision opened and approved (move and reverse), in item order. */
  reversalRequestIds: string[];
  /** The sadaqah events a move created, in item order (none when the duplicate was already sadaqah). */
  sadaqahEventIds: string[];
  flaggedFraud: boolean;
}
export interface DuplicatePair {
  distribution: { id: string; ref: string; title: string; status: string };
  household: { id: string; ref: string | null; headNameAr: string | null; headNameEn: string | null };
  first: CollectionDetail | null;
  second: CollectionDetail;
  decision: DecisionView | null;
}
export interface OverrideAckView { recipientId: string; ackedBy: string; ackedAt: string }

interface ItemRow {
  kind: ReviewKind; id: string; distribution_id: string; dref: string; dtitle: string; hid: string | null; href: string | null;
  head_ar: string | null; head_en: string | null; at: string; reason: string | null;
}
interface EventRow {
  id: string; type: string; method: string; amount_minor: string; currency: string; fund: 'zakat' | 'sadaqah'; status: 'recorded' | 'reversed'; item: string | null;
  quantity: number | null; flag_duplicate: boolean; person_id: string; created_by: string;
}

const ROLE = 'Country Manager';
const notFound = () => new DistributionError('collection_not_found', 'This collection does not exist in this country. Reload the review list; it may belong to another country.');
const recipientNotFound = () => new DistributionError('recipient_not_found', 'This recipient is not on this distribution. Reload the list; they may have been removed.');
const toDecision = (r: { id: string; collection_id: string; outcome: DuplicateOutcome; reason: DuplicateReason | null; note: string | null; decided_by: string; decided_at: Date; reversal_request_ids: string[]; sadaqah_event_ids: string[]; fraud: boolean }): DecisionView => ({
  id: r.id, collectionId: r.collection_id, outcome: r.outcome, reason: r.reason, note: r.note, decidedBy: r.decided_by, decidedAt: r.decided_at.toISOString(),
  reversalRequestIds: r.reversal_request_ids, sadaqahEventIds: r.sadaqah_event_ids, flaggedFraud: r.fraud,
});

/** The words a decision leaves on the reversal request, the cleared flag and the audit trail (no names, no amounts). */
const wording = (input: DuplicateDecisionInput): string => {
  const why = input.reason === 'staff_error' ? 'staff error' : input.reason === 'fraud' ? 'fraud' : input.reason === 'other' ? 'other reason' : 'no reason given';
  const what = input.outcome === 'keep_as_recorded' ? 'kept as recorded' : input.outcome === 'move_to_sadaqah' ? 'moved to sadaqah' : 'reversed';
  return `Collected twice, ${what} (${why})${input.note ? `: ${input.note}` : ''}`;
};

/**
 * The collected-twice review (plan call 1, user decision): a Country Manager other than the one who made the override picks
 * one outcome for a duplicate collection. keep_as_recorded clears its duplicate flag (the 3a resolve path); move_to_sadaqah
 * and reverse open and approve 3a reversal requests (the approver is not the person who created the events: own_entry) and
 * move_to_sadaqah adds a sadaqah event per reversed zakat event. A decision on a closed distribution that would reverse
 * aid is refused whole (decision_needs_reopen): the stored partner allocation of a closed distribution must stay true, so the
 * distribution is reopened first (Task 9). Lock order everywhere: distribution, recipient, collection.
 */
@Injectable()
export class ReviewService {
  constructor(
    @Inject(ReversalService) private readonly reversals: ReversalService,
    @Inject(FILE_STORE) private readonly fileStore: FileStore,
  ) {}

  async listItems(ctx: RequestCtx, countryId: string, q: PageQuery & { kind?: ReviewKind; cursor?: string }): Promise<Page<DistributionReviewItem>> {
    const after = decodeKeyCursor(q.cursor, 1);
    const cursor = after ? sql`(i.at, i.id) > (${after.values[0]}::timestamptz, ${after.id}::uuid)` : sql`true`;
    const kind = q.kind ? sql`i.kind = ${q.kind}` : sql`true`;
    return withTx(ctx, async (tx) => {
      const rows = await sql<ItemRow & { stamp: string }>`
        with items as (
          select 'duplicate'::text as kind, c.id, c.distribution_id, d.ref_code as dref, d.title as dtitle, c.household_id as hid, c.received_at as at, c.override_reason as reason
          from collection_events c join distributions d on d.id = c.distribution_id
          where c.country_id = ${countryId}::uuid and c.duplicate
            and not exists (select 1 from duplicate_decisions x where x.collection_id = c.id)
          union all
          select 'override', r.id, r.distribution_id, d.ref_code, d.title, r.household_id, r.added_at, r.override_reason
          from distribution_recipients r join distributions d on d.id = r.distribution_id
          where r.country_id = ${countryId}::uuid and r.via = 'override' and r.status <> 'removed'
            and not exists (select 1 from override_acks a where a.recipient_id = r.id)
          union all
          select 'missing_sheet', d.id, d.id, d.ref_code, d.title, null, d.closed_at, null
          from distributions d
          where d.country_id = ${countryId}::uuid and d.status = 'closed' and d.closed_without_sheet and d.closed_at is not null
        )
        select i.kind, i.id, i.distribution_id, i.dref, i.dtitle, i.hid, h.ref_code as href,
               (select p.name_ar from persons p where p.household_id = h.id and p.role_in_household = 'head' order by p.created_at limit 1) as head_ar,
               (select p.name_en from persons p where p.household_id = h.id and p.role_in_household = 'head' order by p.created_at limit 1) as head_en,
               i.at::text as stamp, i.at::text as at, i.reason
        from items i left join households h on h.id = i.hid
        where ${kind} and ${cursor}
        order by i.at, i.id
        limit ${q.limit + 1}`.execute(tx);
      const page = toKeyPage(rows.rows, q, (x) => [x.stamp]);
      return {
        items: page.items.map((x): DistributionReviewItem => ({
          kind: x.kind, id: x.id, distributionId: x.distribution_id, distributionRef: x.dref, distributionTitle: x.dtitle, householdId: x.hid, householdRef: x.href,
          headNameAr: x.head_ar, headNameEn: x.head_en, at: new Date(x.at).toISOString(), reason: x.reason,
        })),
        nextCursor: page.nextCursor,
      };
    });
  }

  /** The duplicate beside the handover it duplicates: times, stations, staff, amounts and funds. */
  /** `withFiles` is whether the viewer holds `records` in the country: without it the pair carries no file links. */
  async pair(ctx: RequestCtx, countryId: string, collectionId: string, withFiles = false): Promise<DuplicatePair> {
    return withTx(ctx, async (tx) => {
      const c = (await sql<{ id: string; distribution_id: string; recipient_id: string; household_id: string; duplicate: boolean; dref: string; dtitle: string; dstatus: string }>`
        select c.id, c.distribution_id, c.recipient_id, c.household_id, c.duplicate, d.ref_code as dref, d.title as dtitle, d.status as dstatus
        from collection_events c join distributions d on d.id = c.distribution_id
        where c.id = ${collectionId}::uuid and c.country_id = ${countryId}::uuid`.execute(tx)).rows[0];
      if (!c) throw notFound();
      if (!c.duplicate) throw this.notADuplicate();
      // The handover it duplicates: the accepted one, or (when that was reversed) the earliest other collection of the recipient.
      const firstId = (await sql<{ id: string }>`
        select id from collection_events where recipient_id = ${c.recipient_id}::uuid and id <> ${collectionId}::uuid
        order by duplicate, reversed, received_at, id limit 1`.execute(tx)).rows[0]?.id;
      const links = withFiles ? await collectionFileLinks(tx, this.fileStore, firstId ? [firstId, collectionId] : [collectionId]) : new Map<string, CollectionFileLinks>();
      const h = (await sql<{ ref_code: string | null; head_ar: string | null; head_en: string | null }>`
        select h.ref_code,
               (select p.name_ar from persons p where p.household_id = h.id and p.role_in_household = 'head' order by p.created_at limit 1) as head_ar,
               (select p.name_en from persons p where p.household_id = h.id and p.role_in_household = 'head' order by p.created_at limit 1) as head_en
        from households h where h.id = ${c.household_id}::uuid`.execute(tx)).rows[0]!;
      return {
        distribution: { id: c.distribution_id, ref: c.dref, title: c.dtitle, status: c.dstatus },
        household: { id: c.household_id, ref: h.ref_code, headNameAr: h.head_ar, headNameEn: h.head_en },
        first: firstId ? await this.detail(tx, firstId, links) : null,
        second: await this.detail(tx, collectionId, links),
        decision: await this.decisionOf(tx, collectionId),
      };
    });
  }

  /** Needs `approve_overrides` (the route). The caller must not be the staff member who made the override. */
  async decide(ctx: RequestCtx, countryId: string, collectionId: string, input: DuplicateDecisionInput): Promise<DecisionView> {
    try {
      return await withTx(ctx, (tx) => this.decideIn(tx, ctx, countryId, collectionId, input));
    } catch (e) {
      if (e instanceof DistributionError) throw e;
      const code = pgCode(e);
      const msg = (e as Error | null)?.message ?? '';
      if (code === '23505' && /duplicate_decisions_collection_id_key/.test((e as { constraint?: string }).constraint ?? '')) {
        const prior = await withTx(ctx, (tx) => this.decisionOf(tx, collectionId));
        throw new DistributionError('already_decided', 'This duplicate was just decided by someone else. Reload the page to see the decision.', { previousAt: prior?.decidedAt ?? '' });
      }
      if (code === 'BR403' && /^own_entry:/.test(msg)) throw this.ownEntry();
      if (code === 'BR409' && /^not_a_duplicate:/.test(msg)) throw this.notADuplicate();
      throw mapReversalError(e);
    }
  }

  private async decideIn(tx: Kysely<DB>, ctx: RequestCtx, countryId: string, collectionId: string, input: DuplicateDecisionInput): Promise<DecisionView> {
    const c = (await sql<{ distribution_id: string; recipient_id: string }>`
      select distribution_id, recipient_id from collection_events where id = ${collectionId}::uuid and country_id = ${countryId}::uuid`.execute(tx)).rows[0];
    if (!c) throw notFound();
    // Lock order of collections and reversals: distribution, then recipient (app_api cannot lock a collection row; the recipient lock serialises decisions on its collections, and the unique key on collection_id backs it).
    const d = (await sql<{ ref_code: string; status: string }>`
      select ref_code, status from distributions where id = ${c.distribution_id}::uuid for no key update`.execute(tx)).rows[0]!;
    await sql`select 1 from distribution_recipients where id = ${c.recipient_id}::uuid for update`.execute(tx);
    const col = (await sql<{ duplicate: boolean; staff_user_id: string; household_id: string }>`
      select duplicate, staff_user_id, household_id from collection_events where id = ${collectionId}::uuid`.execute(tx)).rows[0]!;
    if (!col.duplicate) throw this.notADuplicate();
    const prior = await this.decisionOf(tx, collectionId);
    if (prior) throw new DistributionError('already_decided', `This duplicate was already decided at ${prior.decidedAt}. Reload the page to see the decision.`, { previousAt: prior.decidedAt });
    if (col.staff_user_id === ctx.userId) throw this.ownEntry();
    if (input.outcome !== 'keep_as_recorded' && d.status !== 'scheduled' && d.status !== 'pending') {
      throw new DistributionError(d.status === 'closed' ? 'decision_needs_reopen' : 'distribution_cancelled',
        d.status === 'closed'
          ? `Distribution ${d.ref_code} is closed, so this decision cannot move or reverse its aid, and nothing was recorded. Ask a Country Manager to reopen the distribution, then decide again. Keeping the aid as recorded can be decided without reopening.`
          : `Distribution ${d.ref_code} was cancelled, so its aid cannot be moved or reversed here. Keeping the aid as recorded can still be decided.`,
        d.status === 'closed' ? { distributionRef: d.ref_code, needsPermission: 'approve_overrides' } : {});
    }

    const words = wording(input);
    const events = (await sql<EventRow>`
      select id, type, method, amount_minor::text as amount_minor, trim(currency) as currency, fund, status, item, quantity, flag_duplicate, person_id, created_by
      from assistance_events where collection_id = ${collectionId}::uuid and reverses_event_id is null order by distribution_item_id`.execute(tx)).rows;

    if (input.outcome !== 'keep_as_recorded') {
      const reversedZakat = events.some((x) => x.status === 'reversed' && (input.outcome === 'reverse' || x.fund === 'zakat'));
      const standing = events.some((x) => x.status === 'recorded');
      if ((input.outcome === 'move_to_sadaqah' && reversedZakat) || (input.outcome === 'reverse' && !standing)) {
        throw new DistributionError('duplicate_already_reversed', 'The aid of this second collection was already reversed, so it cannot be moved to sadaqah or reversed again, and nothing was recorded. Choose Keep as recorded to close the item.');
      }
    }
    const requestIds: string[] = [];
    const sadaqahIds: string[] = [];
    for (const e of events) {
      // A zakat event is reversed by both moving and reversing; a sadaqah event is kept as it is when moving.
      const reverse = e.status === 'recorded' && (input.outcome === 'reverse' || (input.outcome === 'move_to_sadaqah' && e.fund === 'zakat'));
      if (reverse) {
        const req = await this.reversals.requestIn(tx, countryId, { target: 'event', targetId: e.id, reason: words.length >= 10 ? words : `${words} (review)` });
        await this.reversals.decideIn(tx, ctx, countryId, req.id, { decision: 'approve' }, { manager: true, finance: false });
        requestIds.push(req.id);
        if (input.outcome === 'move_to_sadaqah') sadaqahIds.push(await this.addSadaqah(tx, e.id, collectionId));
      }
      // The duplicate flag has done its job once the item is decided (also on an event that was reversed or already sadaqah).
      if (e.flag_duplicate) await sql`select app.resolve_event_flag(${e.id}::uuid, 'duplicate', ${words})`.execute(tx);
    }

    if (input.reason === 'fraud') await sql`select app.flag_household_fraud(${col.household_id}::uuid)`.execute(tx);
    const row = (await sql<{ id: string; collection_id: string; outcome: DuplicateOutcome; reason: DuplicateReason | null; note: string | null; decided_by: string; decided_at: Date; reversal_request_ids: string[]; sadaqah_event_ids: string[]; fraud: boolean }>`
      insert into duplicate_decisions (country_id, collection_id, outcome, reason, note, reversal_request_id, reversal_request_ids, sadaqah_event_id, sadaqah_event_ids)
      values (${countryId}::uuid, ${collectionId}::uuid, ${input.outcome}, ${input.reason ?? null}, ${input.note ?? null},
              ${requestIds[0] ?? null}::uuid, ${this.uuidArray(requestIds)}, ${sadaqahIds[0] ?? null}::uuid, ${this.uuidArray(sadaqahIds)})
      returning id, collection_id, outcome, reason, note, decided_by, decided_at, reversal_request_ids, sadaqah_event_ids,
        (select h.flagged_fraud_at is not null from households h where h.id = ${col.household_id}::uuid) as fraud`.execute(tx)).rows[0]!;
    return toDecision(row);
  }

  /** Acknowledges an override-added recipient: a Country Manager other than the one who added it has seen it. */
  async ackOverride(ctx: RequestCtx, countryId: string, recipientId: string): Promise<OverrideAckView> {
    return withTx(ctx, async (tx) => {
      const r = (await sql<{ added_by: string | null }>`
        select added_by from distribution_recipients where id = ${recipientId}::uuid and country_id = ${countryId}::uuid and via = 'override' for update`.execute(tx)).rows[0];
      if (!r) throw recipientNotFound();
      const had = (await sql<{ acked_by: string; acked_at: Date }>`select acked_by, acked_at from override_acks where recipient_id = ${recipientId}::uuid`.execute(tx)).rows[0];
      if (had) return { recipientId, ackedBy: had.acked_by, ackedAt: had.acked_at.toISOString() };
      if (r.added_by === ctx.userId) throw this.ownEntry();
      const a = (await sql<{ acked_by: string; acked_at: Date }>`
        insert into override_acks (country_id, recipient_id) values (${countryId}::uuid, ${recipientId}::uuid) returning acked_by, acked_at`.execute(tx)).rows[0]!;
      return { recipientId, ackedBy: a.acked_by, ackedAt: a.acked_at.toISOString() };
    });
  }

  private uuidArray(ids: string[]) {
    return sql`${`{${ids.join(',')}}`}::uuid[]`;
  }

  /**
   * The same aid again as sadaqah: the original's person, items, amount and rate, fund sadaqah (no eligibility), logged by the
   * decider. It is not tied to the distribution (an event of the distribution is unique per collection and item, and that
   * slot is the reversed zakat event), so it is a plain event with a note naming the collection.
   */
  private async addSadaqah(tx: Kysely<DB>, eventId: string, collectionId: string): Promise<string> {
    const r = await sql<{ id: string }>`
      insert into assistance_events (
        country_id, household_id, person_id, collected_by_person_id, program_id, type, type_other, method, item, quantity,
        amount_minor, currency, fund, funding_source, event_date, eligibility_id, wakalah_id, rate_id, usd_per_unit, usd_amount_minor,
        flag_pending_rate, notes, source)
      select country_id, household_id, person_id, collected_by_person_id, program_id, type, type_other, method, item, quantity,
             amount_minor, currency, 'sadaqah', 'pool', event_date, null, null, rate_id, usd_per_unit, usd_amount_minor,
             flag_pending_rate, ${`Moved to sadaqah from collection ${collectionId} (collected twice)`}, 'web'
      from assistance_events where id = ${eventId}::uuid
      returning id`.execute(tx);
    return r.rows[0]!.id;
  }

  private async decisionOf(tx: Kysely<DB>, collectionId: string): Promise<DecisionView | null> {
    const r = (await sql<{ id: string; collection_id: string; outcome: DuplicateOutcome; reason: DuplicateReason | null; note: string | null; decided_by: string; decided_at: Date; reversal_request_ids: string[]; sadaqah_event_ids: string[]; fraud: boolean }>`
      select x.id, x.collection_id, x.outcome, x.reason, x.note, x.decided_by, x.decided_at, x.reversal_request_ids, x.sadaqah_event_ids,
             (select h.flagged_fraud_at is not null from collection_events c join households h on h.id = c.household_id where c.id = x.collection_id) as fraud
      from duplicate_decisions x where x.collection_id = ${collectionId}::uuid`.execute(tx)).rows[0];
    return r ? toDecision(r) : null;
  }

  private async detail(tx: Kysely<DB>, id: string, links: Map<string, CollectionFileLinks>): Promise<CollectionDetail> {
    const c = (await sql<{ id: string; received_at: Date; device_time: Date; late: boolean; mode: 'online' | 'offline'; receipt: CollectionDetail['receipt']; clock_gap: boolean; duplicate: boolean; reversed: boolean; override_reason: string | null; station_id: string; station: string; staff_id: string; staff: string | null; by_id: string; by_ar: string | null; by_en: string | null }>`
      select c.id, c.received_at, c.device_time, c.late, c.mode, c.receipt, c.clock_gap, c.duplicate, c.reversed, c.override_reason, s.id as station_id, s.name as station,
             u.id as staff_id, u.name_en as staff, p.id as by_id, p.name_ar as by_ar, p.name_en as by_en
      from collection_events c join distribution_stations s on s.id = c.station_id join users u on u.id = c.staff_user_id join persons p on p.id = c.collected_by_person_id
      where c.id = ${id}::uuid`.execute(tx)).rows[0]!;
    const ev = (await sql<EventRow>`
      select id, type, method, amount_minor::text as amount_minor, trim(currency) as currency, fund, status, item, quantity, flag_duplicate, person_id, created_by
      from assistance_events where collection_id = ${id}::uuid and reverses_event_id is null order by distribution_item_id`.execute(tx)).rows;
    return {
      id: c.id, receivedAt: c.received_at.toISOString(), deviceTime: c.device_time.toISOString(), late: c.late, mode: c.mode, receipt: c.receipt, clockGap: c.clock_gap, duplicate: c.duplicate, reversed: c.reversed,
      overrideReason: c.override_reason, station: { id: c.station_id, name: c.station }, staff: { id: c.staff_id, name: c.staff },
      collectedBy: { personId: c.by_id, nameAr: c.by_ar, nameEn: c.by_en },
      files: links.get(id) ?? {},
      items: ev.map((e) => ({
        eventId: e.id, type: e.type, method: e.method, amount: Money.fromMinor(BigInt(e.amount_minor), e.currency as never).toString(), currency: e.currency, fund: e.fund,
        status: e.status, item: e.item, quantity: e.quantity,
      })),
    };
  }

  private ownEntry(): DistributionError {
    return new DistributionError('own_entry', `You made this override, so you cannot decide it. Another ${ROLE} must decide it.`, { needsRole: ROLE });
  }

  private notADuplicate(): DistributionError {
    return new DistributionError('not_a_duplicate', 'This collection is not a second collection, so it has no duplicate decision.');
  }
}
