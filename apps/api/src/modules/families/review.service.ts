import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import {
  asksCash, asksChildren, decisionKey, decisionPrefix, fitExtrasOf, suggestionFactsKey,
  type ApplicationNeededInput, type CallLog, type CallLogInput, type IntakeFlag, type NextDistribution, type OutsideAidReview, type Page, type PageQuery, type ProgramMatch, type ReviewCounts, type ReviewDecisionInput, type ReviewDoneCounts, type ReviewKind, type ReviewListQuery, type SafeguardingInput, type SuggestedProgram, type SuggestionDecisionInput, type ZakatOutcome, type ZakatReviewInput,
} from '@bms/shared';
import type { DB } from '../../platform/db';
import { decodeKeyCursor, toKeyPage } from '../../platform/pagination';
import { withTx, type RequestCtx } from '../../platform/tx';
import { householdRuleFacts, retagHousehold } from './tagging';
import { MessagingError } from '../messaging/messaging.errors';
import { OutboxService } from '../messaging/outbox.service';
import { ZakatService } from '../zakat/zakat.service';
import { currentDeterminationOf } from '../zakat/zakat.sql';
import { DigitalIdService, type ApprovalDigitalId } from './digital-id.service';
import { findDuplicates, type DuplicateHit } from './duplicates';
import { programMatches } from './program-matches';
import { openReviewItem, type ReviewRefs } from './review-items';

const HOUSEHOLD_KINDS: ReviewKind[] = ['application', 'safeguarding_visit', 'missing_documents', 'message_problem', 'reply', 'outside_aid', 'program_suggestion', 'application_needed'];

export interface ReviewItemDto {
  id: string;
  kind: ReviewKind;
  status: 'open' | 'done';
  /** `source`: how the application came in; `people`: living members on record. */
  household: { id: string; refCode: string | null; status: string; familyType: string | null; head: { nameAr: string | null; nameEn: string | null } | null; source: string; people: number };
  /** Set on zakat_review items. */
  person: { id: string; nameAr: string | null; nameEn: string | null } | null;
  /** The person's current zakat standing, on zakat_review items only (an expired determination reads needs_review / expired). */
  zakat: { status: string; reason: string | null } | null;
  /** On missing_documents items: the types still missing or requested, and for how many people. */
  missingDocuments: Array<{ nameAr: string; nameEn: string; people: number }> | null;
  /** Set on outside_aid items. */
  outsideAid: OutsideAidReview | null;
  /** Set on open outside_aid items (the yearly review): every program the family matches and is not in, also those no item was opened for. */
  programMatches: ProgramMatch[] | null;
  /** Set on program_suggestion items: the program only, never why it was suggested. */
  program: SuggestedProgram | null;
  /** On application_needed items, for a viewer who holds `records`. */
  note: string | null;
  /** On message_problem items: the calls made, newest first. */
  calls: CallLog[] | null;
  /** On message_problem items, for a viewer who holds `records`: null when nothing is scheduled. */
  nextDistribution: NextDistribution | null;
  /** On an application that came from a phone: what the server noted when it arrived. Else empty. */
  flags: IntakeFlag[];
  /** On an application: photos and signatures its registration declared that are still on the phone. Never blocks a decision. */
  filesWaiting: number;
  assignedTo: string | null;
  /** Who it waits for: the assignee, else the family's case worker. */
  assignee: { nameAr: string | null; nameEn: string | null } | null;
  createdAt: string;
  decidedAt: string | null;
  decidedBy: string | null;
  decider: { nameAr: string | null; nameEn: string | null } | null;
  decision: unknown;
}

export interface OpenApplicationRow { id: string; name: string; source: string; people: number; assignedTo: string | null; waitingDays: number }

class ReviewError extends UnprocessableEntityException {
  constructor(code: string, message?: string) {
    super({ error: code, ...(message ? { message } : {}) });
  }
}

interface ItemRow {
  id: string;
  kind: ReviewKind;
  status: 'open' | 'done';
  household_id: string;
  person_id: string | null;
  program_id: string | null;
  assessment_id: string | null;
  decision: Record<string, unknown> | null;
  decided_by: string | null;
  decided_at: Date | null;
  decided_today: boolean;
}

const today = () => new Date().toISOString().slice(0, 10);

@Injectable()
export class ReviewService {
  constructor(
    @Inject(ZakatService) private readonly zakat: ZakatService,
    @Inject(DigitalIdService) private readonly digitalIds: DigitalIdService,
    @Inject(OutboxService) private readonly outbox: OutboxService,
  ) {}

  /** Opens a review item inside the caller's transaction, or reuses the open one that already covers it (Tasks 7, 9, 11 and 12 use it). */
  open(tx: Kysely<DB>, kind: ReviewKind, refs: ReviewRefs): Promise<{ id: string; created: boolean }> {
    return openReviewItem(tx, kind, refs);
  }

  /**
   * The oldest open applications across `countryIds` (the caller has checked `approve_applications` in each), for the dashboard's
   * Pending Application Review. `name` is the head of household's display name in `lang` (the other language when one is missing).
   */
  async listOpenApplications(ctx: RequestCtx, countryIds: string[], limit: number, lang: 'ar' | 'en' = 'en'): Promise<OpenApplicationRow[]> {
    if (countryIds.length === 0) return [];
    return withTx(ctx, async (tx) => {
      const r = await sql<{ id: string; name: string; source: string; people: number; assigned_to: string | null; waiting_days: number }>`
        select r.id,
               coalesce(case when ${lang} = 'ar' then hd.name_ar else hd.name_en end, hd.name_ar, hd.name_en, '') as name,
               h.intake_source as source,
               (select count(*)::int from persons p where p.household_id = h.id and p.country_id = h.country_id) as people,
               case when u.id is null then null
                    else coalesce(case when ${lang} = 'ar' then u.name_ar else u.name_en end, u.name_ar, u.name_en) end as assigned_to,
               greatest(0, floor(extract(epoch from (now() - r.created_at)) / 86400))::int as waiting_days
        from review_items r
        join households h on h.id = r.household_id and h.country_id = r.country_id
        left join lateral (select p.name_ar, p.name_en from persons p
                            where p.household_id = h.id and p.country_id = h.country_id and p.role_in_household = 'head'
                            order by p.created_at, p.id limit 1) hd on true
        left join users u on u.id = coalesce(r.assigned_to, h.case_worker_id)
        where r.status = 'open' and r.kind = 'application' and r.country_id = any (${countryIds}::uuid[])
        order by r.created_at asc, r.id asc
        limit ${limit}`.execute(tx);
      return r.rows.map((x) => ({ id: x.id, name: x.name, source: x.source, people: x.people, assignedTo: x.assigned_to, waitingDays: x.waiting_days }));
    });
  }

