import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { sql, type Kysely, type RawBuilder } from 'kysely';
import { Money, toUsdMinor, type CurrencyCode, type JournalKind, type Page, type PageQuery, type WakalahScope } from '@bms/shared';
import type { DB } from '../../platform/db';
import { csvCell, csvDocument } from '../../platform/csv';
import { decodeKeyCursor, invalidCursor, toKeyPage } from '../../platform/pagination';
import { withTx, type RequestCtx } from '../../platform/tx';
import { RatesService } from '../rates/rates.service';
import { eventCols, toEventView, type AssistanceEventView, type EventRow } from './assistance.service';
import { toBalances, type AccountBalanceRow, type BalanceView } from './ledger.service';

// ---------------------------------------------------------------------------------------------------------------- views

/** A person's aid totals and held zakat (Profile, Money). Amounts are decimal strings in the currency's digits. */
export interface PersonMoneyView {
  /** The person's household (Log assistance opens on a person and needs the household's members). */
  householdId: string;
  /** Programs with an active enrollment of the household (person_id null) or of this person: what Monthly program mode lists. */
  enrolledProgramIds: string[];
  totals: {
    /** Stored USD of every event for the person plus its reversal rows (a reversed pair nets to 0); pending_rate events excluded. */
    usd: string;
    /** The same sum per event currency (pending_rate events included); currencies netting to zero are left out. */
    byCurrency: Array<{ currency: CurrencyCode; amount: string }>;
    /** Recorded events that are not reversed and not reversal rows. */
    events: number;
    lastEventDate: string | null;
    /** Of those, the ones still waiting for a rate. */
    pendingRateCount: number;
  };
  held: BalanceView[];
  /** The held balances in USD at the latest confirmed rates (USD = 1), half-even; null if a currency has no confirmed rate. */
  heldUsdApprox: string | null;
  /** The calendar year (in the country's time zone) that byProgram covers. */
  year: number;
  /** This year per program, by event date: stored USD (reversal rows net it; pending_rate excluded), events and pending as in totals. */
  byProgram: Array<{ program: { id: string; nameAr: string; nameEn: string }; usd: string; events: number; pendingRateCount: number }>;
  /** The person's last 4 events (newest event date, then newest logged), reversal rows left out; a reversed one has status reversed. */
  recent: HouseholdEventView[];
}

export interface NameRef { id: string; nameAr: string | null; nameEn: string | null }

/** One row of a household's assistance history. */
export interface HouseholdEventView extends AssistanceEventView {
  program: { id: string; nameAr: string; nameEn: string };
  /** The person the aid is for. */
  person: NameRef;
  /** The household member who received it. */
  collectedBy: NameRef;
  /** The user who logged it; null for system rows without a user. */
  loggedBy: { id: string; nameAr: string | null; nameEn: string } | null;
  /** A held-trust spend journal exists for it. */
  hasJournal: boolean;
  /** The distribution it was collected at (its title), or null for a manual entry. */
  distributionId: string | null;
  distributionTitle: string | null;
}

export type WakalahStatus = 'active' | 'future' | 'expired' | 'revoked';

/** A person holding (or who held) zakat under a wakalah. Never an ID number, its last digits, a date of birth or medical detail. */
export interface HolderView {
  personId: string;
  nameAr: string | null;
  nameEn: string | null;
  householdId: string;
  householdRefCode: string | null;
  /** The best status among the person's wakalahs (active, then future, expired, revoked); null with no wakalah. */
  status: WakalahStatus | null;
  /** The scopes of the wakalahs with that status. */
  scopes: WakalahScope[];
  /** The latest end of the wakalahs with that status; null if one of them is open-ended (or no wakalah). */
  validUntil: string | null;
  wakalahs: Array<{ id: string; scopes: WakalahScope[]; validFrom: string; validUntil: string | null; status: WakalahStatus; revokedAt: string | null }>;
  held: BalanceView[];
}

/** The known fields of a journal's memo (ledger_journals.memo is JSON text). Unknown fields are dropped. */
export interface JournalMemo {
  receivedOn?: string; note?: string; asOf?: string; reason?: string; method?: string; reference?: string; wakalahId?: string;
  reversalRequestId?: string; rateDate?: string; fromRateId?: string | null; fromUsdPerUnit?: string; toRateId?: string | null; toUsdPerUnit?: string;
}

