import { Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import {
  Money, type CreateDistributionInput, type FundingInput, type Page, type PageQuery, type EmergencyEditInput, type UpdateDistributionInput,
} from '@bms/shared';
import type { DB } from '../../platform/db';
import { decodeKeyCursor, toKeyPage } from '../../platform/pagination';
import { withTx, type RequestCtx } from '../../platform/tx';
import { FILE_STORE, type FileStore } from '../families/file-store';
import { collectionFileLinks, type AttachmentKind, type CollectionFileLinks } from './collection-files';
import { staffWith } from '../identity/staff-with';
import { OutboxService } from '../messaging/outbox.service';
import { DistributionError } from './distributions.errors';
import { itemsFor } from './recipient-amount';
import { queueReminders, rescheduleReminders } from './reminders';
import { assertUsdAllowed } from '../reference/usd-allowed';

type CurrencyCode = CreateDistributionInput['currency'];
type MoneyView = { amount: string; currency: CurrencyCode };

export interface ItemView { id: string; kind: string; money: MoneyView; item: string | null; quantity: number | null }
/** One distribution a household is a recipient of (GET /api/households/:id/distributions). */
export interface HouseholdDistributionView {
  id: string;
  refCode: string;
  title: string;
  status: string;
  date: string;
  lateUntil: string | null;
  programId: string;
  programNameAr: string;
  programNameEn: string;
  currency: CurrencyCode;
  unit: string;
  fundRule: string;
  recipient: { id: string; personId: string | null; status: string };
  items: ItemView[];
  /** The handover that stands for this recipient, for a viewer who holds `records` (null otherwise, and before the handover): what its photos and documents are opened by. */
  collectionId: string | null;
  /** Five-minute links to that handover's signature and thumbprint photo, and the photos and documents added to it, for a viewer who holds `records` (empty otherwise, and until uploaded). */
  files: CollectionFileLinks;
}
export interface StaffView { id: string; name: string }
export interface StationView { id: string; name: string; position: number }
export interface FundingView {
  id: string;
  /** null is Third Pillar, the implicit last funder that covers the rest. */
  partnerId: string | null;
  partnerName: string | null;
  budget: MoneyView | null;
  /** The partner pays for up to this many families instead of up to an amount. */
  familiesLimit: number | null;
  fund: 'zakat' | 'sadaqah' | null;
  position: number;
}
export interface DistributionRow {
  id: string;
  refCode: string;
  title: string;
  status: string;
  /** Scheduled, and today (country time zone) is between the date and the late-collection date. */
  live: boolean;
  date: string;
  lateUntil: string | null;
  programId: string;
  programNameAr: string;
  programNameEn: string;
  locationId: string;
  locationName: string;
  unit: string;
  fundRule: string;
  fundingSource: string;
  currency: CurrencyCode;
  recipientsTotal: number;
  recipientsCollected: number;
  closedWithoutSheet: boolean;
}
export interface DistributionView extends DistributionRow {
  startTime: string | null;
  endTime: string | null;
  location: { id: string; name: string; address: string; directions: string | null; mapUrl: string };
  disclaimerEn: string | null;
  disclaimerAr: string | null;
  items: ItemView[];
  stations: StationView[];
  staff: { userId: string; nameEn: string; nameAr: string | null }[];
  funding: FundingView[];
  closedAt: string | null;
  /** Second collections waiting in Needs review (the Exceptions tile's "duplicate"). */
  duplicateCount: number;
  /** Collections waiting for an exchange rate: while this is above 0 the distribution cannot close. */
  pendingRateCount: number;
  allocationRun: number;
  createdAt: string;
  /** Files (signature, thumbprint, family photo, document) declared by a collection that have not reached the server (reversed collections left out). */
  filesPendingCount: number;
  /** What everyone on the list gets, and what was given so far, with the cash amounts single recipients have of their own (`ownAmounts`: someone has one). */
  listedValue: MoneyView;
  givenValue: MoneyView;
  ownAmounts: boolean;
  /** The files still missing when a Country Manager closed the distribution anyway; empty otherwise. */
  filesMissing: { collectionId: string; kind: 'signature' | 'signature_strokes' | 'thumbprint' | 'family_photo' | 'document' }[];
}

interface Raw {
  id: string; ref_code: string; title: string; status: string; live: boolean; date: string; late_until: string | null; program_id: string;
  program_name_ar: string; program_name_en: string; location_id: string; location_name: string; unit: string; fund_rule: string; funding_source: string;
  currency: CurrencyCode; recipients_total: number; recipients_collected: number; closed_without_sheet: boolean;
}
const toRow = (r: Raw): DistributionRow => ({
  id: r.id, refCode: r.ref_code, title: r.title, status: r.status, live: r.live, date: r.date, lateUntil: r.late_until, programId: r.program_id,
  programNameAr: r.program_name_ar, programNameEn: r.program_name_en, locationId: r.location_id, locationName: r.location_name, unit: r.unit,
  fundRule: r.fund_rule, fundingSource: r.funding_source, currency: r.currency, recipientsTotal: r.recipients_total,
  recipientsCollected: r.recipients_collected, closedWithoutSheet: r.closed_without_sheet,
});

/** The list columns; `live` is derived from the country's time zone (call 5), never stored. */
const SELECT = sql`select d.id, d.ref_code, d.title, d.status,
    (d.status = 'scheduled' and (now() at time zone c.time_zone)::date between d.date and coalesce(d.late_until, d.date)) as live,
    to_char(d.date, 'YYYY-MM-DD') as date, to_char(d.late_until, 'YYYY-MM-DD') as late_until, d.program_id,
    p.name_ar as program_name_ar, p.name_en as program_name_en, d.location_id, l.name as location_name, d.unit, d.fund_rule, d.funding_source,
    trim(d.currency) as currency, d.recipients_total, d.recipients_collected, d.closed_without_sheet
  from distributions d
  join countries c on c.id = d.country_id
  join programs p on p.id = d.program_id
  join locations l on l.id = d.location_id`;

const notFound = () => new NotFoundException({ error: 'distribution_not_found', message: 'This distribution does not exist in this country. Reload the list; it may belong to another country.' });
const invalid = (message: string, path: string[]) =>
  new UnprocessableEntityException({ error: 'validation_failed', message, issues: [{ code: 'custom', path, message }] });

export const CLOSED_MESSAGE = 'This distribution is closed, so it cannot be changed. Ask a Country Manager to reopen it.';
const closedError = () => new DistributionError('distribution_closed', CLOSED_MESSAGE, { needsPermission: 'approve_overrides' });

/** The distribution as the write paths need it: locked, in the caller's country, refused when closed or cancelled. */
export async function lockOpenDistribution(tx: Kysely<DB>, countryId: string, id: string) {
  const d = (await sql<{ id: string; status: string; currency: CurrencyCode; unit: string; fund_rule: string; funding_source: string; program_id: string; date: string; country_id: string }>`
    select id, status, trim(currency) as currency, unit, fund_rule, funding_source, program_id, to_char(date, 'YYYY-MM-DD') as date, country_id
    from distributions where id = ${id}::uuid and country_id = ${countryId}::uuid for update`.execute(tx)).rows[0];
  if (!d) throw notFound();
  if (d.status === 'cancelled') throw new DistributionError('distribution_cancelled', 'This distribution was cancelled, so it cannot be changed. Create a new distribution instead.');
  if (d.status === 'closed') throw closedError();
  return d;
}

interface Schedule {
  title: string; date: string; late_until: string | null; start_time: string | null; end_time: string | null; location_id: string; location_name: string;
  recipients: string; collected: boolean; today: string; live: boolean;
}
/** What an edit compares with, read after lockOpenDistribution. `collected`: a handover stands. `today` and `live` are the country's (call 5). */
async function scheduleOf(tx: Kysely<DB>, id: string): Promise<Schedule> {
  return (await sql<Schedule>`
    select d.title, to_char(d.date, 'YYYY-MM-DD') as date, to_char(d.late_until, 'YYYY-MM-DD') as late_until,
           to_char(d.start_time, 'HH24:MI') as start_time, to_char(d.end_time, 'HH24:MI') as end_time, d.location_id, l.name as location_name,
           (select count(*) from distribution_recipients r where r.distribution_id = d.id)::text as recipients,
           exists (select 1 from collection_events ce where ce.distribution_id = d.id and not ce.reversed) as collected,
           to_char(t.today, 'YYYY-MM-DD') as today,
           (d.status = 'scheduled' and t.today between d.date and coalesce(d.late_until, d.date)) as live
      from distributions d join countries c on c.id = d.country_id join locations l on l.id = d.location_id
      cross join lateral (select (now() at time zone c.time_zone)::date as today) t
     where d.id = ${id}::uuid`.execute(tx)).rows[0]!;
}

/** Zakat is decided by the main date, so it stays once somebody has collected. */
const dateFixed = (date: string) => new DistributionError('date_fixed_collected',
  `Aid was already handed over in this distribution, so its date stays ${date}. To give families more time, set a later last collection date instead.`, { date });
const cancelCollected = () => new DistributionError('cancel_collected',
  'Aid was already handed over in this distribution, so it cannot be cancelled or set back to pending. Close it instead; families who have not collected can be added to a new distribution.');

function minorOf(m: MoneyView, currency: CurrencyCode, path: string[]): bigint {
  if (m.currency !== currency) throw invalid('Every amount uses the distribution currency.', path);
  const minor = Money.parse(m.amount, m.currency).minor;
  if (minor <= 0n) throw invalid('An amount must be greater than zero.', path);
  return minor;
}

/** The create-time item rules, for PATCH: each aid kind once, and other aid needs a description. */
function assertItems(items: { kind: string; item?: string }[]): void {
  const seen = new Set<string>();
  items.forEach((it, i) => {
    if (seen.has(it.kind)) throw invalid('Each aid kind can appear once.', ['items', String(i), 'kind']);
    seen.add(it.kind);
    if (it.kind === 'other_aid' && it.item === undefined) throw invalid('Other aid needs a description.', ['items', String(i), 'item']);
  });
}

@Injectable()
export class DistributionsService {
  constructor(
    @Inject(FILE_STORE) private readonly fileStore: FileStore,
    @Inject(OutboxService) readonly outbox: OutboxService,
  ) {}

  /** A change that makes queued reminders wrong: new version, unsent ones cancelled, a new set while still scheduled. */
  rescheduleReminders(tx: Kysely<DB>, id: string): Promise<void> {
    return rescheduleReminders(tx, this.outbox, id);
  }

  async create(ctx: RequestCtx, countryId: string, input: CreateDistributionInput): Promise<DistributionView> {
    return withTx(ctx, async (tx) => {
      const program = (await sql<{ name_en: string; in_country: boolean; country_name: string }>`
        select p.name_en, exists (select 1 from program_countries pc where pc.program_id = p.id and pc.country_id = ${countryId}::uuid) as in_country,
               (select name_en from countries where id = ${countryId}::uuid) as country_name
        from programs p where p.id = ${input.programId}::uuid`.execute(tx)).rows[0];
      if (!program) throw new NotFoundException({ error: 'program_not_found', message: 'This program does not exist. Reload the program list; it may have been removed.' });
      if (!program.in_country) {
        throw new DistributionError('program_country', `The program ${program.name_en} does not run in ${program.country_name}. Pick a program of this country, or ask a System Admin to add the country to the program.`, {
          programName: program.name_en, countryName: program.country_name,
        });
      }
      await assertUsdAllowed(tx, countryId, input.currency);
      await this.assertLocation(tx, countryId, input.locationId);
      const items = input.items.map((it, i) => ({ it, minor: minorOf(it.money, input.currency, ['items', String(i), 'money']) }));
      const ref = (await sql<{ r: string }>`select app.next_distribution_ref(${countryId}::uuid) as r`.execute(tx)).rows[0]!.r;
      const id = (await sql<{ id: string }>`insert into distributions
          (country_id, ref_code, program_id, title, status, date, start_time, end_time, late_until, location_id, fund_rule, funding_source, unit, currency, disclaimer_en, disclaimer_ar, created_by)
        values (${countryId}::uuid, ${ref}, ${input.programId}::uuid, ${input.title}, 'pending', ${input.date}::date, ${input.startTime ?? null}::time, ${input.endTime ?? null}::time,
          ${input.lateUntil ?? null}::date, ${input.locationId}::uuid, ${input.fundRule}, ${input.fundingSource}, ${input.unit}, ${input.currency}, ${input.disclaimerEn}, ${input.disclaimerAr}, ${ctx.userId}::uuid)
        returning id`.execute(tx)).rows[0]!.id;
      for (const { it, minor } of items) {
        await sql`insert into distribution_items (distribution_id, kind, amount_minor, item, quantity)
          values (${id}::uuid, ${it.kind}, ${minor.toString()}::bigint, ${it.item ?? null}, ${it.quantity ?? null})`.execute(tx);
      }
      await this.saveStaff(tx, countryId, id, input.fundingSource, input.staffIds ?? []);
      // items are only writable while pending (0037 guard), so the requested status is applied last
      if (input.status !== 'pending') await sql`update distributions set status = ${input.status} where id = ${id}::uuid`.execute(tx);
      await queueReminders(tx, this.outbox, id);
      return this.load(tx, countryId, id);
    });
  }

  async update(ctx: RequestCtx, countryId: string, id: string, input: UpdateDistributionInput): Promise<DistributionView> {
    return withTx(ctx, async (tx) => {
      const d = await lockOpenDistribution(tx, countryId, id);
      const cur = await scheduleOf(tx, id);
      if (cur.live && Object.entries(input).some(([k, v]) => k !== 'staffIds' && v !== undefined)) {
        throw new DistributionError('distribution_live',
          'This distribution is running, so only its staff can be changed. If something urgent happened, ask a Country Manager or a System Admin to make an emergency edit.', { needsPermission: 'approve_overrides' });
      }
      const date = input.date ?? cur.date;
      if (cur.collected && date !== cur.date) throw dateFixed(cur.date);
      // pending -> scheduled stays open: a phone may have handed over while it was still pending, and scheduling is how that is put right
      if (cur.collected && input.status !== undefined && input.status !== 'scheduled' && input.status !== d.status) throw cancelCollected();
      const late = input.lateUntil ?? cur.late_until;
      if (late !== null && late < date) throw invalid('The late-collection date cannot be before the distribution date.', ['lateUntil']);
      if (input.locationId !== undefined) await this.assertLocation(tx, countryId, input.locationId);
      if (input.items !== undefined) {
        assertItems(input.items);
        if (d.status !== 'pending' || Number(cur.recipients) > 0) {
          throw invalid('The aid items are fixed once the distribution is scheduled or has recipients. Create a new distribution for different aid.', ['items']);
        }
        const items = input.items.map((it, i) => ({ it, minor: minorOf(it.money, d.currency, ['items', String(i), 'money']) }));
        await sql`delete from distribution_items where distribution_id = ${id}::uuid`.execute(tx);
        for (const { it, minor } of items) {
          await sql`insert into distribution_items (distribution_id, kind, amount_minor, item, quantity)
            values (${id}::uuid, ${it.kind}, ${minor.toString()}::bigint, ${it.item ?? null}, ${it.quantity ?? null})`.execute(tx);
        }
      }
      if (input.staffIds !== undefined) await this.saveStaff(tx, countryId, id, d.funding_source, input.staffIds);
      await sql`update distributions set
          title = coalesce(${input.title ?? null}, title),
          status = coalesce(${input.status ?? null}, status),
          date = coalesce(${input.date ?? null}::date, date),
          start_time = coalesce(${input.startTime ?? null}::time, start_time),
          end_time = coalesce(${input.endTime ?? null}::time, end_time),
          late_until = coalesce(${input.lateUntil ?? null}::date, late_until),
          location_id = coalesce(${input.locationId ?? null}::uuid, location_id),
          disclaimer_en = coalesce(${input.disclaimerEn ?? null}, disclaimer_en),
          disclaimer_ar = coalesce(${input.disclaimerAr ?? null}, disclaimer_ar)
        where id = ${id}::uuid`.execute(tx);
      // what a reminder says or whether it is due changed: the reminders follow (call 2)
      const moved = (input.status !== undefined && input.status !== d.status) || date !== cur.date || late !== cur.late_until
        || (input.locationId !== undefined && input.locationId !== cur.location_id);
      if (moved) await this.rescheduleReminders(tx, id);
      return this.load(tx, countryId, id);
    });
  }

  /**
   * The way round `distribution_live` when something urgent happens on the day: the place, the times, more collection days, or (while
   * nothing was handed over) another date or a cancellation. The caller holds approve_overrides; the reason and what changed are audited.
   */
  emergencyEdit(ctx: RequestCtx, countryId: string, id: string, input: EmergencyEditInput): Promise<DistributionView> {
    return withTx(ctx, async (tx) => {
      await lockOpenDistribution(tx, countryId, id);
      const cur = await scheduleOf(tx, id);
      if (!cur.live) throw new DistributionError('emergency_not_live', 'This distribution is not running today, so an emergency edit is not needed. Use Edit instead, or ask a Country Manager to change it.');
      const status = input.cancel ? 'cancelled' : 'scheduled';
      if (input.cancel && cur.collected) throw cancelCollected();
      const date = input.date ?? cur.date;
      if (date !== cur.date && cur.collected) throw dateFixed(cur.date);
      const late = input.lateUntil === undefined ? cur.late_until : input.lateUntil;
      if (late !== null && late < date) throw invalid('The late-collection date cannot be before the distribution date.', ['lateUntil']);
      if ((late ?? date) < cur.today) {
        throw new DistributionError('emergency_date_past', `The last collection date cannot be before today (${cur.today}). Choose ${cur.today} or later.`, { minDate: cur.today });
      }
      if (input.locationId !== undefined) await this.assertLocation(tx, countryId, input.locationId);
      await sql`update distributions set status = ${status}, title = ${input.title ?? cur.title}, date = ${date}::date, late_until = ${late}::date,
          start_time = ${input.startTime === undefined ? cur.start_time : input.startTime}::time, end_time = ${input.endTime === undefined ? cur.end_time : input.endTime}::time,
          location_id = ${input.locationId ?? cur.location_id}::uuid
        where id = ${id}::uuid`.execute(tx);
      const now = await scheduleOf(tx, id);
      const said = (x: Schedule, s: string) => ({
        status: s, title: x.title, date: x.date, lateUntil: x.late_until, startTime: x.start_time, endTime: x.end_time, locationId: x.location_id, locationName: x.location_name,
      });
      await sql`select app.audit_business('distribution_emergency_edit', ${input.reason}, ${JSON.stringify({
        distributionId: id, countryId, before: said(cur, 'scheduled'), after: said(now, status),
      })}::jsonb)`.execute(tx);
      if (input.cancel || date !== cur.date || late !== cur.late_until || now.location_id !== cur.location_id) await this.rescheduleReminders(tx, id);
      return this.load(tx, countryId, id);
    });
  }

  list(ctx: RequestCtx, countryId: string, q: PageQuery & { status?: string; q?: string }): Promise<Page<DistributionRow>> {
    const after = decodeKeyCursor(q.cursor, 1);
    const term = q.q?.toLowerCase() ?? null;
    return withTx(ctx, async (tx) => {
      // (date desc, id): a row is after the cursor when its date is earlier, or the same date and a larger id. No COUNT(*).
      const rows = (await sql<Raw>`${SELECT}
        where d.country_id = ${countryId}::uuid
          and (${after === null}::boolean or d.date < ${after?.values[0] ?? null}::date
               or (d.date = ${after?.values[0] ?? null}::date and d.id > ${after?.id ?? null}::uuid))
          and (${q.status ?? null}::text is null or d.status = ${q.status ?? null}::text)
          and (${term}::text is null or strpos(lower(d.title || ' ' || d.ref_code), ${term}::text) > 0)
        order by d.date desc, d.id limit ${q.limit + 1}`.execute(tx)).rows;
      const page = toKeyPage(rows, q, (r) => [r.date]);
      return { items: page.items.map(toRow), nextCursor: page.nextCursor };
    });
  }

  /**
   * The distributions a household is on, for Log assistance's "From a distribution": the newest 50 that are pending, scheduled or
   * closed (a cancelled one takes no collection), each with the household's recipient row (its status, and the person for a
   * person-unit distribution), the aid items and the dates. Which of them can take a collection today is decided by the web
   * (distributionChoices) and, finally, by POST /distributions/:id/collections.
   */
  forHousehold(ctx: RequestCtx, countryId: string, householdId: string, withFiles = false): Promise<HouseholdDistributionView[]> {
    return withTx(ctx, async (tx) => {
      const rows = (await sql<{
        id: string; ref_code: string; title: string; status: string; date: string; late_until: string | null; program_id: string; program_ar: string; program_en: string;
        currency: CurrencyCode; unit: string; fund_rule: string; recipient_id: string; person_id: string | null; recipient_status: string; own_cash: string | null;
        items: { id: string; kind: string; amount_minor: string; item: string | null; quantity: number | null }[];
      }>`select d.id, d.ref_code, d.title, d.status, to_char(d.date, 'YYYY-MM-DD') as date, to_char(d.late_until, 'YYYY-MM-DD') as late_until, d.program_id,
          p.name_ar as program_ar, p.name_en as program_en, trim(d.currency) as currency, d.unit, d.fund_rule, r.id as recipient_id, r.person_id, r.status as recipient_status, r.amount_minor::text as own_cash,
          (select coalesce(json_agg(json_build_object('id', i.id, 'kind', i.kind, 'amount_minor', i.amount_minor::text, 'item', i.item, 'quantity', i.quantity)
             order by array_position(array['cash', 'food_parcel', 'clothing_voucher', 'hygiene_kit', 'blankets', 'other_aid'], i.kind)), '[]'::json)
            from distribution_items i where i.distribution_id = d.id) as items
        from distribution_recipients r join distributions d on d.id = r.distribution_id join programs p on p.id = d.program_id
        where r.country_id = ${countryId}::uuid and r.household_id = ${householdId}::uuid and r.status <> 'removed' and d.status in ('pending', 'scheduled', 'closed')
        order by d.date desc, d.id limit 50`.execute(tx)).rows;
      // the handover that stands for each recipient: the accepted one, or a second one when that was reversed
      const byRecipient = new Map<string, string>();
      if (withFiles && rows.length > 0) {
        const cs = (await sql<{ id: string; recipient_id: string }>`select distinct on (recipient_id) id, recipient_id from collection_events
          where recipient_id = any (${rows.map((r) => r.recipient_id)}::uuid[]) and not reversed order by recipient_id, duplicate, received_at`.execute(tx)).rows;
        for (const c of cs) byRecipient.set(c.recipient_id, c.id);
      }
      const links = await collectionFileLinks(tx, this.fileStore, [...byRecipient.values()]);
      return rows.map((r) => ({
        id: r.id, refCode: r.ref_code, title: r.title, status: r.status, date: r.date, lateUntil: r.late_until, programId: r.program_id,
        programNameAr: r.program_ar, programNameEn: r.program_en, currency: r.currency, unit: r.unit, fundRule: r.fund_rule,
        recipient: { id: r.recipient_id, personId: r.person_id, status: r.recipient_status },
        collectionId: byRecipient.get(r.recipient_id) ?? null,
        files: links.get(byRecipient.get(r.recipient_id) ?? '') ?? {},
        items: itemsFor(r.items, r.own_cash).map((i) => ({
          id: i.id, kind: i.kind, money: { amount: Money.fromMinor(BigInt(i.amount_minor), r.currency).toString(), currency: r.currency }, item: i.item, quantity: i.quantity,
        })),
      }));
    });
  }

  /** Active users who hold `distributions` in the country: by their role, with the changes made for them alone. */
  staff(ctx: RequestCtx, countryId: string): Promise<StaffView[]> {
    return withTx(ctx, (tx) => this.eligibleStaff(tx, countryId));
  }

  /** The link behind one photo or document of a handover. Like a family document, every opening writes a `document_view` audit row. */
  collectionFileUrl(ctx: RequestCtx, countryId: string, distributionId: string, collectionId: string, kind: AttachmentKind): Promise<{ url: string }> {
    return withTx(ctx, async (tx) => {
      const f = (await sql<{ s3_key: string; household_id: string }>`select f.s3_key, c.household_id
        from collection_files f join collection_events c on c.id = f.collection_id
        where f.country_id = ${countryId}::uuid and f.distribution_id = ${distributionId}::uuid and f.collection_id = ${collectionId}::uuid
          and f.kind = ${kind} and f.uploaded_at is not null`.execute(tx)).rows[0];
      if (!f) {
        throw new DistributionError('collection_file_not_found', 'There is no such photo or document for this handover yet. If one was taken, it is still on the phone that recorded the handover: ask the staff member who recorded it to connect that phone to the internet, then try again.');
      }
      await sql`select app.audit_business('document_view', null, ${JSON.stringify({ collectionId, distributionId, householdId: f.household_id, countryId, kind, area: 'distribution' })}::jsonb)`.execute(tx);
      return { url: await this.fileStore.presignGet(f.s3_key, `${kind}.jpg`) };
    });
  }

  private async eligibleStaff(tx: Kysely<DB>, countryId: string): Promise<StaffView[]> {
    return (await staffWith(tx, countryId, 'distributions')).map((u) => ({ id: u.id, name: u.nameEn }));
  }

  get(ctx: RequestCtx, countryId: string, id: string): Promise<DistributionView> {
    return withTx(ctx, (tx) => this.load(tx, countryId, id));
  }

  async setFunding(ctx: RequestCtx, countryId: string, id: string, input: FundingInput): Promise<FundingView[]> {
    return withTx(ctx, async (tx) => {
      const d = await lockOpenDistribution(tx, countryId, id);
      const programName = (await sql<{ name_en: string }>`select name_en from programs where id = ${d.program_id}::uuid`.execute(tx)).rows[0]!.name_en;
      const rows: { partnerId: string; minor: bigint | null; families: number | null; fund: string }[] = [];
      for (const [i, r] of input.rows.entries()) {
        const p = (await sql<{ name: string; linked: boolean }>`select name,
            exists (select 1 from program_partners pp where pp.partner_id = p.id and pp.program_id = ${d.program_id}::uuid) as linked
          from partners p where id = ${r.partnerId}::uuid`.execute(tx)).rows[0];
        if (!p) throw new NotFoundException({ error: 'partner_not_found', message: 'This partner does not exist. Reload the partner list; it may have been removed.' });
        if (!p.linked) {
          throw new DistributionError('partner_not_linked', `${p.name} is not a funder of ${programName}. Link the partner to the program first (a user who holds the Partners permission can do this), or pick another partner.`, {
            partnerName: p.name, programName,
          });
        }
        rows.push({ partnerId: r.partnerId, minor: r.budget ? minorOf(r.budget, d.currency, ['rows', String(i), 'budget']) : null, families: r.families ?? null, fund: r.fund });
      }
      // The partner rows are replaced as a set; the Third Pillar row (position 1000) stays.
      await sql`delete from distribution_funding where distribution_id = ${id}::uuid and partner_id is not null`.execute(tx);
      for (const [i, r] of rows.entries()) {
        await sql`insert into distribution_funding (distribution_id, partner_id, budget_minor, families_limit, fund, position)
          values (${id}::uuid, ${r.partnerId}::uuid, ${r.minor?.toString() ?? null}::bigint, ${r.families}::int, ${r.fund}, ${i + 1})`.execute(tx);
      }
      return this.funding(tx, id, d.currency);
    });
  }

  async addStation(ctx: RequestCtx, countryId: string, id: string, name: string): Promise<StationView> {
    return withTx(ctx, async (tx) => {
      await lockOpenDistribution(tx, countryId, id);
      const r = (await sql<{ id: string; name: string; position: number }>`insert into distribution_stations (distribution_id, name, position)
        values (${id}::uuid, ${name}, (select coalesce(max(position), 0) + 1 from distribution_stations where distribution_id = ${id}::uuid))
        returning id, name, position`.execute(tx)).rows[0]!;
      return { id: r.id, name: r.name, position: r.position };
    });
  }

  private async assertLocation(tx: Kysely<DB>, countryId: string, locationId: string): Promise<void> {
    const l = (await sql<{ name: string; active: boolean }>`select name, active from locations where id = ${locationId}::uuid and country_id = ${countryId}::uuid`.execute(tx)).rows[0];
    if (!l) throw new NotFoundException({ error: 'location_not_found', message: 'This location does not exist in this country. Reload the list; it may belong to another country.' });
    if (!l.active) {
      throw new DistributionError('location_inactive', `The location ${l.name} is deactivated, so new distributions cannot use it. Pick an active location, or ask a Country Manager to reactivate it.`, { locationName: l.name });
    }
  }

  /**
   * Replaces the assigned staff. Only people being added are checked: someone assigned earlier who has since left the country or
   * lost the permission does not block another change, and can be taken off.
   */
  private async saveStaff(tx: Kysely<DB>, countryId: string, id: string, fundingSource: string, userIds: string[]): Promise<void> {
    if (fundingSource === 'held_trust' && userIds.length === 0) {
      throw new DistributionError('staff_required', 'A distribution paid from held zakat needs at least one assigned staff member, because only they and Country Managers can record its collections. Choose at least one person, then save again.');
    }
    const before = (await sql<{ user_id: string }>`select user_id from distribution_staff where distribution_id = ${id}::uuid`.execute(tx)).rows.map((r) => r.user_id);
    const added = [...new Set(userIds)].filter((u) => !before.includes(u));
    const removed = before.filter((u) => !userIds.includes(u));
    if (added.length === 0 && removed.length === 0) return;
    const eligible = new Set((await this.eligibleStaff(tx, countryId)).map((s) => s.id));
    const refused = added.filter((u) => !eligible.has(u));
    if (refused.length > 0) {
      const names = (await sql<{ name: string }>`select coalesce(name_en, email) as name from users where id = any (${refused}::uuid[]) order by 1`.execute(tx)).rows.map((r) => r.name).join(', ');
      throw new DistributionError('staff_without_permission', `These people cannot be assigned, because they do not have the Edit distributions permission in this country or their account is closed: ${names}. Choose other staff, or ask a System Admin to give them the permission.`, { names });
    }
    await sql`delete from distribution_staff where distribution_id = ${id}::uuid and user_id = any (${removed}::uuid[])`.execute(tx);
    for (const u of added) await sql`insert into distribution_staff (distribution_id, user_id) values (${id}::uuid, ${u}::uuid)`.execute(tx);
    await sql`select app.audit_business('distribution_staff_changed', null, ${JSON.stringify({ countryId, distributionId: id, added, removed })}::jsonb)`.execute(tx);
  }

  private async funding(tx: Kysely<DB>, id: string, currency: CurrencyCode): Promise<FundingView[]> {
    const rows = (await sql<{ id: string; partner_id: string | null; name: string | null; budget_minor: string | null; families_limit: number | null; fund: 'zakat' | 'sadaqah' | null; position: number }>`
      select f.id, f.partner_id, p.name, f.budget_minor::text, f.families_limit, f.fund, f.position from distribution_funding f
      left join partners p on p.id = f.partner_id where f.distribution_id = ${id}::uuid order by f.position`.execute(tx)).rows;
    return rows.map((f) => ({
      id: f.id, partnerId: f.partner_id, partnerName: f.name, fund: f.fund, position: f.position, familiesLimit: f.families_limit,
      budget: f.budget_minor === null ? null : { amount: Money.fromMinor(BigInt(f.budget_minor), currency).toString(), currency },
    }));
  }

  async load(tx: Kysely<DB>, countryId: string, id: string): Promise<DistributionView> {
    const r = (await sql<Raw & {
      start_time: string | null; end_time: string | null; disclaimer_en: string | null; disclaimer_ar: string | null; closed_at: Date | null;
      allocation_run: number; created_at: Date; files_missing: DistributionView['filesMissing'] | null; loc_address: string; loc_directions: string | null; loc_map_url: string;
    }>`select x.*, d.disclaimer_en, d.disclaimer_ar, to_char(d.start_time, 'HH24:MI') as start_time, to_char(d.end_time, 'HH24:MI') as end_time,
        d.closed_at, d.allocation_run, d.created_at, d.files_missing, l.address as loc_address, l.directions as loc_directions, l.map_url as loc_map_url
      from (${SELECT} where d.id = ${id}::uuid and d.country_id = ${countryId}::uuid) x
      join distributions d on d.id = x.id join locations l on l.id = d.location_id`.execute(tx)).rows[0];
    if (!r) throw notFound();
    const items = (await sql<{ id: string; kind: string; amount_minor: string; item: string | null; quantity: number | null }>`
      select id, kind, amount_minor::text, item, quantity from distribution_items where distribution_id = ${id}::uuid
      order by array_position(array['cash', 'food_parcel', 'clothing_voucher', 'hygiene_kit', 'blankets', 'other_aid'], kind)`.execute(tx)).rows;
    const stations = (await sql<StationView>`select id, name, position from distribution_stations where distribution_id = ${id}::uuid order by position`.execute(tx)).rows;
    const staff = (await sql<{ user_id: string; name_en: string; name_ar: string | null }>`
      select s.user_id, u.name_en, u.name_ar from distribution_staff s join users u on u.id = s.user_id
      where s.distribution_id = ${id}::uuid order by u.name_en, s.user_id`.execute(tx)).rows;
    const counts = (await sql<{ dup: string; rate: string; files: string }>`select
        (select count(*) from collection_files f join collection_events c on c.id = f.collection_id where f.distribution_id = ${id}::uuid and f.uploaded_at is null and not c.reversed)::text as files,
        (select count(*) from collection_events where distribution_id = ${id}::uuid and duplicate and not reversed)::text as dup,
        (select count(*) from assistance_events where distribution_id = ${id}::uuid and reverses_event_id is null and status = 'recorded' and flag_pending_rate)::text as rate`.execute(tx)).rows[0]!;
    const same = items.reduce((s, i) => s + BigInt(i.amount_minor), 0n);
    const cash = items.find((i) => i.kind === 'cash');
    // what a recipient's own cash adds to, or takes from, the amount everyone gets
    const own = (await sql<{ listed: string; given: string; n: string }>`select count(*)::text as n, coalesce(sum(amount_minor - ${cash?.amount_minor ?? '0'}::bigint), 0)::text as listed,
        coalesce(sum(amount_minor - ${cash?.amount_minor ?? '0'}::bigint) filter (where status = 'collected'), 0)::text as given
      from distribution_recipients where distribution_id = ${id}::uuid and status <> 'removed' and amount_minor is not null`.execute(tx)).rows[0]!;
    const value = (count: number, extra: string): MoneyView => ({ amount: Money.fromMinor(same * BigInt(count) + BigInt(extra), r.currency).toString(), currency: r.currency });
    return {
      ...toRow(r),
      listedValue: value(r.recipients_total, own.listed), givenValue: value(r.recipients_collected, own.given), ownAmounts: own.n !== '0',
      startTime: r.start_time, endTime: r.end_time,
      location: { id: r.location_id, name: r.location_name, address: r.loc_address, directions: r.loc_directions, mapUrl: r.loc_map_url },
      disclaimerEn: r.disclaimer_en, disclaimerAr: r.disclaimer_ar,
      items: items.map((i) => ({ id: i.id, kind: i.kind, money: { amount: Money.fromMinor(BigInt(i.amount_minor), r.currency).toString(), currency: r.currency }, item: i.item, quantity: i.quantity })),
      stations,
      staff: staff.map((s) => ({ userId: s.user_id, nameEn: s.name_en, nameAr: s.name_ar })),
      funding: await this.funding(tx, id, r.currency),
      closedAt: r.closed_at ? r.closed_at.toISOString() : null,
      duplicateCount: Number(counts.dup), pendingRateCount: Number(counts.rate),
      allocationRun: r.allocation_run, createdAt: r.created_at.toISOString(),
      filesPendingCount: Number(counts.files), filesMissing: r.files_missing ?? [],
    };
  }
}