  /** Open items per kind the caller may see, across `countryIds` (the caller has checked them); `same_home` counts the pairs still to decide. */
  async counts(ctx: RequestCtx, countryIds: string[], mine: boolean): Promise<ReviewCounts> {
    const family = countryIds.filter((c) => ctx.beneficiariesCountryIds?.includes(c));
    const zakat = countryIds.filter((c) => ctx.zakatReviewCountryIds?.includes(c));
    const kinds: ReviewCounts['kinds'] = {};
    if (family.length) for (const k of [...HOUSEHOLD_KINDS, 'same_home'] as const) kinds[k] = 0;
    if (zakat.length) kinds.zakat_review = 0;
    const rows = await withTx(ctx, async (tx) => (await sql<{ kind: ReviewKind | 'same_home'; n: number }>`
      select r.kind, count(*)::int as n from review_items r join households h on h.id = r.household_id
       where r.status = 'open'
         and ((r.kind = any (${HOUSEHOLD_KINDS}::text[]) and r.country_id = any (${family}::uuid[])) or (r.kind = 'zakat_review' and r.country_id = any (${zakat}::uuid[])))
         and (${!mine}::boolean or r.assigned_to = ${ctx.userId}::uuid or h.case_worker_id = ${ctx.userId}::uuid)
       group by r.kind
      union all
      select 'same_home', count(*)::int from home_match_reviews m
       where m.status in ('open', 'visit') and m.country_id = any (${family}::uuid[]) and (${!mine}::boolean or m.assigned_to = ${ctx.userId}::uuid)`.execute(tx)).rows);
    for (const r of rows) if (r.kind in kinds) kinds[r.kind] = r.n;
    return { total: Object.values(kinds).reduce((a, b) => a + b, 0), kinds };
  }

  // ---- list

  /** The household kinds need `beneficiaries`, zakat_review items need `zakat_review`; a Sharia Reviewer holds only the second. */
  private kindsFor(ctx: RequestCtx, countryId: string): ReviewKind[] {
    return [
      ...(ctx.beneficiariesCountryIds?.includes(countryId) ? HOUSEHOLD_KINDS : []),
      ...(ctx.zakatReviewCountryIds?.includes(countryId) ? (['zakat_review'] as ReviewKind[]) : []),
    ];
  }

  async doneCounts(ctx: RequestCtx, countryId: string, q: { since?: string; until?: string }): Promise<ReviewDoneCounts> {
    return withTx(ctx, async (tx) => (await sql<ReviewDoneCounts>`
      select count(*)::int as total,
             count(*) filter (where kind in ('application', 'program_suggestion') and decision ->> 'decision' = 'approve')::int as approve,
             count(*) filter (where kind in ('application', 'program_suggestion') and decision ->> 'decision' = 'waiting_list')::int as waiting_list,
             count(*) filter (where kind in ('application', 'program_suggestion') and decision ->> 'decision' = 'deny')::int as deny
        from review_items
       where country_id = ${countryId}::uuid and status = 'done' and kind = any (${this.kindsFor(ctx, countryId)}::text[])
         and (${q.since ?? null}::timestamptz is null or decided_at >= ${q.since ?? null}::timestamptz)
         and (${q.until ?? null}::timestamptz is null or decided_at < ${q.until ?? null}::timestamptz)`.execute(tx)).rows[0]!);
  }