/** One entry on a person's held or payout_due account, with both running balances of its currency after it. */
export interface JournalEntryView {
  entryId: string;
  journalId: string;
  kind: JournalKind;
  createdAt: string;
  createdBy: string;
  account: 'held' | 'payout_due';
  currency: CurrencyCode;
  amount: string;
  heldBalance: string;
  payoutDueBalance: string;
  eventId: string | null;
  reversesJournalId: string | null;
  donorRef: string | null;
  sourceRef: string | null;
  scope: WakalahScope | null;
  memo: JournalMemo | null;
}

/** The ledger page counters (plan call 14), country-level aggregates. */
export interface LedgerCountersView {
  activeWakalahs: number;
  expiringIn30Days: number;
  missingNeeded: number;
  held: Array<{ currency: CurrencyCode; amount: string }>;
  /** The held totals in USD at the latest confirmed rates ("≈"); null if a currency has no confirmed rate. */
  heldUsdApprox: string | null;
  /** When these were counted (cached for 5 minutes per country). */
  computedAt: string;
}

export type StatementLang = 'en' | 'ar';

// ------------------------------------------------------------------------------------------------------------- helpers

const personNotFound = (personId: string) => new NotFoundException({
  error: 'person_not_found', personId,
  message: 'This person does not exist in the selected country. Check the country you are working in.',
});
const householdNotFound = (householdId: string) => new NotFoundException({
  error: 'household_not_found', householdId,
  message: 'This household does not exist in the selected country. Check the country you are working in.',
});

