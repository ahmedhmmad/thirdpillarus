import { randomUUID } from 'node:crypto';
import { ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { sql, type Kysely, type RawBuilder } from 'kysely';
import {
  childrenNotYounger, Money,
  makeAddMemberSchema,
  makePersonPatchSchema,
  normalizePhone,
  type AddMemberInput,
  type AddNoteInput, type WouldRentInput,
  type ChangeHeadInput,
  type EvacuationUpdate,
  type HouseholdListQuery,
  type HouseholdSummary,
  type Page,
  type PageQuery,
  type PersonPatchInput,
} from '@bms/shared';
import type { DB } from '../../platform/db';
import { refuseLockedExport } from '../../platform/country-ids';
import { pgCode } from '../../platform/errors';
import { logWarn } from '../../platform/log';
import { csvCell, csvDocument } from '../../platform/csv';
import { ID_NUMBERS, canonicalIdNumber, type IdNumbers } from '../../platform/id-number';
import { decodeKeyCursor, toKeyPage } from '../../platform/pagination';
import { withTx, type RequestCtx } from '../../platform/tx';
import { retagHousehold } from './tagging';
import { WakalahService } from '../zakat/wakalah.service';
import { DocumentsService, holdsMedical } from './documents.service';
import { ErasureService } from './erasure.service';
import { currentDeterminationOf } from '../zakat/zakat.sql';

const ID_TYPE = 'national_id';
const MAX_MATCHES = 20;
const idContext = (personId: string) => `person:${personId}:${ID_TYPE}`;

export interface HouseholdRow {
  id: string;
  countryId: string;
  refCode: string | null;
  head: { nameAr: string | null; nameEn: string | null } | null;
  familyType: string | null;
  dependents: number;
  /** Current enrollments (active or on the waiting list). */
  programs: Array<{ id: string; status: string }>;
  /** The head's current zakat outcome (an expired determination reads needs_review); null when the head has none. */
  zakat: string | null;
  status: string;
  /** Who follows the family up; null = nobody. */
  caseWorker: { id: string; nameEn: string; nameAr: string | null } | null;
  approvedAt: string | null;
  /** The approval's day in the country's time zone. */
  approvedOn: string | null;
  /** Aid this calendar year (the country's), USD, reversals netted, without events waiting for a rate. Null without `records` there. */
  receivedYtdUsd: string | null;
  /** The latest recorded aid. Null when none, or without `records` there. */
  lastAssistanceOn: string | null;
}

export type IdDuplicateMatch = { personId: string; householdId: string; refCode: string | null; personName: string; countryId: string };

class PossibleDuplicateError extends ConflictException {
  constructor(matches: IdDuplicateMatch[]) {
    super({ error: 'possible_duplicate', matches });
  }
}

/** One input: the query text, already trimmed and non-empty. */
export interface ListQueryArgs {
  countryIds: string[];
  filter: HouseholdListQuery;
  /** E.164 of q: a local number once per phone code of the countries. Empty when q is not a phone number. */
  phones: string[];
  /** id_hmac of q, when q is a valid ID number (5 to 32 digits or letters). */
  idHmac: Buffer | null;
  after: { values: (string | null)[]; id: string } | null;
  limit: number;
}

/**
 * The list query, exported so the test can EXPLAIN exactly what runs. Several countries are one indexed scan per country, merged by name.
 * Without q the page comes straight off households_list(_status) in name order (see the keyset below).
 *
 * The shapes below must plan well whatever the statistics say: never analyzed, analyzed while the tables were empty (0027
 * does that on a fresh database, so production starts that way), or current. With empty statistics the planner takes
 * `country_id = X` to match about one row, so any index that leads with country_id looks as good as any other and nested
 * loops look free (staging, 2026-12-12: a phone search re-ran the match union once per household, 8.5 s; each page row's
 * head lookup read every person of the country through persons_id_hmac). So:
 *  - the match set is evaluated ONCE, into an array (CTE m), and households are filtered by `id = any (...)`; never an
 *    IN (...) semi-join the planner may turn into "re-run the union for every household";
 *  - the per-row lookups (head, dependents, programs) give household_id and NOT the redundant country_id equality (the
 *    (household_id, country_id) foreign keys already tie them to the household's country, and RLS still scopes the table).
 *    household_id is then the only condition that narrows anything, so persons_head / persons_household /
 *    enrollments_household win even when every estimate is one row.
 * Not settled by the shape: with empty statistics the page may be read off households_status plus a sort of the country's
 * households instead of straight off households_list (about 1 ms per 1,000 households; analyze restores the index order).
 */
export function buildListQuery(a: ListQueryArgs): RawBuilder<Record<string, unknown>> {
  const { matches, where } = listFilter(a);

  // Keyset over (head_sort_name collate "ar-x-icu", id), which households_list / households_list_status hold in order, so the
  // keyset and the limit are index conditions and only the page's rows get the per-household work below.
  // NULL RULE (platform/pagination.ts): nulls last; the first page is decided by `after === null`. A row comparison is never
  // true for a null key, so "a named row after v, or any unnamed row" is two index range scans (union all), not an OR.
  const n = a.limit + 1;
  const base = sql.join(where, sql` and `);
  const scanOne = (country: string, cond: RawBuilder<unknown>, order: RawBuilder<unknown>) => sql`(
      select h.id, h.ref_code, h.family_type, h.status, h.approved_at, h.country_id, h.case_worker_id, h.head_sort_name as sort_name
      from households h
      where h.country_id = ${country}::uuid and ${base} and ${cond}
      order by ${order}
      limit ${n})`;
  const scan = (cond: RawBuilder<unknown>, order: RawBuilder<unknown>) => sql.join(a.countryIds.map((c) => scanOne(c, cond, order)), sql` union all `);
  const byName = sql`h.head_sort_name collate "ar-x-icu" asc nulls last, h.id`;
  const unnamed = (afterId: string | null) =>
    scan(afterId === null ? sql`h.head_sort_name is null` : sql`h.head_sort_name is null and h.id > ${afterId}::uuid`, sql`h.id`);
  let page: RawBuilder<unknown>;
  if (a.after === null) {
    page = scan(sql`true`, byName);
  } else if (a.after.values[0] === null || a.after.values[0] === undefined) {
    page = unnamed(a.after.id);
  } else {
    page = sql`${scan(sql`(h.head_sort_name collate "ar-x-icu", h.id) > (${a.after.values[0]}::text collate "ar-x-icu", ${a.after.id}::uuid)`, byName)}
               union all ${unnamed(null)}`;
  }

  return sql`${matches}
    select x.id, x.country_id, x.ref_code, x.family_type, x.status, x.approved_at, hd.name_ar, hd.name_en, zd.status as zakat, x.sort_name,
           cw.id as cw_id, cw.name_en as cw_name_en, cw.name_ar as cw_name_ar,
           coalesce((select jsonb_agg(jsonb_build_object('id', en.program_id, 'status', en.status) order by en.created_at, en.id) from enrollments en
                      where en.household_id = x.id and en.status in ('active', 'waiting_list')), '[]'::jsonb) as programs,
           (select count(*)::int from persons d
             where d.household_id = x.id and d.role_in_household in ('child', 'other_child') and not d.deceased) as dependents,
           aid.ytd_minor, aid.last_on,
           (select to_char(x.approved_at at time zone co.time_zone, 'YYYY-MM-DD') from countries co where co.id = x.country_id) as approved_on
    from (select * from (${page}) u order by u.sort_name collate "ar-x-icu" asc nulls last, u.id limit ${n}) x
    left join lateral (${headOf(sql`x`)}) hd on true
    left join lateral (select cd.status from (${currentDeterminationOf(sql`hd.id`)}) cd) zd on true
    left join lateral (${aidOf(sql`x`)}) aid on true
    left join users cw on cw.id = x.case_worker_id
    order by x.sort_name collate "ar-x-icu" asc nulls last, x.id`;
}

/** What the filter keeps, for the list and its total: the CTE of the search matches (or nothing) and the conditions on `h`, its country aside. */
function listFilter(a: Pick<ListQueryArgs, 'countryIds' | 'filter' | 'phones' | 'idHmac'>): { matches: RawBuilder<unknown>; where: RawBuilder<unknown>[] } {
  const f = a.filter;
  // a family whose data was deleted is found by its reference code only
  const where: RawBuilder<unknown>[] = [f.q ? sql`(h.erased_at is null or h.ref_code = upper(${f.q}::text))` : sql`h.erased_at is null`];
  if (f.status) where.push(sql`h.status = ${f.status}`);
  if (f.source) where.push(sql`h.intake_source = ${f.source}`);
  if (f.worker) where.push(f.worker === 'nobody' ? sql`h.case_worker_id is null` : sql`h.case_worker_id = ${f.worker}::uuid`); // `me` is a user id by now (byWorker)
  // Current enrollments only (an ended or completed one no longer counts). No en.country_id: the (household_id, country_id)
  // foreign key already ties it to h's country (see the lookups below).
  if (f.programId !== undefined) {
    where.push(sql`exists (select 1 from enrollments en where en.household_id = h.id and en.program_id = ${f.programId}::uuid and en.status in ('active', 'waiting_list'))`);
  }
  if (f.zakat !== undefined) {
    // the earliest head's current outcome (as the row shows it); no head or no determination matches nothing
    where.push(sql`(select cd.status
                     from (${headOf(sql`h`)}) hh
                     cross join lateral (${currentDeterminationOf(sql`hh.id`)}) cd) = ${f.zakat}`);
  }
  const q = f.q;
  let matches: RawBuilder<unknown> = sql``;
  if (q) {
    const branches: RawBuilder<unknown>[] = [
      // every word of q matches a word of the name, through persons_name_search (0026_name_search.sql explains why a definer
      // function, 0029_name_search_plan.sql how it keeps to that index without statistics)
      ...a.countryIds.map((c) => sql`select m.id from app.household_ids_by_name(${c}::uuid, ${q}::text) as m (id)`),
      ...a.countryIds.map((c) => sql`select h2.id from households h2 where h2.country_id = ${c}::uuid and h2.ref_code = upper(${q}::text)`),
    ];
    for (const phone of a.phones) {
      // number -> its contacts -> their persons, each step a lookup by key: the number's id first (one value), so
      // person_contacts_phone serves the contacts, then each person by primary key. As one three-way join, empty statistics
      // let the planner walk every contact of the country and probe persons for each (1,080 probes per search). The country
      // is enforced by h.country_id below (and RLS), so the branch does not repeat it.
      branches.push(sql`select p.household_id from person_contacts c join persons p on p.id = c.person_id
          where c.phone_number_id = (select n.id from phone_numbers n where n.e164 = ${phone})`);
    }
    if (a.idHmac) {
      for (const c of a.countryIds) branches.push(sql`select p.household_id from persons p where p.country_id = ${c}::uuid and p.id_hmac = ${a.idHmac}`);
    }
    // computed once per query (a later page scans households twice, named and unnamed: both read this one array)
    matches = sql`with m as (select array(${sql.join(branches, sql` union all `)}) as ids)`;
    where.push(sql`h.id = any ((select m.ids from m)::uuid[])`);
  }
  return { matches, where };
}

/** How many families the filter matches. */
function buildTotalQuery(a: Pick<ListQueryArgs, 'countryIds' | 'filter' | 'phones' | 'idHmac'>): RawBuilder<{ n: number }> {
  const { matches, where } = listFilter(a);
  return sql`${matches} select count(*)::int as n from households h where h.country_id = any (${a.countryIds}::uuid[]) and ${sql.join(where, sql` and `)}`;
}

/** A household's aid this calendar year in its country (USD minor units) and the date of its latest aid, as the profile's totals count them. */
function aidOf(h: RawBuilder<unknown>): RawBuilder<unknown> {
  return sql`select coalesce(sum(e.usd_amount_minor) filter (where not e.flag_pending_rate and extract(year from e.event_date) = extract(year from (now() at time zone c.time_zone))), 0)::text as ytd_minor,
                    to_char(max(e.event_date) filter (where e.status = 'recorded' and e.reverses_event_id is null), 'YYYY-MM-DD') as last_on
             from assistance_events e join countries c on c.id = e.country_id
             where e.country_id = ${h}.country_id and e.household_id = ${h}.id`;
}

const CSV_HEADERS = {
  en: ['Family ID', 'Head of household', 'Country', 'Programs', 'Dependents', 'Received this year (USD)', 'Last assistance', 'Approved', 'Zakat', 'Status', 'Case worker'],
  ar: ['رقم العائلة', 'رب الأسرة', 'البلد', 'البرامج', 'المعالون', 'المستلم هذا العام (دولار)', 'آخر مساعدة', 'تاريخ الموافقة', 'الزكاة', 'الحالة', 'مسؤول الحالة'],
} as const;
const CSV_ZAKAT: Record<'en' | 'ar', Record<string, string>> = {
  en: { eligible: 'eligible', not_eligible_nisab: 'not eligible (owns nisab)', not_eligible_banu_hashim: 'not eligible (Banu Hashim)', not_eligible_non_muslim: 'not eligible (sadaqah only)', needs_review: 'needs review' },
  ar: { eligible: 'مستحق', not_eligible_nisab: 'غير مستحق (يملك النصاب)', not_eligible_banu_hashim: 'غير مستحق (من بني هاشم)', not_eligible_non_muslim: 'غير مستحق (صدقة فقط)', needs_review: 'يحتاج إلى مراجعة' },
};
const CSV_STATUS: Record<'en' | 'ar', Record<string, string>> = {
  en: { draft: 'Draft', pending_review: 'Pending review', active: 'Active', active_imported: 'Active (imported)', waiting_list: 'Waiting list', denied: 'Denied', inactive: 'Inactive' },
  ar: { draft: 'مسودة', pending_review: 'قيد المراجعة', active: 'نشط', active_imported: 'نشط (مستورد)', waiting_list: 'قائمة الانتظار', denied: 'مرفوض', inactive: 'غير نشط' },
};
/** The filter with `worker: me` as the reader's own id. */
const byWorker = (ctx: RequestCtx, f: HouseholdListQuery): HouseholdListQuery => (f.worker === 'me' ? { ...f, worker: ctx.userId } : f);

/** The most families one CSV holds. */
export const CSV_MAX_ROWS = 10_000;

/**
 * The household's head: the earliest one (created_at, id), as households.head_sort_name is kept (0027). Served by persons_head.
 * No `p.country_id = h.country_id`: with empty statistics that equality made a country-only index scan look as cheap (see
 * buildListQuery); the persons (household_id, country_id) foreign key already means the same country.
 */
function headOf(h: RawBuilder<unknown>): RawBuilder<unknown> {
  return sql`select p.id, p.name_ar, p.name_en from persons p
             where p.household_id = ${h}.id and p.role_in_household = 'head'
             order by p.created_at, p.id limit 1`;
}

interface DbPerson {
  id: string;
  household_id: string;
  country_id: string;
  role_in_household: string;
  name_ar: string | null;
  name_en: string | null;
  dob: string | null;
  gender: string | null;
  marital_status: string | null;
  id_number_enc: Buffer | null;
  id_last4: string | null;
  deceased: boolean;
}

@Injectable()
export class HouseholdsService {
  /** A field, so a test can lower it. */
  csvMaxRows = CSV_MAX_ROWS;

  constructor(
    @Inject(ID_NUMBERS) private readonly ids: IdNumbers,
    @Inject(WakalahService) private readonly wakalah: WakalahService,
    @Inject(DocumentsService) private readonly documents: DocumentsService,
    @Inject(ErasureService) private readonly erasures: ErasureService,
  ) {}

  async list(ctx: RequestCtx, countryIds: string[], asked: HouseholdListQuery, page: PageQuery & { cursor?: string }): Promise<Page<HouseholdRow>> {
    const filter = byWorker(ctx, asked);
    const after = decodeKeyCursor(page.cursor, 1);
    return withTx(ctx, async (tx) => {
      const rows = await this.rows(ctx, tx, { countryIds, filter, ...(await this.searchKeys(tx, countryIds, filter.q)), after, limit: page.limit });
      const out = toKeyPage(rows, page, (r) => [r.sortName]);
      return { items: out.items.map(({ sortName, ...r }) => (void sortName, r)), nextCursor: out.nextCursor };
    });
  }

  /** People on record (drafts, denied and inactive families left out), and how many families the list's filter matches. */
  async summary(ctx: RequestCtx, countryIds: string[], asked: HouseholdListQuery): Promise<HouseholdSummary> {
    const filter = byWorker(ctx, asked);
    return withTx(ctx, async (tx) => {
      const p = (await sql<{ adults: number; dependents: number }>`
        select count(*) filter (where p.role_in_household not in ('child', 'other_child'))::int as adults,
               count(*) filter (where p.role_in_household in ('child', 'other_child'))::int as dependents
        from households h join persons p on p.household_id = h.id and p.country_id = h.country_id
        where h.country_id = any (${countryIds}::uuid[]) and h.status not in ('draft', 'denied', 'inactive') and not p.deceased`.execute(tx)).rows[0]!;
      const n = await buildTotalQuery({ countryIds, filter, ...(await this.searchKeys(tx, countryIds, filter.q)) }).execute(tx);
      return { adults: p.adults, dependents: p.dependents, total: n.rows[0]!.n };
    });
  }

  /** The filtered list as CSV (BOM, CRLF; headers in `lang`). No phone and no ID numbers. More than csvMaxRows families is refused: a file cut short would pass for the whole list. Audited. */
  async csv(ctx: RequestCtx, countryIds: string[], asked: HouseholdListQuery, lang: 'en' | 'ar'): Promise<string> {
    const filter = byWorker(ctx, asked);
    return withTx(ctx, async (tx) => {
      await refuseLockedExport(tx, countryIds, lang);
      const rows = await this.rows(ctx, tx, { countryIds, filter, ...(await this.searchKeys(tx, countryIds, filter.q)), after: null, limit: this.csvMaxRows }); // one more than the limit, when there are more
      if (rows.length > this.csvMaxRows) {
        const max = this.csvMaxRows.toLocaleString('en-US');
        throw new UnprocessableEntityException({ error: 'export_too_large', message: `One CSV file holds at most ${max} families, and this list has more. Choose a program, status or country to narrow the list, then export each part.`, params: { max } });
      }
      const countries = new Map((await sql<{ id: string; name_ar: string; name_en: string }>`select id, name_ar, name_en from countries where id = any (${countryIds}::uuid[])`.execute(tx)).rows.map((c) => [c.id, lang === 'ar' ? c.name_ar : c.name_en]));
      const programs = new Map((await sql<{ id: string; name_ar: string; name_en: string }>`select id, name_ar, name_en from programs`.execute(tx)).rows.map((p) => [p.id, lang === 'ar' ? p.name_ar : p.name_en]));
      // never the search text: it can be a name, a phone or an ID number
      await sql`select app.audit_business('households_exported', null, ${JSON.stringify({ countryIds, filter: { ...filter, q: filter.q ? true : undefined }, rows: rows.length })}::jsonb)`.execute(tx);
      const name = (h: { nameAr: string | null; nameEn: string | null } | null) => (lang === 'ar' ? h?.nameAr ?? h?.nameEn : h?.nameEn ?? h?.nameAr) ?? '';
      return csvDocument([
        CSV_HEADERS[lang].map((x) => csvCell(x)).join(','),
        ...rows.map((r) => [
          csvCell(r.refCode ?? '', true), csvCell(name(r.head), true), csvCell(countries.get(r.countryId) ?? ''), csvCell(r.programs.map((p) => programs.get(p.id) ?? '').filter(Boolean).join('; '), true),
          String(r.dependents), r.receivedYtdUsd ?? '', r.lastAssistanceOn ?? '', r.approvedOn ?? '', CSV_ZAKAT[lang][r.zakat ?? ''] ?? '', CSV_STATUS[lang][r.status] ?? r.status, csvCell(name(r.caseWorker), true),
        ].join(',')),
      ]);
    });
  }

  /** What a search text can also be: a phone number (a local number is read with each country's code) or a full ID number. */
  private async searchKeys(tx: Kysely<DB>, countryIds: string[], q: string | undefined): Promise<{ phones: string[]; idHmac: Buffer | null }> {
    if (!q) return { phones: [], idHmac: null };
    const c = await sql<{ phone_code: string }>`select distinct phone_code from countries where id = any (${countryIds}::uuid[])`.execute(tx);
    let idHmac: Buffer | null = null;
    try {
      idHmac = this.ids.hmac(canonicalIdNumber(q)); // throws outside 5 to 32 characters: then there is no ID branch
    } catch {
      idHmac = null;
    }
    const phones = new Set(c.rows.map((r) => normalizePhone(q, r.phone_code)).filter((p) => p !== null));
    return { phones: [...phones], idHmac };
  }

  private async rows(ctx: RequestCtx, tx: Kysely<DB>, a: ListQueryArgs): Promise<Array<HouseholdRow & { sortName: string | null }>> {
    type R = { id: string; country_id: string; ref_code: string | null; family_type: string | null; status: string; approved_at: Date | null; name_ar: string | null; name_en: string | null; sort_name: string | null; dependents: number; zakat: string | null; programs: Array<{ id: string; status: string }>; ytd_minor: string; last_on: string | null; approved_on: string | null; cw_id: string | null; cw_name_en: string; cw_name_ar: string | null };
    return ((await buildListQuery(a).execute(tx)).rows as R[]).map((r) => {
      const money = ctx.recordsCountryIds?.includes(r.country_id) ?? false;
      return {
        id: r.id,
        countryId: r.country_id,
        refCode: r.ref_code,
        head: r.name_ar !== null || r.name_en !== null ? { nameAr: r.name_ar, nameEn: r.name_en } : null,
        familyType: r.family_type,
        dependents: r.dependents,
        programs: r.programs,
        zakat: r.zakat,
        status: r.status,
        caseWorker: r.cw_id ? { id: r.cw_id, nameEn: r.cw_name_en, nameAr: r.cw_name_ar } : null,
        approvedAt: r.approved_at ? r.approved_at.toISOString() : null,
        approvedOn: r.approved_on,
        receivedYtdUsd: money ? Money.fromMinor(BigInt(r.ytd_minor), 'USD').toString() : null,
        lastAssistanceOn: money ? r.last_on : null,
        sortName: r.sort_name,
      };
    });
  }

  async get(ctx: RequestCtx, countryId: string, id: string) {
    return withTx(ctx, async (tx) => {
      const h = await sql<{
        id: string; ref_code: string | null; status: string; family_type: string | null; intake_source: string; preferred_language: string;
        case_worker_id: string | null; address: unknown; housing: unknown; collected_twice: boolean; approved_at: Date | null; created_at: Date;
        cw_name_en: string; cw_name_ar: string | null; cw_active: boolean;
      }>`select h.id, h.ref_code, h.status, h.family_type, h.intake_source, h.preferred_language, h.case_worker_id, h.address, h.housing, h.collected_twice, h.approved_at, h.created_at,
                cw.name_en as cw_name_en, cw.name_ar as cw_name_ar, cw.deactivated_at is null as cw_active
         from households h left join users cw on cw.id = h.case_worker_id where h.id = ${id}::uuid and h.country_id = ${countryId}::uuid`.execute(tx);
      const hh = h.rows[0];
      if (!hh) throw new NotFoundException('household not found');

      const members = await sql<DbPerson & { details: { relationToHead?: string; schooling?: string; email?: string; answers?: Record<string, string | string[]> } | null; phones: string[]; d_status: string | null; d_reason: string | null; d_valid_from: Date | null; d_valid_to: Date | null; d_expired: boolean | null }>`
        select p.id, p.role_in_household, p.name_ar, p.name_en, p.dob::text as dob, p.gender, p.marital_status, p.id_last4, p.deceased, p.details,
               coalesce((select array_agg(n.e164 order by n.e164) from person_contacts c join phone_numbers n on n.id = c.phone_number_id
                         where c.person_id = p.id and c.country_id = p.country_id), '{}') as phones,
               cd.status as d_status, cd.reason as d_reason, cd.valid_from as d_valid_from, cd.valid_to as d_valid_to, cd.expired as d_expired
        from persons p
        left join lateral (${currentDeterminationOf(sql`p.id`)}) cd on true
        where p.household_id = ${id}::uuid and p.country_id = ${countryId}::uuid
        order by (p.role_in_household = 'head') desc, p.created_at, p.id`.execute(tx);
      const scopes = await this.wakalah.activeScopesFor(tx, members.rows.map((m) => m.id), new Date());
      const relations = await sql<{ id: string; person_id: string; related_person_id: string | null; relation: string; status: string | null; details: unknown }>`
        select r.id, r.person_id, r.related_person_id, r.relation, r.status, r.details
        from person_relations r join persons p on p.id = r.person_id
        where p.household_id = ${id}::uuid and r.country_id = ${countryId}::uuid
        order by r.created_at, r.id`.execute(tx);
      const links = await sql<{ id: string; household_id: string; ref_code: string | null; name_ar: string | null; name_en: string | null; reason: string; direction: string }>`
        select l.id, o.id as household_id, o.ref_code, hd.name_ar, hd.name_en, l.reason,
               case when l.household_id = ${id}::uuid then 'linked_to' else 'linked_from' end as direction
        from household_links l
        join households o on o.id = case when l.household_id = ${id}::uuid then l.linked_household_id else l.household_id end
        left join lateral (select p.name_ar, p.name_en from persons p where p.household_id = o.id and p.country_id = o.country_id and p.role_in_household = 'head'
                           order by p.created_at, p.id limit 1) hd on true
        where l.household_id = ${id}::uuid or l.linked_household_id = ${id}::uuid
        order by l.created_at, l.id`.execute(tx);
      const notes = await sql<{ id: string; person_id: string | null; body: string; created_by: string | null; created_at: Date }>`
        select id, person_id, body, created_by, created_at from case_notes
        where household_id = ${id}::uuid and country_id = ${countryId}::uuid order by created_at desc, id desc`.execute(tx);

      // Medical rows are filtered by RLS (app.can_medical) and again here: without `medical` the documents list has no
      // medical documents and the medicalNeeds key is absent altogether.
      const documents = await this.documents.forHousehold(tx, ctx, countryId, id);
      const medicalNeeds = await this.documents.medicalNeedsForHousehold(tx, ctx, countryId, id);

      // Tags (automatic; shown to everyone who opens the profile, never with the medical answers behind them).
      const tags = await sql<{ person_id: string; key: string; name_en: string; name_ar: string }>`
        select pt.person_id, t.key, t.name_en, t.name_ar
        from person_tags pt join tags t on t.id = pt.tag_id join persons p on p.id = pt.person_id
        where p.household_id = ${id}::uuid and pt.country_id = ${countryId}::uuid
        order by t.sort_order, t.name_en`.execute(tx);
      // C10: only an enrolment that started after the family's first tag history row can say "tags changed since enrolment"
      // (older enrolments have no history to compare with, so they never show it).
      const changed = await sql<{ changed: boolean }>`
        with h as (select th.added_on, th.removed_on from person_tag_history th join persons p on p.id = th.person_id
                   where p.household_id = ${id}::uuid and th.country_id = ${countryId}::uuid),
             first as (select min(added_on) as d from h)
        select exists (
          select 1 from enrollments e, first
          where e.household_id = ${id}::uuid and e.country_id = ${countryId}::uuid and e.status in ('active', 'waiting_list')
            and first.d is not null and e.started_on > first.d
            and exists (select 1 from h where h.added_on > e.started_on or h.removed_on > e.started_on)
        ) as changed`.execute(tx);

      // As with ID numbers: when the entry cannot be written, the request fails and no medical answer is sent.
      if (medicalNeeds?.length) {
        await sql`select app.audit_business('medical_view', null, ${JSON.stringify({ householdId: id, countryId, area: 'medical' })}::jsonb)`.execute(tx);
      }
      await this.recordOpen(tx, id);

      return {
        id: hh.id,
        refCode: hh.ref_code,
        status: hh.status,
        familyType: hh.family_type,
        intakeSource: hh.intake_source,
        preferredLanguage: hh.preferred_language,
        caseWorkerId: hh.case_worker_id,
        caseWorker: hh.case_worker_id ? { id: hh.case_worker_id, nameEn: hh.cw_name_en, nameAr: hh.cw_name_ar, active: hh.cw_active } : null,
        address: hh.address,
        housing: hh.housing,
        collectedTwice: hh.collected_twice,
        approvedAt: hh.approved_at ? hh.approved_at.toISOString() : null,
        createdAt: hh.created_at.toISOString(),
        tagsChangedSinceEnrolment: changed.rows[0]?.changed === true,
        erasure: await this.erasures.current(tx, id),
        members: members.rows.map((m) => ({
          id: m.id,
          roleInHousehold: m.role_in_household,
          nameAr: m.name_ar,
          nameEn: m.name_en,
          dob: m.dob,
          gender: m.gender,
          maritalStatus: m.marital_status,
          idLast4: m.id_last4,
          deceased: m.deceased,
          relationToHead: m.details?.relationToHead ?? null,
          schooling: m.details?.schooling ?? null,
          /** Answers of the registration form to the question list, by question id. */
          answers: m.details?.answers ?? {},
          email: m.details?.email ?? null,
          phones: m.phones,
          determination: m.d_status ? { status: m.d_status, reason: m.d_reason, validFrom: m.d_valid_from!.toISOString(), validTo: m.d_valid_to ? m.d_valid_to.toISOString() : null, expired: m.d_expired === true } : null,
          wakalahScopes: scopes.get(m.id) ?? [],
          tags: tags.rows.filter((x) => x.person_id === m.id).map((x) => ({ key: x.key, nameEn: x.name_en, nameAr: x.name_ar })),
        })),
        relations: relations.rows.map((r) => ({ id: r.id, personId: r.person_id, relatedPersonId: r.related_person_id, relation: r.relation, status: r.status, details: r.details })),
        links: links.rows.map((l) => ({
          id: l.id,
          direction: l.direction,
          householdId: l.household_id,
          refCode: l.ref_code,
          head: l.name_ar !== null || l.name_en !== null ? { nameAr: l.name_ar, nameEn: l.name_en } : null,
          reason: l.reason,
        })),
        notes: notes.rows.map((n) => ({ id: n.id, personId: n.person_id, body: n.body, createdBy: n.created_by, createdAt: n.created_at.toISOString() })),
        documents,
        ...(medicalNeeds ? { medicalNeeds } : {}),
      };
    });
  }

  /** Notes who opened the family's page, for the misuse check. The page opens whatever happens here: the savepoint keeps a failure out of its transaction. */
  private async recordOpen(tx: Kysely<DB>, householdId: string): Promise<void> {
    await sql`savepoint record_open`.execute(tx);
    try {
      await sql`select app.record_open(${householdId}::uuid)`.execute(tx);
    } catch (e) {
      await sql`rollback to savepoint record_open`.execute(tx);
      logWarn('families.record_open_failed', { code: pgCode(e) ?? 'unknown' }); // the code only: a database message can carry the row
    }
    await sql`release savepoint record_open`.execute(tx);
  }

  /** What a printed statement shows of a person: the household's ref_code and the person's display name (null when the person is not in the country). */
  async statementHeader(ctx: RequestCtx, countryId: string, personId: string, lang: 'ar' | 'en'): Promise<{ refCode: string | null; name: string } | null> {
    return withTx(ctx, async (tx) => {
      const r = await sql<{ ref_code: string | null; name_ar: string | null; name_en: string | null }>`
        select h.ref_code, p.name_ar, p.name_en from persons p
        join households h on h.id = p.household_id and h.country_id = p.country_id
        where p.id = ${personId}::uuid and p.country_id = ${countryId}::uuid`.execute(tx);
      const x = r.rows[0];
      if (!x) return null;
      return { refCode: x.ref_code, name: (lang === 'ar' ? x.name_ar ?? x.name_en : x.name_en ?? x.name_ar) ?? '' };
    });
  }

  /** The registration form's answer to "would you rent?" (housing.answers.wouldRent) of a displaced family; the nightly check then knows whether housing support fits it. */
  async patchWouldRent(ctx: RequestCtx, countryId: string, householdId: string, { wouldRent }: WouldRentInput): Promise<{ id: string }> {
    return withTx(ctx, async (tx) => {
      const h = (await sql<{ type: string | null }>`select housing ->> 'type' as type from households where id = ${householdId}::uuid and country_id = ${countryId}::uuid for update`.execute(tx)).rows[0];
      if (!h) throw new NotFoundException({ error: 'household_not_found', message: 'This household is not in your countries. Check the family, or ask a Country Manager if it should be listed.' });
      if (h.type !== 'displaced') {
        throw new ConflictException({ error: 'would_rent_not_displaced', message: 'This question is only for a displaced family, and this family is recorded with another living situation. Reload the page.' });
      }
      await sql`update households set housing = housing || jsonb_build_object('answers', coalesce(housing -> 'answers', '{}'::jsonb) || jsonb_build_object('wouldRent', ${wouldRent}::text)) where id = ${householdId}::uuid`.execute(tx);
      await retagHousehold(tx, ctx, householdId);
      return { id: householdId };
    });
  }

  /** The profile's evacuation edit: only evacuated / evacuated_on of an existing medical_needs row, then the family is retagged. */
  async patchEvacuation(ctx: RequestCtx, countryId: string, personId: string, body: EvacuationUpdate): Promise<{ id: string }> {
    if (!holdsMedical(ctx, countryId)) {
      throw new ForbiddenException({ error: 'medical_forbidden', message: 'Changing evacuation answers needs the medical permission in this country. Ask a Country Manager or System Admin to grant it.' });
    }
    return withTx(ctx, async (tx) => {
      const p = (await sql<{ household_id: string }>`select household_id from persons where id = ${personId}::uuid and country_id = ${countryId}::uuid`.execute(tx)).rows[0];
      if (!p) throw new NotFoundException('person not found');
      const r = await sql`
        update medical_needs set evacuated = ${body.evacuated}, evacuated_on = ${body.evacuated ? body.evacuatedOn ?? null : null}::date
        where person_id = ${personId}::uuid and country_id = ${countryId}::uuid returning id`.execute(tx);
      if (r.rows.length === 0) {
        throw new NotFoundException({ error: 'medical_need_not_found', message: 'This person has no medical needs on file, so there is no evacuation answer to change. Medical needs are added at intake.' });
      }
      await retagHousehold(tx, ctx, p.household_id);
      return { id: personId };
    });
  }

  async patchPerson(ctx: RequestCtx, countryId: string, id: string, raw: unknown): Promise<{ id: string }> {
    return withTx(ctx, async (tx) => {
      const body = await this.parse(tx, countryId, raw, makePersonPatchSchema);
      const r = await sql<DbPerson>`
        select id, household_id, country_id, role_in_household, name_ar, name_en, dob::text as dob, gender, marital_status, id_number_enc, id_last4, deceased
        from persons where id = ${id}::uuid and country_id = ${countryId}::uuid for update`.execute(tx);
      const cur = r.rows[0];
      if (!cur) throw new NotFoundException('person not found');

      const has = (k: keyof PersonPatchInput) => Object.prototype.hasOwnProperty.call(body, k);
      const nameAr = has('nameAr') ? body.nameAr ?? null : cur.name_ar;
      const nameEn = has('nameEn') ? body.nameEn ?? null : cur.name_en;
      if (!nameAr && !nameEn) throw new UnprocessableEntityException({ error: 'name_required' });

      let idCols: { touch: boolean; enc: Buffer | null; last4: string | null; hmac: Buffer | null } = { touch: false, enc: null, last4: null, hmac: null };
      if (has('idNumber')) {
        const plain = body.idNumber;
        if (plain === null || plain === undefined || plain.trim() === '') {
          idCols = { touch: true, enc: null, last4: null, hmac: null };
        } else {
          this.validId(plain);
          if (body.confirmDuplicates !== true) await this.assertNoDuplicate(tx, plain, id);
          const s = await this.ids.seal(plain, idContext(id));
          idCols = { touch: true, enc: s.enc, last4: s.last4, hmac: s.hmac };
        }
      }

      const before = has('dob') ? await this.notYounger(tx, cur.household_id) : null;
      await sql`
        update persons set
          name_ar = ${nameAr}, name_en = ${nameEn},
          -- a name written in one piece here no longer has the parts given at intake
          details = details #- (case when name_ar is distinct from ${nameAr} then '{nameParts,ar}' else '{}' end)::text[]
                            #- (case when name_en is distinct from ${nameEn} then '{nameParts,en}' else '{}' end)::text[],
          dob = ${has('dob') ? body.dob ?? null : cur.dob}::date,
          gender = ${has('gender') ? body.gender ?? null : cur.gender},
          marital_status = ${has('maritalStatus') ? body.maritalStatus ?? null : cur.marital_status},
          deceased = ${has('deceased') ? body.deceased === true : cur.deceased},
          id_number_enc = case when ${idCols.touch}::boolean then ${idCols.enc} else id_number_enc end,
          id_last4 = case when ${idCols.touch}::boolean then ${idCols.last4} else id_last4 end,
          id_hmac = case when ${idCols.touch}::boolean then ${idCols.hmac} else id_hmac end
        where id = ${id}::uuid`.execute(tx);

      if (before) await this.assertYounger(tx, cur.household_id, before);

      if (has('phone')) await this.setOwnPhone(tx, countryId, id, body.phone ?? null);
      await retagHousehold(tx, ctx, cur.household_id);
      return { id };
    });
  }

  /** Which people of a household break the parent and child age rule, by id. */
  private async notYounger(tx: Kysely<DB>, householdId: string): Promise<string[]> {
    const rows = (await sql<{ id: string; family_type: string | null; role: string; dob: string | null; relation: string | null }>`
      select p.id, h.family_type, p.role_in_household as role, p.dob::text as dob, p.details ->> 'relationToHead' as relation
      from persons p join households h on h.id = p.household_id where p.household_id = ${householdId}::uuid order by p.created_at, p.id`.execute(tx)).rows;
    return childrenNotYounger(rows[0]?.family_type ?? null, rows.map((r) => ({ roleInHousehold: r.role, dob: r.dob, relationToHead: r.relation }))).map((i) => rows[i]!.id);
  }

  /** Refuses a change that makes a child older than the parents. A family already recorded so stays editable: only new conflicts count. */
  private async assertYounger(tx: Kysely<DB>, householdId: string, before: string[]): Promise<void> {
    if ((await this.notYounger(tx, householdId)).every((id) => before.includes(id))) return;
    throw new UnprocessableEntityException({
      error: 'child_not_younger',
      message: 'A son or daughter must be younger than their parents. Check the dates of birth of the child and of the parents. If this is not their child, add the person as "Other child".',
    });
  }

  async addMember(ctx: RequestCtx, countryId: string, householdId: string, raw: unknown): Promise<{ id: string }> {
    return withTx(ctx, async (tx) => {
      const body: AddMemberInput = await this.parse(tx, countryId, raw, makeAddMemberSchema);
      const h = await sql`select 1 from households where id = ${householdId}::uuid and country_id = ${countryId}::uuid for share`.execute(tx);
      if (h.rows.length === 0) throw new NotFoundException('household not found');

      const personId = randomUUID();
      let enc: Buffer | null = null;
      let last4: string | null = null;
      let hmac: Buffer | null = null;
      if (body.idNumber && body.idNumber.trim() !== '') {
        this.validId(body.idNumber);
        if (body.confirmDuplicates !== true) await this.assertNoDuplicate(tx, body.idNumber, personId);
        const s = await this.ids.seal(body.idNumber, idContext(personId));
        ({ enc, last4, hmac } = s);
      }
      const before = await this.notYounger(tx, householdId);
      const details = { ...(body.relationToHead ? { relationToHead: body.relationToHead } : {}), ...(body.schooling ? { schooling: body.schooling } : {}) };
      await sql`
        insert into persons (id, country_id, household_id, role_in_household, name_ar, name_en, dob, gender, marital_status, id_number_enc, id_last4, id_hmac, details)
        values (${personId}::uuid, ${countryId}::uuid, ${householdId}::uuid, ${body.roleInHousehold}, ${body.nameAr ?? null}, ${body.nameEn ?? null}, ${body.dob}::date,
                ${body.gender}, ${body.maritalStatus ?? null}, ${enc}, ${last4}, ${hmac}, ${JSON.stringify(details)}::jsonb)`.execute(tx);
      await this.assertYounger(tx, householdId, before);
      if (body.phone) await this.setOwnPhone(tx, countryId, personId, body.phone);
      await retagHousehold(tx, ctx, householdId);
      return { id: personId };
    });
  }

  async changeHead(ctx: RequestCtx, countryId: string, householdId: string, body: ChangeHeadInput): Promise<{ headId: string }> {
    return withTx(ctx, async (tx) => {
      const rows = await sql<{ id: string; role_in_household: string; deceased: boolean }>`
        select id, role_in_household, deceased from persons
        where household_id = ${householdId}::uuid and country_id = ${countryId}::uuid for update`.execute(tx);
      if (rows.rows.length === 0) throw new NotFoundException('household not found');
      const next = rows.rows.find((p) => p.id === body.personId);
      if (!next) throw new NotFoundException('person not found in this household');
      if (next.deceased) throw new UnprocessableEntityException({ error: 'head_deceased' });
      const olds = rows.rows.filter((p) => p.role_in_household === 'head' && p.id !== next.id);
      if (next.role_in_household === 'head' && olds.length === 0) return { headId: next.id };

      // The old head takes the new head's previous role when it is an adult role, otherwise other_adult.
      const adultRole = ['spouse', 'parent', 'sibling', 'other_adult'].includes(next.role_in_household) ? next.role_in_household : 'other_adult';
      for (const o of olds) await sql`update persons set role_in_household = ${adultRole} where id = ${o.id}::uuid`.execute(tx);
      await sql`update persons set role_in_household = 'head' where id = ${next.id}::uuid`.execute(tx);
      await retagHousehold(tx, ctx, householdId);
      // The reason is about the family, so it is kept with the family and not in the audit log (0114).
      await sql`
        insert into case_notes (country_id, household_id, person_id, body)
        values (${countryId}::uuid, ${householdId}::uuid, ${next.id}::uuid, ${`تغيير رب الأسرة / Head of family changed: ${body.reason}`})`.execute(tx);
      await sql`select app.audit_business('head_change', null, ${JSON.stringify({ householdId, personId: next.id, previousHeadIds: olds.map((o) => o.id), countryId })}::jsonb)`.execute(tx);
      return { headId: next.id };
    });
  }

  async addNote(ctx: RequestCtx, countryId: string, householdId: string, body: AddNoteInput): Promise<{ id: string }> {
    return withTx(ctx, async (tx) => {
      const h = await sql`select 1 from households where id = ${householdId}::uuid and country_id = ${countryId}::uuid`.execute(tx);
      if (h.rows.length === 0) throw new NotFoundException('household not found');
      if (body.personId) {
        const p = await sql`select 1 from persons where id = ${body.personId}::uuid and household_id = ${householdId}::uuid and country_id = ${countryId}::uuid`.execute(tx);
        if (p.rows.length === 0) throw new NotFoundException('person not found in this household');
      }
      const r = await sql<{ id: string }>`
        insert into case_notes (country_id, household_id, person_id, body) values (${countryId}::uuid, ${householdId}::uuid, ${body.personId ?? null}::uuid, ${body.body})
        returning id`.execute(tx);
      return { id: r.rows[0]!.id };
    });
  }

  /** Returns the full number and writes the id_decrypt audit row in the same transaction. The plain value is never logged. */
  async revealIdNumber(ctx: RequestCtx, countryId: string, personId: string): Promise<{ idNumber: string }> {
    return withTx(ctx, async (tx) => {
      const r = await sql<{ id_number_enc: Buffer | null }>`
        select id_number_enc from persons where id = ${personId}::uuid and country_id = ${countryId}::uuid`.execute(tx);
      if (r.rows.length === 0) throw new NotFoundException('person not found');
      const enc = r.rows[0]!.id_number_enc;
      if (!enc) throw new NotFoundException('no id number on file');
      const idNumber = await this.ids.open(enc, idContext(personId));
      await sql`select app.audit_business('id_decrypt', null, ${JSON.stringify({ personId, countryId })}::jsonb)`.execute(tx);
      return { idNumber };
    });
  }

  // ---- helpers

  private async parse<S extends { parse(v: unknown): unknown }>(tx: Kysely<DB>, countryId: string, raw: unknown, make: (code?: string) => S): Promise<ReturnType<S['parse']>> {
    const c = await sql<{ phone_code: string }>`select phone_code from countries where id = ${countryId}::uuid`.execute(tx);
    return make(c.rows[0]?.phone_code).parse(raw) as ReturnType<S['parse']>;
  }

  private validId(plain: string): void {
    try {
      canonicalIdNumber(plain);
    } catch {
      throw new UnprocessableEntityException({ error: 'invalid_id_number' });
    }
  }

  /** id_hmac match across every country in the session scope (RLS bounds it), never comparing plaintext. */
  private async assertNoDuplicate(tx: Kysely<DB>, plain: string, selfId: string): Promise<void> {
    const hmac = this.ids.hmac(plain);
    const rows = await sql<{ person_id: string; household_id: string; ref_code: string | null; person_name: string; country_id: string }>`
      select p.id as person_id, p.household_id, h.ref_code, coalesce(p.name_ar, p.name_en) as person_name, p.country_id
      from persons p join households h on h.id = p.household_id
      where p.country_id = any (app.staff_country_ids()) and p.id_hmac = ${hmac} and p.id <> ${selfId}::uuid
      order by p.created_at, p.id limit ${MAX_MATCHES}`.execute(tx);
    if (rows.rows.length > 0) {
      throw new PossibleDuplicateError(
        rows.rows.map((r) => ({ personId: r.person_id, householdId: r.household_id, refCode: r.ref_code, personName: r.person_name, countryId: r.country_id })),
      );
    }
  }

  /** Sets (or with null clears) the person's own phone contact. */
  private async setOwnPhone(tx: Kysely<DB>, countryId: string, personId: string, e164: string | null): Promise<void> {
    let phoneId: string | null = null;
    if (e164) {
      await sql`insert into phone_numbers (e164) values (${e164}) on conflict (e164) do nothing`.execute(tx);
      const n = await sql<{ id: string }>`select id from phone_numbers where e164 = ${e164}`.execute(tx);
      phoneId = n.rows[0]!.id;
    }
    const upd = await sql`
      update person_contacts set phone_number_id = ${phoneId}::uuid
      where person_id = ${personId}::uuid and country_id = ${countryId}::uuid and contact_role = 'own'`.execute(tx);
    if (Number(upd.numAffectedRows ?? 0) === 0 && phoneId) {
      await sql`insert into person_contacts (country_id, person_id, phone_number_id, contact_role) values (${countryId}::uuid, ${personId}::uuid, ${phoneId}::uuid, 'own')`.execute(tx);
    }
  }
}