  async list(ctx: RequestCtx, countryId: string, q: ReviewListQuery, page: PageQuery & { cursor?: string }): Promise<Page<ReviewItemDto>> {
    const after = decodeKeyCursor(page.cursor, 1);
    const kinds = this.kindsFor(ctx, countryId).filter((k) => q.kind === undefined || k === q.kind);
    if (kinds.length === 0) return { items: [], nextCursor: null };
    const open = q.view === 'open';
    const records = ctx.recordsCountryIds?.includes(countryId) ?? false;
    return withTx(ctx, async (tx) => {
      // oldest first while open, newest first once done; both are unique with the id and never null
      const stamp = open ? sql`r.created_at` : sql`r.decided_at`;
      const cursor = after
        ? open
          ? sql`(r.created_at, r.id) > (${after.values[0]}::timestamptz, ${after.id}::uuid)`
          : sql`(r.decided_at, r.id) < (${after.values[0]}::timestamptz, ${after.id}::uuid)`
        : sql`true`;
      const rows = await sql<{
        id: string; kind: ReviewKind; status: 'open' | 'done'; household_id: string; person_id: string | null; assigned_to: string | null; stamp: string; created_at: Date; decided_at: Date | null;
        decided_by: string | null; decision: unknown; ref_code: string | null; h_status: string; family_type: string | null; head_ar: string | null; head_en: string | null;
        p_ar: string | null; p_en: string | null; z_status: string | null; z_reason: string | null;
        intake_source: string; people: number; missing: Array<{ nameAr: string; nameEn: string; people: number }> | null; aid: OutsideAidReview | null; matches: ProgramMatch[] | null; note: string | null; calls: CallLog[] | null; next_dist: NextDistribution | null; flags: IntakeFlag[]; files_waiting: number;
        pg_id: string | null; pg_ar: string; pg_en: string; pg_kids: boolean; pg_cash: boolean; pg_ready: boolean;
        a_id: string | null; a_ar: string | null; a_en: string | null; d_id: string | null; d_ar: string | null; d_en: string | null;
      }>`
        select r.id, r.kind, r.status, r.household_id, r.person_id, r.assigned_to, ${stamp}::text as stamp, r.created_at, r.decided_at, r.decided_by, r.decision,
               h.ref_code, h.status as h_status, h.family_type, hd.name_ar as head_ar, hd.name_en as head_en,
               pp.name_ar as p_ar, pp.name_en as p_en, zd.status as z_status, zd.reason as z_reason,
               h.intake_source, (select count(*)::int from persons m where m.household_id = h.id and not m.deceased) as people,
               case when r.kind = 'missing_documents' then (
                 select coalesce(jsonb_agg(jsonb_build_object('nameAr', x.name_ar, 'nameEn', x.name_en, 'people', x.people) order by x.name_en), '[]'::jsonb)
                   from (select dt.name_ar, dt.name_en, count(distinct d.person_id)::int as people from documents d join document_types dt on dt.id = d.document_type_id
                          where d.household_id = h.id and d.status in ('missing', 'requested') group by dt.id, dt.name_ar, dt.name_en) x) end as missing,
               case when r.kind = 'outside_aid' then (
                 select jsonb_build_object('reviewedOn', h.outside_aid_reviewed_on, 'dueOn', x.due, 'days', x.due - x.today,
                          'current', case when ${records}::boolean then coalesce((
                            select jsonb_agg(jsonb_build_object('organisation', e.organisation, 'aidType', e.aid_type) order by e.from_date desc, e.id) from outside_aid_entries e
                             where e.household_id = h.id and (e.to_date is null or e.to_date >= x.today)), '[]'::jsonb) end)
                   from (select app.outside_aid_due(h.outside_aid_reviewed_on, h.approved_at, h.created_at, c.time_zone) as due, (now() at time zone c.time_zone)::date as today
                           from countries c where c.id = h.country_id) x) end as aid,
               case when r.kind = 'outside_aid' and r.status = 'open' then (
                 select coalesce(jsonb_agg(jsonb_build_object('id', m.program_id, 'nameEn', m.name_en, 'nameAr', m.name_ar, 'inReview', m.in_review) order by m.name_en, m.program_id), '[]'::jsonb)
                   from (${programMatches(sql`s.household_id = r.household_id`)}) m where not m.not_now) end as matches,
               case when ${records}::boolean then r.note end as note,
               case when r.kind = 'message_problem' then (
                 select coalesce(jsonb_agg(jsonb_build_object('id', cl.id, 'at', cl.created_at, 'by', case when cu.id is not null then jsonb_build_object('nameAr', cu.name_ar, 'nameEn', cu.name_en) end,
                          'reached', cl.reached, 'note', case when ${records}::boolean then cl.note end) order by cl.created_at desc, cl.id), '[]'::jsonb)
                   from call_logs cl left join users cu on cu.id = cl.created_by where cl.review_item_id = r.id) end as calls,
               case when r.kind = 'message_problem' and r.status = 'open' and ${records}::boolean then (
                 select jsonb_build_object('title', ds.title, 'date', ds.date, 'startTime', to_char(ds.start_time, 'HH24:MI'), 'endTime', to_char(ds.end_time, 'HH24:MI'), 'lateUntil', ds.late_until,
                          'place', l.name, 'address', l.address)
                   from distribution_recipients dr join distributions ds on ds.id = dr.distribution_id join locations l on l.id = ds.location_id join countries dc on dc.id = ds.country_id
                  where dr.household_id = r.household_id and dr.status = 'waiting' and ds.status = 'scheduled'
                    and coalesce(ds.late_until, ds.date) >= (now() at time zone dc.time_zone)::date
                  order by ds.date, ds.start_time nulls last, ds.id limit 1) end as next_dist,
               coalesce(case when r.kind = 'application' and h.intake_source = 'staff' then (
                 select s.flags from intake_submissions s
                  where s.country_id = h.country_id and s.created_by = h.created_by and s.status = 'submitted' and h.id = any (s.household_ids) limit 1) end, '{}'::text[]) as flags,
               case when r.kind = 'application' then (
                 select count(*)::int from intake_files f join persons fp on fp.id = f.person_id
                  where fp.household_id = h.id and f.uploaded_at is null and f.kind <> 'consent_strokes')
                 + (select count(*)::int from documents d where d.household_id = h.id and d.area = 'general' and d.status in ('requested', 'pending_upload')
                      and not exists (select 1 from intake_files f where f.person_id = d.person_id and f.document_type_id = d.document_type_id and f.uploaded_at is null))
                 else 0 end as files_waiting,
               pg.id as pg_id, pg.name_ar as pg_ar, pg.name_en as pg_en, pg.choose_children as pg_kids, pg.extra_cash_details as pg_cash,
               exists (select 1 from program_fit_decisions f where f.household_id = r.household_id and f.program_id = r.program_id and f.decision = 'confirm') as pg_ready,
               au.id as a_id, au.name_ar as a_ar, au.name_en as a_en, du.id as d_id, du.name_ar as d_ar, du.name_en as d_en
        from review_items r
        join households h on h.id = r.household_id
        left join lateral (select p.name_ar, p.name_en from persons p
                            where p.household_id = h.id and p.country_id = h.country_id and p.role_in_household = 'head'
                            order by p.created_at, p.id limit 1) hd on true
        left join persons pp on pp.id = r.person_id
        left join programs pg on pg.id = r.program_id
        left join users au on au.id = coalesce(r.assigned_to, h.case_worker_id)
        left join users du on du.id = r.decided_by
        left join lateral (select cd.status, cd.reason from (${currentDeterminationOf(sql`r.person_id`)}) cd) zd on r.kind = 'zakat_review'
        where r.country_id = ${countryId}::uuid and r.status = ${q.view} and r.kind = any (${kinds}::text[])
          and (${q.mine !== 'true'}::boolean or r.assigned_to = ${ctx.userId}::uuid or h.case_worker_id = ${ctx.userId}::uuid)
          and (${q.since ?? null}::timestamptz is null or ${stamp} >= ${q.since ?? null}::timestamptz)
          and (${q.until ?? null}::timestamptz is null or ${stamp} < ${q.until ?? null}::timestamptz)
          and ${cursor}
        order by ${open ? sql`r.created_at asc, r.id asc` : sql`r.decided_at desc, r.id desc`}
        limit ${page.limit + 1}`.execute(tx);
      const mapped = rows.rows.map((r) => ({
        id: r.id,
        stamp: r.stamp,
        dto: {
          id: r.id,
          kind: r.kind,
          status: r.status,
          household: { id: r.household_id, refCode: r.ref_code, status: r.h_status, familyType: r.family_type, head: r.head_ar !== null || r.head_en !== null ? { nameAr: r.head_ar, nameEn: r.head_en } : null, source: r.intake_source, people: r.people },
          person: r.person_id ? { id: r.person_id, nameAr: r.p_ar, nameEn: r.p_en } : null,
          zakat: r.kind === 'zakat_review' && r.z_status !== null ? { status: r.z_status, reason: r.z_reason } : null,
          missingDocuments: r.missing,
          outsideAid: r.aid,
          programMatches: r.matches,
          program: r.pg_id ? { id: r.pg_id, nameEn: r.pg_en, nameAr: r.pg_ar, extras: fitExtrasOf({ chooseChildren: r.pg_kids, extraCashDetails: r.pg_cash }), ready: r.pg_ready } : null,
          note: r.note,
          calls: r.calls,
          nextDistribution: r.next_dist,
          flags: r.flags,
          filesWaiting: r.files_waiting,
          assignedTo: r.assigned_to,
          assignee: r.a_id ? { nameAr: r.a_ar, nameEn: r.a_en } : null,
          createdAt: r.created_at.toISOString(),
          decidedAt: r.decided_at ? r.decided_at.toISOString() : null,
          decidedBy: r.decided_by,
          decider: r.d_id ? { nameAr: r.d_ar, nameEn: r.d_en } : null,
          decision: r.decision,
        } satisfies ReviewItemDto,
      }));
      const out = toKeyPage(mapped, page, (r) => [r.stamp]);
      return { items: out.items.map((r) => r.dto), nextCursor: out.nextCursor };
    });
  }