/** A calendar date, checked as a real day (so '2026-02-31' is refused before it reaches a ::date cast). */
function isDate(v: string | null): v is string {
  if (v === null || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}
/** A UTC timestamp with microseconds as STAMP below writes it. */
function isStamp(v: string | null): v is string {
  const m = v === null ? null : /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})\.\d{6}Z$/.exec(v);
  return !!m && isDate(m[1]!) && Number(m[2]) < 24 && Number(m[3]) < 60 && Number(m[4]) < 60;
}
/** A cursor's single sort value, validated before any cast: a tampered cursor is the coded 422, never a 500. */
function cursorValue(cursor: string | undefined, valid: (v: string | null) => boolean): { value: string; id: string } | null {
  const after = decodeKeyCursor(cursor, 1);
  if (!after) return null;
  const v = after.values[0] ?? null;
  if (!valid(v)) throw invalidCursor();
  return { value: v as string, id: after.id };
}
const STAMP = (col: RawBuilder<unknown>) => sql`to_char(${col} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

const MEMO_KEYS: Array<keyof JournalMemo> = [
  'receivedOn', 'note', 'asOf', 'reason', 'method', 'reference', 'wakalahId', 'reversalRequestId', 'rateDate', 'fromRateId', 'fromUsdPerUnit',
  'toRateId', 'toUsdPerUnit',
];
/** The memo's known string fields (rate ids may be null: USD has no rate row); anything unparsable is null. */
export function parseMemo(text: string | null): JournalMemo | null {
  if (text === null) return null;
  let o: unknown;
  try {
    o = JSON.parse(text);
  } catch {
    return null;
  }
  if (!o || typeof o !== 'object' || Array.isArray(o)) return null;
  const out: Record<string, string | null> = {};
  for (const k of MEMO_KEYS) {
    const v = (o as Record<string, unknown>)[k];
    if (typeof v === 'string' || (v === null && (k === 'fromRateId' || k === 'toRateId'))) out[k] = v;
  }
  return out as JournalMemo;
}

const WAKALAH_RANK: Record<WakalahStatus, number> = { active: 0, future: 1, expired: 2, revoked: 3 };
const COUNTERS_TTL_MS = 5 * 60 * 1000;

const CSV_HEADERS: Record<StatementLang, string[]> = {
  en: ['Date', 'Entry', 'Account', 'Currency', 'Amount', 'Held balance', 'Payout due balance', 'Donor ref', 'Source ref', 'Note'],
  ar: ['التاريخ', 'القيد', 'الحساب', 'العملة', 'المبلغ', 'الرصيد المحتجز', 'الرصيد المستحق للصرف', 'مرجع المتبرع', 'المرجع', 'ملاحظة'],
};
const CSV_KIND: Record<StatementLang, Record<JournalKind, string>> = {
  en: { receipt: 'Receipt', spend: 'Spend', payout: 'Payout', conversion: 'Conversion', reversal: 'Reversal', opening_balance: 'Opening balance' },
  ar: { receipt: 'استلام', spend: 'صرف', payout: 'دفع الرصيد', conversion: 'تحويل عملة', reversal: 'عكس قيد', opening_balance: 'رصيد افتتاحي' },
};
const CSV_ACCOUNT: Record<StatementLang, Record<'held' | 'payout_due', string>> = {
  en: { held: 'Held', payout_due: 'Payout due' },
  ar: { held: 'محتجز', payout_due: 'مستحق للصرف' },
};
type NamedEventRow = EventRow & {
  program_name_ar: string; program_name_en: string; for_ar: string | null; for_en: string | null; by_ar: string | null; by_en: string | null;
  user_ar: string | null; user_en: string | null; distribution_id: string | null; distribution_title: string | null;
};
const toHouseholdEvent = (x: NamedEventRow): HouseholdEventView => ({
  ...toEventView(x),
  program: { id: x.program_id, nameAr: x.program_name_ar, nameEn: x.program_name_en },
  person: { id: x.person_id, nameAr: x.for_ar, nameEn: x.for_en },
  collectedBy: { id: x.collected_by_person_id, nameAr: x.by_ar, nameEn: x.by_en },
  loggedBy: x.user_en === null ? null : { id: x.created_by, nameAr: x.user_ar, nameEn: x.user_en },
  hasJournal: x.journal_id !== null,
  distributionId: x.distribution_id,
  distributionTitle: x.distribution_title,
});

interface JournalRow {
  entry_id: string; journal_id: string; kind: JournalKind; created_at: Date; stamp: string; created_by: string; account: 'held' | 'payout_due';
  currency: CurrencyCode; amount_minor: string; held_minor: string; due_minor: string; event_id: string | null; reverses_journal_id: string | null;
  donor_ref: string | null; source_ref: string | null; scope: WakalahScope | null; memo: string | null;
}

@Injectable()
export class MoneyReadService {
  /** The clock of the counters cache (tests move it). */
  now: () => number = () => Date.now();
  private readonly countersCache = new Map<string, { at: number; value: LedgerCountersView }>();

  constructor(@Inject(RatesService) private readonly rates: RatesService) {}

  // ------------------------------------------------------------------------------------------- GET /persons/:id/money

  async personMoney(ctx: RequestCtx, countryId: string, personId: string): Promise<PersonMoneyView> {
    return withTx(ctx, async (tx) => {
      const who = await sql<{ household_id: string; programs: string[] }>`
        select p.household_id,
               coalesce((select array_agg(distinct en.program_id::text) from enrollments en
                          where en.country_id = p.country_id and en.household_id = p.household_id and en.status = 'active'
                            and (en.person_id is null or en.person_id = p.id)), '{}') as programs
        from persons p where p.id = ${personId}::uuid and p.country_id = ${countryId}::uuid`.execute(tx);
      if (!who.rows[0]) throw personNotFound(personId);
      const t = await sql<{ usd: string; events: number; last: string | null; pending: number }>`
        select coalesce(sum(e.usd_amount_minor) filter (where not e.flag_pending_rate), 0)::text as usd,
               count(*) filter (where e.status = 'recorded' and e.reverses_event_id is null)::int as events,
               to_char(max(e.event_date) filter (where e.status = 'recorded' and e.reverses_event_id is null), 'YYYY-MM-DD') as last,
               count(*) filter (where e.status = 'recorded' and e.reverses_event_id is null and e.flag_pending_rate)::int as pending
        from assistance_events e where e.country_id = ${countryId}::uuid and e.person_id = ${personId}::uuid`.execute(tx);
      const c = await sql<{ currency: CurrencyCode; amount: string }>`
        select trim(e.currency) as currency, sum(e.amount_minor)::text as amount
        from assistance_events e where e.country_id = ${countryId}::uuid and e.person_id = ${personId}::uuid
        group by e.currency having sum(e.amount_minor) <> 0 order by e.currency`.execute(tx);
      const held = await this.balancesOf(tx, [personId]);
      const balances = held.get(personId) ?? [];
      const row = t.rows[0]!;
      const y = await sql<{ year: number }>`
        select extract(year from (now() at time zone time_zone))::int as year from countries where id = ${countryId}::uuid`.execute(tx);
      const year = y.rows[0]!.year;
      const p = await sql<{ id: string; name_ar: string; name_en: string; usd: string; events: number; pending: number }>`
        select pr.id, pr.name_ar, pr.name_en,
               coalesce(sum(e.usd_amount_minor) filter (where not e.flag_pending_rate), 0)::text as usd,
               count(*) filter (where e.status = 'recorded' and e.reverses_event_id is null)::int as events,
               count(*) filter (where e.status = 'recorded' and e.reverses_event_id is null and e.flag_pending_rate)::int as pending
        from assistance_events e join programs pr on pr.id = e.program_id
        where e.country_id = ${countryId}::uuid and e.person_id = ${personId}::uuid
          and e.event_date >= make_date(${year}::int, 1, 1) and e.event_date < make_date(${year}::int + 1, 1, 1)
        group by pr.id, pr.name_ar, pr.name_en
        having count(*) filter (where e.status = 'recorded' and e.reverses_event_id is null) > 0
        order by sum(e.usd_amount_minor) filter (where not e.flag_pending_rate) desc nulls last, pr.name_en, pr.id`.execute(tx);
      const recent = await this.eventsWithNames(tx, sql`
        select * from assistance_events e
        where e.country_id = ${countryId}::uuid and e.person_id = ${personId}::uuid and e.reverses_event_id is null
        order by e.event_date desc, e.created_at desc, e.id desc limit 4`, sql`e.event_date desc, e.created_at desc, e.id desc`);
      return {
        householdId: who.rows[0].household_id,
        enrolledProgramIds: who.rows[0].programs,
        totals: {
          usd: Money.fromMinor(BigInt(row.usd), 'USD').toString(),
          byCurrency: c.rows.map((x) => ({ currency: x.currency, amount: Money.fromMinor(BigInt(x.amount), x.currency).toString() })),
          events: row.events,
          lastEventDate: row.last,
          pendingRateCount: row.pending,
        },
        held: balances,
        heldUsdApprox: await this.usdApprox(tx, countryId, balances.map((b) => Money.parse(b.held, b.currency))),
        year,
        byProgram: p.rows.map((x) => ({
          program: { id: x.id, nameAr: x.name_ar, nameEn: x.name_en },
          usd: Money.fromMinor(BigInt(x.usd), 'USD').toString(), events: x.events, pendingRateCount: x.pending,
        })),
        recent,
      };
    });
  }

  // ------------------------------------------------------------------------------------ GET /households/:id/assistance

  async householdAssistance(ctx: RequestCtx, countryId: string, householdId: string, q: PageQuery & { cursor?: string }): Promise<Page<HouseholdEventView>> {
    const after = cursorValue(q.cursor, isDate);
    return withTx(ctx, async (tx) => {
      const hh = await sql`select 1 from households where id = ${householdId}::uuid and country_id = ${countryId}::uuid`.execute(tx);
      if (!hh.rows[0]) throw householdNotFound(householdId);
      const keyset = after ? sql`(e.event_date, e.id) < (${after.value}::date, ${after.id}::uuid)` : sql`true`;
      const rows = await this.namedEventRows(tx, sql`
        select * from assistance_events e
        where e.country_id = ${countryId}::uuid and e.household_id = ${householdId}::uuid and ${keyset}
        order by e.event_date desc, e.id desc
        limit ${q.limit + 1}`, sql`e.event_date desc, e.id desc`);
      const page = toKeyPage(rows, q, (x) => [x.event_date]);
      return { items: page.items.map(toHouseholdEvent), nextCursor: page.nextCursor };
    });
  }

  /** Event rows picked by `picked` (a select over assistance_events aliased e), joined to the names the history shows, in `order`. */
  private async namedEventRows(tx: Kysely<DB>, picked: RawBuilder<unknown>, order: RawBuilder<unknown>): Promise<NamedEventRow[]> {
    const r = await sql<NamedEventRow>`
      select ${eventCols}, pr.name_ar as program_name_ar, pr.name_en as program_name_en,
             pf.name_ar as for_ar, pf.name_en as for_en, pc.name_ar as by_ar, pc.name_en as by_en, u.name_ar as user_ar, u.name_en as user_en,
             e.distribution_id, d.title as distribution_title
      from (${picked}) e
      join programs pr on pr.id = e.program_id
      join persons pf on pf.id = e.person_id
      join persons pc on pc.id = e.collected_by_person_id
      left join users u on u.id = e.created_by
      left join distributions d on d.id = e.distribution_id
      order by ${order}`.execute(tx);
    return r.rows;
  }

  private async eventsWithNames(tx: Kysely<DB>, picked: RawBuilder<unknown>, order: RawBuilder<unknown>): Promise<HouseholdEventView[]> {
    return (await this.namedEventRows(tx, picked, order)).map(toHouseholdEvent);
  }

  // ------------------------------------------------------------------------------------------------ GET /ledger/holders

  /**
   * Persons of the country with any wakalah or person ledger account, in name order (keyset on the name, ar-x-icu, then
   * id). `q` matches every word against the name words through app.person_ids_by_name (0035; the Phase 2 trigram match).
   */
  async holders(ctx: RequestCtx, countryId: string, q: PageQuery & { cursor?: string; q?: string; personId?: string }): Promise<Page<HolderView>> {
    const after = cursorValue(q.cursor, (v) => v !== null);
    return withTx(ctx, async (tx) => {
      const search = q.q ? sql`and p.id = any (array(select app.person_ids_by_name(${countryId}::uuid, ${q.q}::text)))` : sql``;
      // a family whose data was deleted is not listed; its person's own page still opens
      const only = q.personId ? sql`and p.id = ${q.personId}::uuid` : sql`and h.erased_at is null`;
      const keyset = after
        ? sql`and (coalesce(p.name_ar, p.name_en) collate "ar-x-icu", p.id) > (${after.value}::text collate "ar-x-icu", ${after.id}::uuid)`
        : sql``;
      const r = await sql<{ id: string; name_ar: string | null; name_en: string | null; household_id: string; ref_code: string | null; sort_name: string }>`
        select p.id, p.name_ar, p.name_en, p.household_id, h.ref_code, coalesce(p.name_ar, p.name_en) as sort_name
        from persons p join households h on h.id = p.household_id
        where p.country_id = ${countryId}::uuid
          and (exists (select 1 from wakalah_authorizations w where w.person_id = p.id)
               or exists (select 1 from ledger_accounts a where a.person_id = p.id))
          ${search} ${only} ${keyset}
        order by coalesce(p.name_ar, p.name_en) collate "ar-x-icu", p.id
        limit ${q.limit + 1}`.execute(tx);
      const page = toKeyPage(r.rows, q, (x) => [x.sort_name]);
      const ids = page.items.map((x) => x.id);
      const w = ids.length ? await sql<{ id: string; person_id: string; scopes: WakalahScope[]; valid_from: string; valid_until: string | null; status: WakalahStatus; revoked_at: Date | null }>`
        select w.id, w.person_id, w.scopes, w.revoked_at, to_char(w.valid_from, 'YYYY-MM-DD') as valid_from, to_char(w.valid_until, 'YYYY-MM-DD') as valid_until,
               case when w.revoked_at is not null then 'revoked'
                    when w.valid_from > t.today then 'future'
                    when w.valid_until is not null and w.valid_until < t.today then 'expired'
                    else 'active' end as status
        from wakalah_authorizations w
        cross join (select (now() at time zone c.time_zone)::date as today from countries c where c.id = ${countryId}::uuid) t
        where w.person_id = any (${ids}::uuid[])
        order by w.valid_from desc, w.id`.execute(tx) : { rows: [] };
      const balances = await this.balancesOf(tx, ids);
      return {
        items: page.items.map((x) => {
          const mine = w.rows.filter((y) => y.person_id === x.id);
          const best = mine.reduce<WakalahStatus | null>((b, y) => (b === null || WAKALAH_RANK[y.status] < WAKALAH_RANK[b] ? y.status : b), null);
          const top = mine.filter((y) => y.status === best);
          return {
            personId: x.id, nameAr: x.name_ar, nameEn: x.name_en, householdId: x.household_id, householdRefCode: x.ref_code,
            status: best,
            scopes: [...new Set(top.flatMap((y) => y.scopes))],
            validUntil: top.length === 0 || top.some((y) => y.valid_until === null) ? null : top.map((y) => y.valid_until!).sort().at(-1)!,
            wakalahs: mine.map((y) => ({ id: y.id, scopes: y.scopes, validFrom: y.valid_from, validUntil: y.valid_until, status: y.status, revokedAt: y.revoked_at ? y.revoked_at.toISOString() : null })),
            held: balances.get(x.id) ?? [],
          };
        }),
        nextCursor: page.nextCursor,
      };
    });
  }

  // ------------------------------------------------------------------------------ GET /ledger/persons/:id/journal (+csv)

  /** The person's held and payout_due entries, oldest first (keyset on the journal's created_at, then the entry id). */
  async journal(ctx: RequestCtx, countryId: string, personId: string, q: PageQuery & { cursor?: string }): Promise<Page<JournalEntryView>> {
    const after = cursorValue(q.cursor, isStamp);
    return withTx(ctx, async (tx) => {
      await this.requirePerson(tx, countryId, personId);
      const keyset = after ? sql`where (x.created_at, x.entry_id) > (${after.value}::timestamptz, ${after.id}::uuid)` : sql``;
      const rows = await this.journalRows(tx, countryId, personId, keyset, sql`limit ${q.limit + 1}`);
      const page = toKeyPage(rows.map((x) => ({ ...x, id: x.entry_id })), q, (x) => [x.stamp]);
      return { items: page.items.map(toJournalEntry), nextCursor: page.nextCursor };
    });
  }

  /**
   * Every entry of journal() as table cells: the CSV's columns and order, plain text (no quoting). The CSV and the PDF statement
   * export both use this, so they cannot disagree. The person must be in `countryId` (else person_not_found).
   */
  async statementRows(ctx: RequestCtx, countryId: string, personId: string, lang: StatementLang, asCsv = false): Promise<{ columns: string[]; rows: string[][] }> {
    return withTx(ctx, async (tx) => {
      await this.requirePerson(tx, countryId, personId);
      // the PDF has its own entry (export_requested)
      if (asCsv) await sql`select app.audit_business('statement_exported', null, ${JSON.stringify({ personId, countryId })}::jsonb)`.execute(tx);
      const rows = (await this.journalRows(tx, countryId, personId, sql``, sql``)).map(toJournalEntry);
      return {
        columns: CSV_HEADERS[lang],
        rows: rows.map((r) => [
          r.createdAt, CSV_KIND[lang][r.kind], CSV_ACCOUNT[lang][r.account], r.currency, r.amount, r.heldBalance, r.payoutDueBalance,
          r.donorRef ?? '', r.sourceRef ?? '', r.memo?.note ?? r.memo?.reason ?? '',
        ]),
      };
    });
  }

  /** Every entry of journal(), as CSV text: UTF-8 with a BOM (Excel opens Arabic correctly), CRLF lines, en or ar headers. Audited. */
  async statementCsv(ctx: RequestCtx, countryId: string, personId: string, lang: StatementLang): Promise<string> {
    const { columns, rows } = await this.statementRows(ctx, countryId, personId, lang, true);
    const lines = [columns.map((x) => csvCell(x)).join(',')];
    // the last three columns are free text: csvCell neutralises a leading = + - @
    for (const r of rows) lines.push(r.map((x, i) => csvCell(x, i >= 7)).join(','));
    return csvDocument(lines);
  }

  // ----------------------------------------------------------------------------------------------- GET /ledger/counters

  /** Plan call 14: app.ledger_counters, cached per country for 5 minutes. */
  async counters(ctx: RequestCtx, countryId: string): Promise<LedgerCountersView> {
    const hit = this.countersCache.get(countryId);
    if (hit && this.now() - hit.at < COUNTERS_TTL_MS) return hit.value;
    const value = await this.loadCounters(ctx, countryId);
    this.countersCache.set(countryId, { at: this.now(), value });
    return value;
  }

  private async loadCounters(ctx: RequestCtx, countryId: string): Promise<LedgerCountersView> {
    return withTx(ctx, async (tx) => {
      const r = await sql<{ active_wakalahs: number; expiring_30_days: number; missing_needed: number; held: Array<{ currency: CurrencyCode; minor: string }> }>`
        select * from app.ledger_counters(${countryId}::uuid)`.execute(tx);
      const row = r.rows[0]!;
      const held = row.held.map((x) => Money.fromMinor(BigInt(x.minor), x.currency));
      return {
        activeWakalahs: row.active_wakalahs,
        expiringIn30Days: row.expiring_30_days,
        missingNeeded: row.missing_needed,
        held: held.map((m) => ({ currency: m.currency, amount: m.toString() })),
        heldUsdApprox: await this.usdApprox(tx, countryId, held),
        computedAt: new Date(this.now()).toISOString(),
      };
    });
  }

  // ------------------------------------------------------------------------------------------------------- internals

  private async requirePerson(tx: Kysely<DB>, countryId: string, personId: string): Promise<void> {
    const r = await sql`select 1 from persons where id = ${personId}::uuid and country_id = ${countryId}::uuid`.execute(tx);
    if (!r.rows[0]) throw personNotFound(personId);
  }

  /** The held and payout_due balances of several persons in one query. */
  private async balancesOf(tx: Kysely<DB>, personIds: string[]): Promise<Map<string, BalanceView[]>> {
    const out = new Map<string, BalanceView[]>();
    if (!personIds.length) return out;
    const r = await sql<AccountBalanceRow>`
      select person_id, trim(currency) as currency, kind, balance_minor::text as balance, closed_at is not null as closed
      from ledger_accounts where person_id = any (${personIds}::uuid[]) and kind in ('held', 'payout_due') order by person_id, currency, kind`.execute(tx);
    for (const id of personIds) {
      const mine = r.rows.filter((a) => a.person_id === id);
      if (mine.length) out.set(id, toBalances(mine));
    }
    return out;
  }

  /** Sum in USD at the latest confirmed rate on or before today (the country's date); USD counts 1:1. Null if a rate is missing. */
  private async usdApprox(tx: Kysely<DB>, countryId: string, amounts: Money[]): Promise<string | null> {
    let total = 0n;
    let today: string | null = null;
    for (const m of amounts) {
      if (m.currency === 'USD') {
        total += m.minor;
        continue;
      }
      today ??= (await sql<{ d: string }>`select to_char((now() at time zone time_zone)::date, 'YYYY-MM-DD') as d from countries where id = ${countryId}::uuid`.execute(tx)).rows[0]!.d;
      const rate = await this.rates.rateOn(tx, m.currency, today, countryId);
      if (!rate) return null;
      total += toUsdMinor(m, rate.usdPerUnit);
    }
    return Money.fromMinor(total, 'USD').toString();
  }

  /**
   * Entries on the person's held and payout_due accounts with both running balances of their currency, ordered by the
   * journal's created_at then the entry id. The window runs over all the person's entries before `keyset` filters, so a
   * later page still carries the true running balance.
   */
  private async journalRows(tx: Kysely<DB>, countryId: string, personId: string, keyset: RawBuilder<unknown>, limit: RawBuilder<unknown>): Promise<JournalRow[]> {
    const r = await sql<JournalRow>`
      select * from (
        select e.id as entry_id, j.id as journal_id, j.kind, j.created_at, ${STAMP(sql.raw('j.created_at'))} as stamp, j.created_by,
               a.kind as account, trim(e.currency) as currency, e.amount_minor::text as amount_minor,
               sum(case when a.kind = 'held' then e.amount_minor else 0 end)
                 over (partition by e.currency order by j.created_at, e.id rows unbounded preceding)::text as held_minor,
               sum(case when a.kind = 'payout_due' then e.amount_minor else 0 end)
                 over (partition by e.currency order by j.created_at, e.id rows unbounded preceding)::text as due_minor,
               j.event_id, j.reverses_journal_id, j.donor_ref, j.source_ref, j.scope, j.memo
        from ledger_accounts a
        join ledger_entries e on e.account_id = a.id
        join ledger_journals j on j.id = e.journal_id
        where a.country_id = ${countryId}::uuid and a.person_id = ${personId}::uuid and a.kind in ('held', 'payout_due')
      ) x
      ${keyset}
      order by x.created_at, x.entry_id
      ${limit}`.execute(tx);
    return r.rows;
  }
}

function toJournalEntry(x: JournalRow): JournalEntryView {
  const m = (minor: string) => Money.fromMinor(BigInt(minor), x.currency).toString();
  return {
    entryId: x.entry_id, journalId: x.journal_id, kind: x.kind, createdAt: x.created_at.toISOString(), createdBy: x.created_by,
    account: x.account, currency: x.currency, amount: m(x.amount_minor), heldBalance: m(x.held_minor), payoutDueBalance: m(x.due_minor),
    eventId: x.event_id, reversesJournalId: x.reverses_journal_id, donorRef: x.donor_ref, sourceRef: x.source_ref, scope: x.scope,
    memo: parseMemo(x.memo),
  };
}