  /**
   * Registered families that look like the one of an application, for whoever decides it: a public application is never refused as a duplicate
   * and the family is told nothing. Computed when asked, never stored; it warns and blocks nothing.
   */
  async duplicates(ctx: RequestCtx, countryId: string, id: string): Promise<{ items: DuplicateHit[] }> {
    return withTx(ctx, async (tx) => {
      const item = (await sql<{ kind: ReviewKind; household_id: string }>`select kind, household_id from review_items where id = ${id}::uuid and country_id = ${countryId}::uuid`.execute(tx)).rows[0];
      if (!item) throw new NotFoundException('review item not found');
      if (item.kind !== 'application') throw new ReviewError('wrong_kind', 'This route reads application items');
      const hh = item.household_id;
      const people = (await sql<{ hmac: string | null; ar: string | null; en: string | null; dob: string | null; phones: string[] }>`
        select encode(p.id_hmac, 'hex') as hmac, p.name_ar as ar, p.name_en as en, p.dob::text as dob,
               array(select n.e164 from person_contacts c join phone_numbers n on n.id = c.phone_number_id where c.person_id = p.id) as phones
        from persons p where p.household_id = ${hh}::uuid`.execute(tx)).rows;
      // The families split from the same application usually share a phone; the extra ones are linked only to the main one. A 'same_home' link
      // joins families registered separately, where a shared phone is a useful sign.
      const split = (await sql<{ id: string }>`
        with main as (
          select ${hh}::uuid as id
          union select linked_household_id from household_links where household_id = ${hh}::uuid and reason <> 'same_home')
        select id from main
        union select l.household_id from household_links l join main m on l.linked_household_id = m.id where l.reason <> 'same_home'`.execute(tx)).rows.map((r) => r.id);
      const items = await findDuplicates(tx, countryId, {
        hmacs: people.flatMap((p) => (p.hmac ? [p.hmac] : [])),
        phones: people.flatMap((p) => p.phones),
        people: people.flatMap((p) => (p.dob ? [{ ar: p.ar ?? '', en: p.en ?? '', dob: p.dob }] : [])),
      }, { idCountryIds: ctx.beneficiariesCountryIds ?? [], exclude: [hh], excludePhone: split });
      return { items };
    });
  }

  // ---- decisions

  private async lockItem(tx: Kysely<DB>, countryId: string, id: string, ...kinds: ReviewKind[]): Promise<ItemRow> {
    const r = await sql<ItemRow>`
      select id, kind, status, household_id, person_id, program_id, assessment_id, decision, decided_by, decided_at,
             (decided_at at time zone 'utc')::date = (now() at time zone 'utc')::date as decided_today
      from review_items where id = ${id}::uuid and country_id = ${countryId}::uuid for update`.execute(tx);
    const item = r.rows[0];
    if (!item) throw new NotFoundException('review item not found');
    if (!kinds.includes(item.kind)) throw new ReviewError('wrong_kind', `This route decides ${kinds.join(' and ')} items`);
    return item;
  }

  /** Separation of duties: whoever created the intake never decides it, whatever else they hold in the country. */
  private async household(tx: Kysely<DB>, countryId: string, householdId: string, ctx: RequestCtx, checkOwn: boolean, lock = true) {
    const h = await sql<{ id: string; status: string; ref_code: string | null; created_by: string | null; approved_by: string | null }>`
      select id, status, ref_code, created_by, approved_by from households where id = ${householdId}::uuid and country_id = ${countryId}::uuid ${lock ? sql`for update` : sql``}`.execute(tx);
    const row = h.rows[0];
    if (!row) throw new NotFoundException('household not found');
    if (checkOwn && row.created_by === ctx.userId) throw new ForbiddenException({ error: 'own_intake', message: 'You cannot approve a family you registered yourself. Another Country Manager or System Admin must decide it.' });
    return row;
  }

  /**
   * Approving also issues each card holder's digital ID and queues the approval message (design 5.2), in this same transaction: a failure
   * of either rolls the approval back. Waiting list and denial queue their own message to the living head (4c). `digitalId` is null for those, and says when no ID
   * could be issued (`needsHolder`: no living head) or the country has it switched off.
   */
  async decide(ctx: RequestCtx, countryId: string, id: string, input: ReviewDecisionInput): Promise<{ id: string; status: 'done'; household: { id: string; status: string; refCode: string | null }; digitalId: ApprovalDigitalId | null }> {
    return withTx(ctx, async (tx) => {
      const item = await this.lockItem(tx, countryId, id, 'application');
      const hh = await this.household(tx, countryId, item.household_id, ctx, true);
      if (item.status !== 'open') throw new ConflictException({ error: 'already_decided' });
      if (hh.status !== 'pending_review') throw new ConflictException({ error: 'not_pending_review', message: `The household is ${hh.status}` });

      let status: string;
      let refCode: string | null = null;
      let digitalId: ApprovalDigitalId | null = null;
      let enrolments: Array<{ programId: string; status: string }> = [];
      if (input.decision === 'deny') {
        status = 'denied';
        await sql`update households set status = 'denied' where id = ${hh.id}::uuid`.execute(tx);
      } else {
        const open = await sql`select 1 from review_items where household_id = ${hh.id}::uuid and kind = 'safeguarding_visit' and status = 'open'`.execute(tx);
        if (open.rows.length > 0) throw new ReviewError('safeguarding_pending', 'The safeguarding visit is not done yet');
        const approve = input.decision === 'approve';
        // Program fit (ruling C11): when the household has fit rows they must be sent, and the body must name exactly the sent
        // confirmed and waitlisted programs. Approve enrols confirmed ones active and waitlisted ones on the waiting list; a household
        // waiting list puts every one on it. A household with no fit rows keeps the body-only path.
        const fitRows = (await sql<{ program_id: string; decision: string; submitted_at: Date | null }>`
          select program_id, decision, submitted_at from program_fit_decisions where household_id = ${hh.id}::uuid order by program_id`.execute(tx)).rows;
        const asked = [...new Set(input.programIds)];
        if (fitRows.length && fitRows.some((r) => !r.submitted_at)) {
          throw new BadRequestException({ error: 'program_fit_not_sent', message: 'Intake staff must finish program fit and send it for approval before the application can be decided.' });
        }
        const fit = fitRows.filter((r) => r.decision !== 'not_now');
        if (fitRows.length && (asked.length !== fit.length || !fit.every((f) => asked.includes(f.program_id)))) {
          throw new BadRequestException({ error: 'program_fit_changed', message: 'The programs sent from program fit changed after this page was opened. Reload and decide again.' });
        }
        if (!fitRows.length && asked.length === 0) {
          throw new UnprocessableEntityException({ error: 'validation_failed', issues: [{ path: ['programIds'], message: 'Array must contain at least 1 element(s)' }] });
        }
        enrolments = fitRows.length
          ? fit.map((f) => ({ programId: f.program_id, status: approve && f.decision === 'confirm' ? 'active' : 'waiting_list' }))
          : asked.map((programId) => ({ programId, status: approve ? 'active' : 'waiting_list' }));
        await this.checkPrograms(tx, countryId, enrolments.map((e) => e.programId));
        status = approve ? 'active' : 'waiting_list';
        if (approve) {
          refCode = (await sql<{ c: string }>`select app.next_ref_code(${countryId}::uuid) as c`.execute(tx)).rows[0]!.c;
          await sql`update households set status = 'active', ref_code = ${refCode}, approved_at = now(), approved_by = ${ctx.userId}::uuid where id = ${hh.id}::uuid`.execute(tx);
        } else {
          await sql`update households set status = 'waiting_list' where id = ${hh.id}::uuid`.execute(tx);
        }
        await this.enroll(tx, countryId, hh.id, id, enrolments);
        if (approve) digitalId = await this.digitalIds.issueOnApproval(tx, countryId, hh.id);
      }
      await retagHousehold(tx, ctx, hh.id);
      // What undo checks against: the status and code this decision set.
      const decision = input.decision === 'deny'
        ? { ...input, result: { householdStatus: status, refCode } }
        : { ...input, programIds: enrolments.map((e) => e.programId), result: { householdStatus: status, refCode, enrolments } };
      const no = (await sql<{ n: number }>`
        update review_items set status = 'done', decision = ${JSON.stringify(decision)}::jsonb, decided_by = ${ctx.userId}::uuid, decided_at = now(),
          decision_count = decision_count + 1 where id = ${id}::uuid returning decision_count as n`.execute(tx)).rows[0]!.n;
      if (input.decision !== 'approve') await this.decisionMessage(tx, countryId, hh.id, id, no, input.decision === 'deny' ? 'not_approved' : 'waiting_list');
      return { id, status: 'done', household: { id: hh.id, status, refCode }, digitalId };
    });
  }

  private async checkPrograms(tx: Kysely<DB>, countryId: string, programIds: string[]): Promise<void> {
    const ok = await sql<{ id: string }>`
      select p.id from programs p join program_countries pc on pc.program_id = p.id and pc.country_id = ${countryId}::uuid
      where p.id = any (${programIds}::uuid[]) and p.active`.execute(tx);
    if (ok.rows.length !== programIds.length) throw new ReviewError('program_unavailable', 'Every program must be active in this country');
  }

  /** Each enrolment names the decision that made it, so an undo removes exactly its own rows. */
  private async enroll(tx: Kysely<DB>, countryId: string, householdId: string, itemId: string, enrolments: Array<{ programId: string; status: string }>): Promise<void> {
    for (const e of enrolments) {
      await sql`
        insert into enrollments (country_id, household_id, program_id, status, review_item_id)
        values (${countryId}::uuid, ${householdId}::uuid, ${e.programId}::uuid, ${e.status}, ${itemId}::uuid)`.execute(tx);
    }
  }

  /**
   * A program suggested to an approved family: enrolled, on the waiting list, or denied. The rules of an application decision hold:
   * nobody decides for a family they registered, and the program must be active in the country. A program that asks for children or
   * cash details needs them saved at program fit before it can be approved. A denial keeps the family's facts of this moment, so the
   * nightly job suggests the program again only once they change. No message goes to the family.
   */
  async decideSuggestion(ctx: RequestCtx, countryId: string, id: string, input: SuggestionDecisionInput): Promise<{ id: string; status: 'done' }> {
    return withTx(ctx, async (tx) => {
      const item = await this.lockItem(tx, countryId, id, 'program_suggestion');
      const hh = await this.household(tx, countryId, item.household_id, ctx, true);
      if (item.status !== 'open') throw new ConflictException({ error: 'already_decided' });
      if (hh.status !== 'active' && hh.status !== 'active_imported') throw new ConflictException({ error: 'not_active', message: `The household is ${hh.status}` });
      const programId = item.program_id!;
      if (input.decision === 'deny') {
        const facts = (await householdRuleFacts(tx, ctx, hh.id))!.facts;
        await sql`
          insert into program_suggestions as s (household_id, program_id, country_id, status, facts_hash) values (${hh.id}::uuid, ${programId}::uuid, ${countryId}::uuid, 'denied', md5(${suggestionFactsKey(facts)}))
          on conflict (household_id, program_id) do update set status = 'denied', facts_hash = excluded.facts_hash, updated_at = now()`.execute(tx);
      } else {
        await this.checkPrograms(tx, countryId, [programId]);
        const current = await sql`select 1 from enrollments where household_id = ${hh.id}::uuid and program_id = ${programId}::uuid and status in ('active', 'waiting_list')`.execute(tx);
        if (current.rows.length > 0) throw new ConflictException({ error: 'already_enrolled', message: 'The family is already in this program or on its waiting list' });
        if (input.decision === 'approve') await this.checkDetails(tx, hh.id, programId);
        await this.enroll(tx, countryId, hh.id, id, [{ programId, status: input.decision === 'approve' ? 'active' : 'waiting_list' }]);
      }
      await sql`
        update review_items set status = 'done', decision = ${JSON.stringify(input.decision === 'deny' ? input : { ...input, programIds: [programId] })}::jsonb,
          decided_by = ${ctx.userId}::uuid, decided_at = now() where id = ${id}::uuid`.execute(tx);
      return { id, status: 'done' as const };
    });
  }

  /** A program that asks for the children or the cash details is approved only once program fit has them. */
  private async checkDetails(tx: Kysely<DB>, householdId: string, programId: string): Promise<void> {
    const p = (await sql<{ kids: boolean; cash: boolean; f_kids: number | null; f_purpose: string | null }>`
      select p.choose_children as kids, p.extra_cash_details as cash, cardinality(f.child_person_ids) as f_kids, f.extra ->> 'purpose' as f_purpose
      from programs p left join program_fit_decisions f on f.program_id = p.id and f.household_id = ${householdId}::uuid and f.decision = 'confirm'
      where p.id = ${programId}::uuid`.execute(tx)).rows[0]!;
    const extras = fitExtrasOf({ chooseChildren: p.kids, extraCashDetails: p.cash });
    if ((asksChildren(extras) && !p.f_kids) || (asksCash(extras) && !p.f_purpose)) {
      throw new ConflictException({ error: 'suggestion_needs_details', message: 'This program asks for the children or the cash details first. Intake staff fill them in at Program fit, then an approver approves.' });
    }
  }

  /**
   * An approved family from a program's waiting list, or after its place ended, into the program, under the rules of a suggestion. A place
   * that ended stays in the history: the family gets a new one. No message goes to the family.
   */
  async enrolFromWaitingList(ctx: RequestCtx, countryId: string, householdId: string, programId: string): Promise<{ householdId: string; programId: string; status: 'active' }> {
    return withTx(ctx, async (tx) => {
      const hh = await this.household(tx, countryId, householdId, ctx, true);
      if (hh.status !== 'active' && hh.status !== 'active_imported') throw new ConflictException({ error: 'not_active', message: `The household is ${hh.status}` });
      const places = (await sql<{ id: string; status: string }>`
        select id, status from enrollments where household_id = ${hh.id}::uuid and program_id = ${programId}::uuid and person_id is null for update`.execute(tx)).rows;
      if (places.some((p) => p.status === 'active')) throw new ConflictException({ error: 'already_enrolled', message: 'The family is already in this program' });
      const waiting = places.find((p) => p.status === 'waiting_list');
      if (!waiting && !places.some((p) => p.status === 'ended')) {
        throw new ConflictException({ error: 'not_waiting_for_program', message: 'This family is no longer waiting for this program. Reload the list; a Country Manager or System Admin may have enrolled it already.' });
      }
      await this.checkPrograms(tx, countryId, [programId]);
      await this.checkDetails(tx, hh.id, programId);
      if (waiting) await sql`update enrollments set status = 'active', started_on = (now() at time zone 'utc')::date where id = ${waiting.id}::uuid`.execute(tx);
      else await sql`insert into enrollments (country_id, household_id, program_id, status) values (${countryId}::uuid, ${hh.id}::uuid, ${programId}::uuid, 'active')`.execute(tx);
      return { householdId: hh.id, programId, status: 'active' as const };
    });
  }

  /**
   * Ends a family's place in a program, whatever the state of the family or the program: the place is free and no later distribution lists
   * the family. What it already received stays. Like a denied suggestion, the nightly job suggests the program again only once the family's
   * facts change; for a program with medical rules an approver without `medical` may not write that, so it may be suggested again to those
   * who have it. No message goes to the family.
   */
  async endPlace(ctx: RequestCtx, countryId: string, householdId: string, programId: string): Promise<{ householdId: string; programId: string; status: 'ended' }> {
    return withTx(ctx, async (tx) => {
      const hh = await this.household(tx, countryId, householdId, ctx, true);
      const ended = await sql`update enrollments set status = 'ended' where household_id = ${hh.id}::uuid and program_id = ${programId}::uuid and status = 'active' returning id`.execute(tx);
      if (ended.rows.length === 0) {
        throw new ConflictException({ error: 'not_in_program', message: 'This family is not in this program any more. Reload the list; another Country Manager or System Admin may have ended its place already.' });
      }
      const facts = (await householdRuleFacts(tx, ctx, hh.id))!.facts;
      await sql`
        insert into program_suggestions as s (household_id, program_id, country_id, status, facts_hash)
        select ${hh.id}::uuid, r.program_id, ${countryId}::uuid, 'denied', md5(${suggestionFactsKey(facts)})
          from program_rules r where r.program_id = ${programId}::uuid and jsonb_array_length(r.rules) > 0
           and (app.can_medical(${countryId}::uuid) or not app.program_reads_medical(r.program_id))
        on conflict (household_id, program_id) do update set status = 'denied', facts_hash = excluded.facts_hash, updated_at = now()`.execute(tx);
      return { householdId: hh.id, programId, status: 'ended' as const };
    });
  }

  /** An approver's own same-day decision on a suggestion, taken back: its enrolment goes and the item is open again. */
  private async undoSuggestion(tx: Kysely<DB>, countryId: string, item: ItemRow): Promise<{ id: string; status: 'open'; household: { id: string; status: string } }> {
    const hh = (await sql<{ status: string }>`select status from households where id = ${item.household_id}::uuid and country_id = ${countryId}::uuid for update`.execute(tx)).rows[0]!;
    const decision = item.decision!.decision;
    if (decision === 'deny') {
      await sql`update program_suggestions set status = 'known', updated_at = now() where household_id = ${item.household_id}::uuid and program_id = ${item.program_id}::uuid`.execute(tx);
    } else {
      const gone = await sql`
        delete from enrollments where review_item_id = ${item.id}::uuid and status = ${decision === 'approve' ? 'active' : 'waiting_list'} returning id`.execute(tx);
      if (gone.rows.length !== 1) throw new ConflictException({ error: 'changed_since' });
    }
    await sql`update review_items set status = 'open', decision = null, decided_by = null, decided_at = null where id = ${item.id}::uuid`.execute(tx);
    return { id: item.id, status: 'open', household: { id: item.household_id, status: hh.status } };
  }

  /** "Needs their own application": one open item per person, added by staff and never guessed. */
  async applicationNeeded(ctx: RequestCtx, countryId: string, householdId: string, input: ApplicationNeededInput): Promise<{ id: string }> {
    return withTx(ctx, async (tx) => {
      await this.household(tx, countryId, householdId, ctx, false, false);
      const p = await sql`select 1 from persons where id = ${input.personId}::uuid and household_id = ${householdId}::uuid and not deceased`.execute(tx);
      if (p.rows.length === 0) throw new ReviewError('person_not_in_family', 'Choose a living member of this family');
      const ins = await sql<{ id: string }>`
        insert into review_items (country_id, kind, household_id, person_id, note) values (${countryId}::uuid, 'application_needed', ${householdId}::uuid, ${input.personId}::uuid, ${input.note || null})
        on conflict do nothing returning id`.execute(tx);
      if (!ins.rows[0]) throw new ConflictException({ error: 'application_needed_open', message: 'Needs review already has an open item for this person' });
      return { id: ins.rows[0].id };
    });
  }

  async applicationNeededDone(ctx: RequestCtx, countryId: string, id: string): Promise<{ id: string; status: 'done' }> {
    return withTx(ctx, async (tx) => {
      const item = await this.lockItem(tx, countryId, id, 'application_needed');
      if (item.status !== 'open') throw new ConflictException({ error: 'already_decided' });
      await sql`update review_items set status = 'done', decision = '{"handled": true}'::jsonb, decided_by = ${ctx.userId}::uuid, decided_at = now() where id = ${id}::uuid`.execute(tx);
      return { id, status: 'done' as const };
    });
  }

  /**
   * Takes a decision back: the same UTC day, by the same decider, and only while nothing built on it has changed (the household still has the
   * status and code the decision gave it, its enrollments from this decision are untouched and no others were added). The ref-code counter is
   * never decremented: a later approval gets a new code.
   */
  async undo(ctx: RequestCtx, countryId: string, id: string): Promise<{ id: string; status: 'open'; household: { id: string; status: string } }> {
    return withTx(ctx, async (tx) => {
      const item = await this.lockItem(tx, countryId, id, 'application', 'program_suggestion');
      if (item.status !== 'done' || !item.decision) throw new ConflictException({ error: 'not_decided' });
      if (item.decided_by !== ctx.userId) throw new ForbiddenException({ error: 'not_decider', message: 'Only the person who decided can undo' });
      if (!item.decided_today) throw new ReviewError('undo_window_closed', 'A decision can be undone on the day it was made');
      if (item.kind === 'program_suggestion') return this.undoSuggestion(tx, countryId, item);
      const hh = await this.household(tx, countryId, item.household_id, ctx, false);
      // Reviewed again since (reopenApplication): only the newest decision can be taken back. Compared in SQL, a JS Date drops the microseconds.
      const newer = await sql`
        select 1 from review_items n join review_items o on o.id = ${id}::uuid
         where n.household_id = o.household_id and n.kind = 'application' and n.id <> o.id and n.created_at > o.created_at`.execute(tx);
      if (newer.rows.length > 0) throw new ConflictException({ error: 'changed_since' });
      const result = (item.decision.result ?? {}) as { householdStatus?: string; refCode?: string | null };
      if (hh.status !== result.householdStatus || hh.ref_code !== (result.refCode ?? null)) throw new ConflictException({ error: 'changed_since' });
      const wantStatus = result.householdStatus === 'active' ? 'active' : result.householdStatus === 'waiting_list' ? 'waiting_list' : null;
      // Each enrolment as the decision made it (program fit mixes active and waiting list); older decisions gave every program one status.
      const decided = item.decision as { programIds?: string[]; result?: { enrolments?: Array<{ programId: string; status: string }> } };
      const want = new Map((decided.result?.enrolments ?? [...new Set(decided.programIds ?? [])].map((programId) => ({ programId, status: wantStatus }))).map((e) => [e.programId, e.status]));
      const rows = (await sql<{ program_id: string; status: string }>`select program_id, status from enrollments where review_item_id = ${id}::uuid`.execute(tx)).rows;
      const others = await sql`select 1 from enrollments where household_id = ${hh.id}::uuid and review_item_id is distinct from ${id}::uuid and created_at >= ${item.decided_at}::timestamptz`.execute(tx);
      // The narrowing is deliberate: "changed since" covers the household status/ref_code and the decision's enrollments only, not every later edit to the record.
      if (rows.some((r) => want.get(r.program_id) !== r.status) || others.rows.length > 0 || rows.length !== want.size) throw new ConflictException({ error: 'changed_since' });

      await sql`delete from enrollments where review_item_id = ${id}::uuid`.execute(tx);
      // the digital IDs the approval issued go with it; a message of theirs still waiting is refused by the worker (the link is revoked)
      await this.digitalIds.revokeOnUndo(tx, hh.id);
      await sql`update households set status = 'pending_review', ref_code = null, approved_at = null, approved_by = null where id = ${hh.id}::uuid`.execute(tx);
      // The undo is counted too, so the next decision's message key is new (call 2). A message already sent stays as it is.
      await sql`update review_items set status = 'open', decision = null, decided_by = null, decided_at = null, decision_count = decision_count + 1 where id = ${id}::uuid`.execute(tx);
      await this.outbox.cancelUnsent(tx, decisionPrefix(id), 'decision_undone');
      return { id, status: 'open', household: { id: hh.id, status: 'pending_review' } };
    });
  }

  /**
   * A family on the waiting list back into Needs review, on any day and by any approver who did not register it: a NEW application item, so
   * the earlier decision stays in Completed reviews. Its waiting enrolments go (the next decision makes its own), and so does its unsent message.
   */
  async reopenApplication(ctx: RequestCtx, countryId: string, householdId: string): Promise<{ id: string; status: 'open'; household: { id: string; status: 'pending_review' } }> {
    return withTx(ctx, async (tx) => {
      const hh = await this.household(tx, countryId, householdId, ctx, true);
      if (hh.status !== 'waiting_list') {
        throw new ConflictException({ error: 'not_on_waiting_list', message: 'This family is no longer on the waiting list. Reload the page. If its application is open again, a Country Manager or System Admin decides it in Needs review.' });
      }
      const old = (await sql<{ id: string }>`select id from review_items where household_id = ${hh.id}::uuid and kind = 'application' and status = 'done'`.execute(tx)).rows;
      for (const o of old) await this.outbox.cancelUnsent(tx, decisionPrefix(o.id), 'decision_undone');
      await sql`delete from enrollments where household_id = ${hh.id}::uuid and status = 'waiting_list'`.execute(tx);
      await sql`update households set status = 'pending_review' where id = ${hh.id}::uuid`.execute(tx);
      const item = await openReviewItem(tx, 'application', { countryId, householdId: hh.id });
      return { id: item.id, status: 'open' as const, household: { id: hh.id, status: 'pending_review' as const } };
    });
  }

  /** The waiting list / not approved message, to the living head, when the type is on. With no head the decision still goes through and staff get a message problem. */
  private async decisionMessage(tx: Kysely<DB>, countryId: string, householdId: string, itemId: string, no: number, purpose: 'not_approved' | 'waiting_list'): Promise<void> {
    // A type that is off writes nothing (4c types start off), so a country that never turned it on sees no new rows.
    if (!(await this.outbox.typeEnabled(tx, countryId, purpose))) return;
    const head = await this.digitalIds.livingHead(tx, countryId, householdId);
    if (!head) {
      await openReviewItem(tx, 'message_problem', { countryId, householdId });
      return;
    }
    const m = { purpose, householdId, personId: head, trigger: itemId };
    await this.outbox.queueHouseholdMessage(tx, { ...m, idempotencyKey: decisionKey(itemId, no, purpose) });
    await this.outbox.queueHouseholdEmail(tx, { ...m, idempotencyKey: `${decisionKey(itemId, no, purpose)}:email` });
  }

  async safeguarding(ctx: RequestCtx, countryId: string, id: string, input: SafeguardingInput): Promise<{ id: string; status: 'done' }> {
    return withTx(ctx, async (tx) => {
      const item = await this.lockItem(tx, countryId, id, 'safeguarding_visit');
      if (item.status !== 'open') throw new ConflictException({ error: 'already_decided' });
      if (input.visitedOn > today()) throw new ReviewError('visit_in_future', 'The visit date cannot be in the future');
      await sql`
        update review_items set status = 'done', decision = ${JSON.stringify(input)}::jsonb, decided_by = ${ctx.userId}::uuid, decided_at = now() where id = ${id}::uuid`.execute(tx);
      if (input.comment) {
        const body = `Safeguarding visit ${input.visitedOn} (${input.outcome === 'concerns' ? 'concerns' : 'no concerns'}): ${input.comment}`;
        await sql`insert into case_notes (country_id, household_id, body) values (${countryId}::uuid, ${item.household_id}::uuid, ${body})`.execute(tx);
      }
      return { id, status: 'done' };
    });
  }

  /** Marks a message problem as dealt with (the staff resent, called, or fixed the contact). The household's next problem opens a new item. */
  messageProblemHandled(ctx: RequestCtx, countryId: string, id: string, note: string | undefined): Promise<{ id: string; status: 'done' }> {
    return this.markHandled(ctx, countryId, id, 'message_problem', note);
  }

  /** A call to the family. Reached closes the item, not reached keeps it open. The note stays on the call's own row, never in the decision (which the audit trail keeps). */
  async logCall(ctx: RequestCtx, countryId: string, id: string, input: CallLogInput): Promise<{ id: string; status: 'open' | 'done' }> {
    return withTx(ctx, async (tx) => {
      const item = await this.lockItem(tx, countryId, id, 'message_problem');
      if (item.status !== 'open') throw new MessagingError('message_problem_not_open', 'This message problem was already marked as handled. Reload the list to see its current state.');
      await sql`insert into call_logs (country_id, household_id, review_item_id, reached, note) values (${countryId}::uuid, ${item.household_id}::uuid, ${id}::uuid, ${input.reached}, ${input.note || null})`.execute(tx);
      if (!input.reached) return { id, status: 'open' };
      await sql`
        update review_items set status = 'done', decision = '{"call": "reached"}'::jsonb, decided_by = ${ctx.userId}::uuid, decided_at = now() where id = ${id}::uuid`.execute(tx);
      return { id, status: 'done' };
    });
  }

  /** Marks a family's reply as read and dealt with. The family's next reply opens a new item. */
  replyHandled(ctx: RequestCtx, countryId: string, id: string, note: string | undefined): Promise<{ id: string; status: 'done' }> {
    return this.markHandled(ctx, countryId, id, 'reply', note);
  }

  private async markHandled(ctx: RequestCtx, countryId: string, id: string, kind: 'message_problem' | 'reply', note: string | undefined): Promise<{ id: string; status: 'done' }> {
    return withTx(ctx, async (tx) => {
      const item = await this.lockItem(tx, countryId, id, kind);
      if (item.status !== 'open') {
        throw kind === 'reply'
          ? new MessagingError('reply_not_open', 'This reply was already marked as handled. Reload the list to see its current state.')
          : new MessagingError('message_problem_not_open', 'This message problem was already marked as handled. Reload the list to see its current state.');
      }
      await sql`
        update review_items set status = 'done', decision = ${JSON.stringify({ handled: true, ...(note ? { note } : {}) })}::jsonb, decided_by = ${ctx.userId}::uuid, decided_at = now() where id = ${id}::uuid`.execute(tx);
      return { id, status: 'done' as const };
    });
  }

  /** The family's outside aid was looked at: done, and the next review is 12 months from today on the country's calendar. Saving an entry never closes it by itself. */
  async outsideAidReviewed(ctx: RequestCtx, countryId: string, id: string): Promise<{ id: string; status: 'done'; reviewedOn: string }> {
    return withTx(ctx, async (tx) => {
      const item = await this.lockItem(tx, countryId, id, 'outside_aid');
      if (item.status !== 'open') throw new ConflictException({ error: 'already_decided' });
      const reviewedOn = (await sql<{ d: string }>`
        update households h set outside_aid_reviewed_on = (now() at time zone c.time_zone)::date from countries c
         where h.id = ${item.household_id}::uuid and c.id = h.country_id returning h.outside_aid_reviewed_on::text as d`.execute(tx)).rows[0]!.d;
      await sql`
        update review_items set status = 'done', decision = '{"reviewed": true}'::jsonb, decided_by = ${ctx.userId}::uuid, decided_at = now() where id = ${id}::uuid`.execute(tx);
      return { id, status: 'done', reviewedOn };
    });
  }

  async zakatReview(ctx: RequestCtx, countryId: string, id: string, input: ZakatReviewInput) {
    return withTx(ctx, async (tx) => {
      // Lock order (same as app.write_recheck): the person first, then the review item. The reverse order deadlocks with the daily recheck.
      const peek = await sql<{ person_id: string | null }>`
        select person_id from review_items where id = ${id}::uuid and country_id = ${countryId}::uuid`.execute(tx);
      if (peek.rows[0]?.person_id) {
        await sql`select 1 from persons where id = ${peek.rows[0].person_id}::uuid for update`.execute(tx);
      }
      const item = await this.lockItem(tx, countryId, id, 'zakat_review');
      if (item.status !== 'open') throw new ConflictException({ error: 'already_decided' });
      // Read without FOR UPDATE: this path only needs the read-only own_intake check. Locking the household here, after the person, deadlocks
      // with a reviewer on a guardian-following child (decideReview -> recheckChildren locks the children after the household).
      await this.household(tx, countryId, item.household_id, ctx, true, false);
      // Checked under the person lock, so a recheck cannot commit a newer assessment between this check and the decision.
      // The item was raised by an assessment that a newer one has since replaced: the reviewer would be deciding on old answers.
      if (item.assessment_id) {
        const latest = await sql<{ id: string }>`select id from zakat_assessments where person_id = ${item.person_id}::uuid order by created_at desc, id desc limit 1`.execute(tx);
        if (latest.rows[0]?.id !== item.assessment_id) throw new ConflictException({ error: 'stale_assessment' });
      }
      const outcome: Exclude<ZakatOutcome, 'needs_review'> = input.outcome;
      const { assessmentId, determination } = await this.zakat.decideReview(tx, ctx, item.person_id!, outcome, input.reason);
      await sql`
        insert into assessment_reviews (country_id, review_item_id, person_id, assessment_id, decision_assessment_id, decision, reason, decided_by)
        values (${countryId}::uuid, ${id}::uuid, ${item.person_id}::uuid, ${item.assessment_id}::uuid, ${assessmentId}::uuid, ${outcome}, ${input.reason}, ${ctx.userId}::uuid)`.execute(tx);
      await sql`
        update review_items set status = 'done', decision = ${JSON.stringify(input)}::jsonb, decided_by = ${ctx.userId}::uuid, decided_at = now() where id = ${id}::uuid`.execute(tx);
      return { id, status: 'done' as const, determination };
    });
  }
}
