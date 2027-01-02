import { Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import { AID_KIND_MAP, Money, type AidKind, type CurrencyCode, type Page, type PageQuery } from '@bms/shared';
import type { DB } from '../../platform/db';
import { decodeCursor, toPage } from '../../platform/pagination';
import { withTx, type RequestCtx } from '../../platform/tx';
import { checkEvent } from '../money/assistance.checks';
import { waitingHandovers } from '../money/ledger.service';
import type { AttachmentKind } from './collection-files';
import { DistributionError, type DistributionErrorCode } from './distributions.errors';
import { OutboxService } from '../messaging/outbox.service';
import { lockOpenDistribution } from './distributions.service';
import { itemsFor, totalMinor } from './recipient-amount';
import { queueReminders } from './reminders';

export interface RecipientRow {
  id: string;
  householdId: string;
  householdRef: string | null;
  personId: string | null;
  /** The head of household, or the child on a `person` distribution. */
  name: string;
  /** People living in the household. */
  size: number;
  status: string;
  stationId: string;
  stationName: string;
  via: string;
  /** What the aid would be on the distribution date: null means not eligible under Zakat only. */
  fund: 'zakat' | 'sadaqah' | null;
  /** This recipient's own cash amount, in the distribution currency; null: the distribution's. */
  amount: string | null;
  /** Held-trust distributions only: the beneficiary's held zakat balance in the distribution currency. */
  heldBalance: string | null;
  /** The living adults of the household who may collect, the head of household first (the page's "Collected by"). */
  collectors: { id: string; name: string; role: string }[];
  /** The accepted collection: when it was received, whether after the main day, and who collected. Null while nobody has collected. The list also gives a `records` holder its id and the photos and documents that arrived with it. */
  collection: { receivedAt: string; late: boolean; collectedByName: string | null; eventIds: string[]; id?: string; attachments?: AttachmentKind[] } | null;
  /** Why a Denied recipient was denied (a code from DISTRIBUTION_DENY_REASONS). */
  deniedReason: string | null;
}
export interface Refusal { id: string; error: DistributionErrorCode; message: string; params: Record<string, unknown> }
export interface AddResult { added: number; refused: Refusal[] }

interface Beneficiary { deceased?: boolean; key: string; householdId: string; personId: string | null; checkPersonId: string | null; ref: string | null; status: string; name: string }

const ACTIVE_HOUSEHOLD = new Set(['active', 'active_imported']);
const recipientNotFound = () => new NotFoundException({ error: 'recipient_not_found', message: 'This recipient is not on this distribution. Reload the list; they may have been removed.' });

@Injectable()
export class RecipientsService {
  constructor(@Inject(OutboxService) private readonly outbox: OutboxService) {}

  async add(ctx: RequestCtx, countryId: string, distributionId: string, ids: string[], amounts: Record<string, string> = {}): Promise<AddResult> {
    return withTx(ctx, async (tx) => {
      const d = await lockOpenDistribution(tx, countryId, distributionId);
      const unique = [...new Set(ids)];
      const people = d.unit === 'person';
      const found = people ? await this.byPerson(tx, countryId, unique) : await this.byHousehold(tx, countryId, unique);
      if (found.length !== unique.length) {
        throw new NotFoundException({
          error: people ? 'person_not_found' : 'household_not_found',
          message: people
            ? 'A person in the request is not in this country. This distribution lists people (for example children), so send person ids.'
            : 'A household in the request is not in this country. This distribution lists households, so send household ids.',
        });
      }
      const existing = (await sql<{ key: string; ref: string | null }>`
        select ${people ? sql`r.person_id` : sql`r.household_id`}::text as key, h.ref_code as ref
        from distribution_recipients r join households h on h.id = r.household_id
        where r.distribution_id = ${distributionId}::uuid and r.status <> 'removed'
          and ${people ? sql`r.person_id` : sql`r.household_id`} = any (${unique}::uuid[])`.execute(tx)).rows;
      const listed = new Map(existing.map((x) => [x.key, x.ref ?? x.key]));
      const duplicate = (key: string): Omit<Refusal, 'id'> => {
        const ref = listed.get(key)!;
        return {
          error: 'household_in_distribution',
          message: `${people ? 'This person' : 'The household'} ${ref} is already on this distribution. Each one can be listed once; open the recipients list to find them.`,
          params: { householdRef: ref },
        };
      };
      // Only when every requested id is already listed is the whole request a 409; otherwise the rest are added.
      if (listed.size === unique.length) {
        const first = duplicate(unique[0]!);
        throw new DistributionError('household_in_distribution', first.message, first.params);
      }
      const items = (await sql<{ kind: AidKind; amount_minor: string }>`select kind, amount_minor::text from distribution_items where distribution_id = ${distributionId}::uuid`.execute(tx)).rows;
      const own = new Map(Object.entries(amounts).map(([id, a]) => [id, this.cashMinor(a, d.currency, items).toString()]));
      const refused: Refusal[] = [];
      const accepted: Beneficiary[] = [];
      for (const b of found) {
        if (listed.has(b.key)) {
          refused.push({ id: b.key, ...duplicate(b.key) });
          continue;
        }
        const mine = itemsFor(items, own.get(b.key));
        const why = await this.refusal(tx, countryId, d, b, mine, totalMinor(mine));
        if (why) refused.push({ id: b.key, ...why });
        else accepted.push(b);
      }
      const added: string[] = [];
      const revivedIds: string[] = [];
      for (const b of accepted) {
        const revived = (await sql<{ id: string }>`update distribution_recipients set status = 'waiting', denied_reason = null, via = 'listed', added_by = ${ctx.userId}::uuid, added_at = now(),
            amount_minor = ${own.get(b.key) ?? null}::bigint
          where distribution_id = ${distributionId}::uuid and household_id = ${b.householdId}::uuid and person_id is not distinct from ${b.personId}::uuid and status = 'removed' returning id`.execute(tx)).rows[0];
        if (!revived) {
          added.push((await sql<{ id: string }>`insert into distribution_recipients (country_id, distribution_id, household_id, person_id, station_id, via, added_by, amount_minor)
            values (${countryId}::uuid, ${distributionId}::uuid, ${b.householdId}::uuid, ${b.personId}::uuid, null, 'listed', ${ctx.userId}::uuid, ${own.get(b.key) ?? null}::bigint) returning id`.execute(tx)).rows[0]!.id);
        } else revivedIds.push(revived.id);
      }
      // Only these recipients: the others' reminders (and the version) are untouched. A returning one still has its own rows (removal keeps them).
      if (added.length + revivedIds.length > 0) await queueReminders(tx, this.outbox, distributionId, [...added, ...revivedIds]);
      if (accepted.length > 0) {
        await sql`update distributions set recipients_total = recipients_total + ${accepted.length} where id = ${distributionId}::uuid`.execute(tx);
      }
      return { added: accepted.length, refused };
    });
  }

  /**
   * Adds a family that was not on the list (a case worker's override at the table), in the caller's transaction. The same
   * checks as listing apply (fund eligibility, held-trust wakalah and balance). The row is `via = 'override'` with its
   * reason: that is the Needs review item for the Country Manager. Returns the recipient id.
   */
  async addOverride(
    tx: Kysely<DB>, ctx: RequestCtx, countryId: string, d: Awaited<ReturnType<typeof lockOpenDistribution>>,
    input: { householdId: string; personId?: string | undefined; reason: string; note?: string | undefined },
  ): Promise<string> {
    const people = d.unit === 'person';
    if (people && input.personId === undefined) {
      throw new UnprocessableEntityException({ error: 'validation_failed', issues: [{ code: 'custom', path: ['personId'], message: 'This distribution lists people, so say which person to add.' }] });
    }
    const key = people ? input.personId! : input.householdId;
    const found = people ? await this.byPerson(tx, countryId, [key]) : await this.byHousehold(tx, countryId, [key]);
    const b = found[0];
    if (!b || (people && b.householdId !== input.householdId)) {
      throw new NotFoundException({
        error: people ? 'person_not_found' : 'household_not_found',
        message: people
          ? 'That person is not in this household in this country. Pick the person from the household and try again.'
          : 'That household is not in this country. Search for the family again; it may belong to another country.',
      });
    }
    const listed = (await sql<{ status: string }>`select status from distribution_recipients
      where distribution_id = ${d.id}::uuid and household_id = ${b.householdId}::uuid and person_id is not distinct from ${b.personId}::uuid for update`.execute(tx)).rows[0];
    if (listed && listed.status !== 'removed') {
      throw new DistributionError('household_in_distribution', `${b.ref ?? b.name} is already on this distribution, so there is nothing to add. Open the recipients list to find them.`, { householdRef: b.ref ?? b.name });
    }
    const items = (await sql<{ kind: AidKind; amount_minor: string }>`select kind, amount_minor::text from distribution_items where distribution_id = ${d.id}::uuid`.execute(tx)).rows;
    const total = totalMinor(items);
    const why = await this.refusal(tx, countryId, d, b, items, total);
    if (why) throw new DistributionError(why.error, why.message, why.params);
    let id: string;
    if (listed) {
      id = (await sql<{ id: string }>`update distribution_recipients set status = 'waiting', denied_reason = null, via = 'override', amount_minor = null, override_reason = ${input.reason}, override_note = ${input.note ?? null},
        added_by = ${ctx.userId}::uuid, added_at = now()
        where distribution_id = ${d.id}::uuid and household_id = ${b.householdId}::uuid and person_id is not distinct from ${b.personId}::uuid returning id`.execute(tx)).rows[0]!.id;
    } else {
      id = (await sql<{ id: string }>`insert into distribution_recipients (country_id, distribution_id, household_id, person_id, station_id, via, override_reason, override_note, added_by)
        values (${countryId}::uuid, ${d.id}::uuid, ${b.householdId}::uuid, ${b.personId}::uuid, null, 'override', ${input.reason}, ${input.note ?? null}, ${ctx.userId}::uuid) returning id`.execute(tx)).rows[0]!.id;
    }
    await sql`update distributions set recipients_total = recipients_total + 1 where id = ${d.id}::uuid`.execute(tx);
    return id;
  }

  /** An amount typed for one recipient, in minor units. Only a distribution with cash has one. */
  private cashMinor(amount: string, currency: CurrencyCode, items: { kind: AidKind }[]): bigint {
    if (!items.some((i) => i.kind === 'cash')) {
      throw new DistributionError('amount_needs_cash', 'This distribution gives no cash, so a family cannot have an amount of its own. Leave the amount empty, or make a distribution with cash.');
    }
    let minor = 0n;
    try { minor = Money.parse(amount, currency).minor; } catch { /* refused below */ }
    if (minor <= 0n) {
      throw new UnprocessableEntityException({ error: 'validation_failed', message: 'Enter an amount greater than zero.', issues: [{ code: 'custom', path: ['amount'], message: 'Enter an amount greater than zero.' }] });
    }
    return minor;
  }

  /** The cash of one recipient (null: the distribution's own amount). Fixed once the distribution is scheduled or a phone holds the list. */
  async setAmount(ctx: RequestCtx, countryId: string, distributionId: string, recipientId: string, amount: string | null): Promise<RecipientRow> {
    return withTx(ctx, async (tx) => {
      const d = await lockOpenDistribution(tx, countryId, distributionId);
      const r = (await sql<{ status: string; household_id: string; person_id: string | null }>`select status, household_id, person_id from distribution_recipients
        where id = ${recipientId}::uuid and distribution_id = ${distributionId}::uuid and country_id = ${countryId}::uuid for update`.execute(tx)).rows[0];
      if (!r || r.status === 'removed') throw recipientNotFound();
      const onPhone = (await sql`select 1 from field_packages where distribution_id = ${distributionId}::uuid limit 1`.execute(tx)).rows.length > 0;
      if (d.status !== 'pending' || r.status !== 'waiting' || onPhone) {
        throw new DistributionError('amount_fixed', 'This amount can no longer change: the distribution is scheduled, or a phone has already downloaded its list. Take the family off the list, add it again with the right amount, then download the list again on the phones.');
      }
      const items = (await sql<{ kind: AidKind; amount_minor: string }>`select kind, amount_minor::text from distribution_items where distribution_id = ${distributionId}::uuid`.execute(tx)).rows;
      const minor = amount === null ? null : this.cashMinor(amount, d.currency, items).toString();
      if (d.funding_source === 'held_trust') {
        const b = (r.person_id ? await this.byPerson(tx, countryId, [r.person_id]) : await this.byHousehold(tx, countryId, [r.household_id]))[0]!;
        const mine = itemsFor(items, minor);
        const why = await this.refusal(tx, countryId, d, b, mine, totalMinor(mine));
        if (why) throw new DistributionError(why.error, why.message, why.params);
      }
      await sql`update distribution_recipients set amount_minor = ${minor}::bigint where id = ${recipientId}::uuid`.execute(tx);
      return (await this.rowById(tx, countryId, distributionId, recipientId))!;
    });
  }

  async remove(ctx: RequestCtx, countryId: string, distributionId: string, recipientId: string): Promise<void> {
    return withTx(ctx, async (tx) => {
      await lockOpenDistribution(tx, countryId, distributionId);
      const r = (await sql<{ status: string }>`select status from distribution_recipients
        where id = ${recipientId}::uuid and distribution_id = ${distributionId}::uuid and country_id = ${countryId}::uuid for update`.execute(tx)).rows[0];
      if (!r || r.status === 'removed') throw recipientNotFound();
      if (r.status !== 'waiting') {
        throw new DistributionError('recipient_not_waiting', `Only a recipient who is still waiting can be taken off the list; this one is ${r.status}. A collection that was recorded is corrected by a reversal request, not by removing the family.`, { status: r.status });
      }
      await sql`update distribution_recipients set status = 'removed' where id = ${recipientId}::uuid`.execute(tx);
      // Its reminders stay queued: the worker refuses them (reminder_not_needed) while it is off the list, and a re-add needs them back.
      await sql`update distributions set recipients_total = recipients_total - 1 where id = ${distributionId}::uuid`.execute(tx);
    });
  }

  list(ctx: RequestCtx, countryId: string, distributionId: string, q: PageQuery & { status?: string; stationId?: string; q?: string }, withFiles = false): Promise<Page<RecipientRow>> {
    return withTx(ctx, async (tx) => {
      const { rows } = await this.select(tx, countryId, distributionId, {
        after: decodeCursor(q.cursor) ?? null, status: q.status ?? null, stationId: q.stationId ?? null, term: q.q?.toLowerCase() ?? null, recipientId: null, limit: q.limit + 1, withFiles,
      });
      const page = toPage(rows, q);
      return { items: page.items, nextCursor: page.nextCursor };
    });
  }

  /** One recipient's row as the list shows it, whatever its status (null when it is not on this distribution). */
  async rowById(tx: Kysely<DB>, countryId: string, distributionId: string, recipientId: string): Promise<RecipientRow | null> {
    const { rows } = await this.select(tx, countryId, distributionId, { after: null, status: null, stationId: null, term: null, recipientId, limit: 1, withFiles: false });
    return rows[0] ?? null;
  }

  private async select(
    tx: Kysely<DB>, countryId: string, distributionId: string,
    f: { after: string | null; status: string | null; stationId: string | null; term: string | null; recipientId: string | null; limit: number; withFiles: boolean },
  ): Promise<{ rows: RecipientRow[] }> {
    const { after, term } = f;
    {
      const dist = (await sql<{ currency: CurrencyCode }>`select trim(currency) as currency from distributions where id = ${distributionId}::uuid and country_id = ${countryId}::uuid`.execute(tx)).rows[0];
      if (!dist) throw new NotFoundException({ error: 'distribution_not_found', message: 'This distribution does not exist in this country. Reload the list; it may belong to another country.' });
      const rows = (await sql<{
        id: string; household_id: string; ref: string | null; person_id: string | null; name: string; size: string; status: string; station_id: string;
        station_name: string; via: string; fund: 'zakat' | 'sadaqah' | null; held: string | null; own_cash: string | null;
        collectors: { id: string; name: string; role: string }[]; received_at: string | null; late: boolean | null; collected_by: string | null; event_ids: string[] | null; denied_reason: string | null;
        collection_id: string | null; attachments: AttachmentKind[] | null;
      }>`select r.id, r.household_id, h.ref_code as ref, r.person_id, coalesce(bp.name, h.ref_code, '') as name, (select count(*) from persons m where m.household_id = r.household_id and not m.deceased)::text as size,
          r.status, r.station_id, s.name as station_name, r.via, r.amount_minor::text as own_cash,
          case d.fund_rule when 'sadaqah_only' then 'sadaqah' when 'zakat_only' then (case when el.ok then 'zakat' end) else (case when el.ok then 'zakat' else 'sadaqah' end) end as fund,
          case when d.funding_source = 'held_trust' then (select coalesce(a.balance_minor, 0)::text from ledger_accounts a
            where a.person_id = bp.id and a.kind = 'held' and a.currency = d.currency and a.closed_at is null limit 1) end as held,
          (select coalesce(json_agg(json_build_object('id', m.id, 'name', coalesce(m.name_ar, m.name_en), 'role', m.role_in_household) order by (m.role_in_household = 'head') desc, m.created_at, m.id), '[]'::json)
            from persons m where m.household_id = r.household_id and not m.deceased and m.role_in_household not in ('child', 'other_child')) as collectors,
          ce.received_at_text as received_at, ce.late, ce.collected_by, ce.event_ids, r.denied_reason, ce.id as collection_id, ce.attachments
        from distribution_recipients r
        join distributions d on d.id = r.distribution_id
        join countries c on c.id = d.country_id
        join households h on h.id = r.household_id
        join distribution_stations s on s.id = r.station_id
        left join lateral (select p.id, coalesce(p.name_ar, p.name_en) as name, coalesce(p.name_ar, '') || ' ' || coalesce(p.name_en, '') as hay from persons p
          where p.household_id = r.household_id and (case when r.person_id is not null then p.id = r.person_id else p.role_in_household = 'head' end)
          order by p.created_at, p.id limit 1) bp on true
        left join lateral (select c2.id, (select json_agg(f.kind order by f.kind desc) from collection_files f
              where f.collection_id = c2.id and f.kind in ('family_photo', 'document') and f.uploaded_at is not null) as attachments,
            to_char(c2.received_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as received_at_text, c2.late, cp.name as collected_by,
            (select coalesce(json_agg(e.id order by e.id), '[]'::json) from assistance_events e where e.collection_id = c2.id and e.reverses_event_id is null and e.status = 'recorded') as event_ids
          from collection_events c2 left join lateral (select coalesce(q.name_ar, q.name_en) as name from persons q where q.id = c2.collected_by_person_id) cp on true
          where c2.recipient_id = r.id and not c2.reversed order by c2.duplicate, c2.received_at limit 1) ce on true
        cross join lateral (select exists (select 1 from zakat_eligibility_determinations z
          where z.person_id = bp.id and z.status = 'eligible'
            and z.valid_from <= (d.date)::timestamp at time zone c.time_zone
            and (z.valid_to is null or z.valid_to > (d.date)::timestamp at time zone c.time_zone)) as ok) el
        where r.distribution_id = ${distributionId}::uuid and r.country_id = ${countryId}::uuid
          and (${after}::uuid is null or r.id > ${after}::uuid)
          and (case when ${f.recipientId}::uuid is not null then r.id = ${f.recipientId}::uuid
                    when ${f.status}::text is null then r.status <> 'removed' else r.status = ${f.status}::text end)
          and (${f.stationId}::uuid is null or r.station_id = ${f.stationId}::uuid)
          and (${term}::text is null or strpos(lower(coalesce(h.ref_code, '') || ' ' || coalesce(bp.hay, '')), ${term}::text) > 0)
        order by r.id limit ${f.limit}`.execute(tx)).rows;
      return {
        rows: rows.map((r) => ({
          id: r.id, householdId: r.household_id, householdRef: r.ref, personId: r.person_id, name: r.name, size: Number(r.size), status: r.status,
          stationId: r.station_id, stationName: r.station_name, via: r.via, fund: r.fund,
          amount: r.own_cash === null ? null : Money.fromMinor(BigInt(r.own_cash), dist.currency).toString(),
          heldBalance: r.held === null ? null : Money.fromMinor(BigInt(r.held), dist.currency).toString(),
          collectors: r.collectors,
          collection: r.received_at === null ? null : { receivedAt: r.received_at, late: r.late === true, collectedByName: r.collected_by, eventIds: r.event_ids ?? [],
            ...(f.withFiles && r.collection_id !== null ? { id: r.collection_id, attachments: r.attachments ?? [] } : {}) },
          deniedReason: r.denied_reason,
        })),
      };
    }
  }

  async assignStation(ctx: RequestCtx, countryId: string, distributionId: string, recipientIds: string[], stationId: string): Promise<void> {
    return withTx(ctx, async (tx) => {
      await lockOpenDistribution(tx, countryId, distributionId);
      const st = (await sql`select 1 from distribution_stations where id = ${stationId}::uuid and distribution_id = ${distributionId}::uuid`.execute(tx)).rows[0];
      if (!st) throw new NotFoundException({ error: 'station_not_found', message: 'This station is not on this distribution. Reload the distribution; it may have been changed.' });
      const unique = [...new Set(recipientIds)];
      const rows = (await sql<{ id: string; status: string }>`select id, status from distribution_recipients
        where distribution_id = ${distributionId}::uuid and country_id = ${countryId}::uuid and id = any (${unique}::uuid[]) for update`.execute(tx)).rows;
      if (rows.length !== unique.length) throw recipientNotFound();
      const notWaiting = rows.find((r) => r.status !== 'waiting');
      if (notWaiting) {
        throw new DistributionError('recipient_not_waiting', `A recipient is ${notWaiting.status}, so their station cannot change any more; only recipients who are still waiting can be moved.`, { status: notWaiting.status });
      }
      await sql`update distribution_recipients set station_id = ${stationId}::uuid where id = any (${unique}::uuid[])`.execute(tx);
    });
  }

  /** The household unit: the person the aid is "for" is the head of household. */
  private async byHousehold(tx: Kysely<DB>, countryId: string, ids: string[]): Promise<Beneficiary[]> {
    return (await sql<{ id: string; ref: string | null; status: string; person_id: string | null; name: string | null }>`
      select h.id, h.ref_code as ref, h.status, hd.id as person_id, hd.name
      from households h
      left join lateral (select p.id, coalesce(p.name_ar, p.name_en) as name from persons p where p.household_id = h.id and p.role_in_household = 'head' and not p.deceased
        order by p.created_at, p.id limit 1) hd on true
      where h.id = any (${ids}::uuid[]) and h.country_id = ${countryId}::uuid`.execute(tx)).rows
      .map((r) => ({ key: r.id, householdId: r.id, personId: null, checkPersonId: r.person_id, ref: r.ref, status: r.status, name: r.name ?? r.ref ?? r.id }));
  }

  /** The person unit: the aid is "for" that person (for example a child), and the fund follows their own determination. */
  private async byPerson(tx: Kysely<DB>, countryId: string, ids: string[]): Promise<Beneficiary[]> {
    return (await sql<{ id: string; household_id: string; ref: string | null; status: string; name: string; deceased: boolean }>`
      select p.id, p.household_id, h.ref_code as ref, h.status, coalesce(p.name_ar, p.name_en) as name, p.deceased
      from persons p join households h on h.id = p.household_id
      where p.id = any (${ids}::uuid[]) and p.country_id = ${countryId}::uuid`.execute(tx)).rows
      .map((r) => ({ key: r.id, householdId: r.household_id, personId: r.id, checkPersonId: r.id, ref: r.ref, status: r.status, name: r.name, deceased: r.deceased }));
  }

  /** Why this beneficiary cannot be added (null when they can): eligibility for the fund, then (held trust) wakalah and balance. */
  private async refusal(
    tx: Kysely<DB>, countryId: string,
    d: { currency: CurrencyCode; fund_rule: string; funding_source: string; program_id: string; date: string },
    b: Beneficiary, items: { kind: AidKind; amount_minor: string }[], itemsTotal: bigint,
  ): Promise<Omit<Refusal, 'id'> | null> {
    if (!ACTIVE_HOUSEHOLD.has(b.status)) {
      return { error: 'household_inactive', message: `The household ${b.ref ?? ''} is not active, so it cannot receive aid. Ask a case worker to reactivate it, or pick another family.`.replace('  ', ' '), params: { householdRef: b.ref ?? b.name } };
    }
    // Approved is not enough: the family (or, on a person distribution, that person) must be enrolled in the program,
    // as for any aid event (spec §5, "the person is enrolled", one-time programs excepted).
    const prog = (await sql<{ one_off: boolean; name: string; enrolled: boolean }>`
      select p.one_off, coalesce(p.name_en, p.code) as name,
        exists (select 1 from enrollments e where e.country_id = ${countryId}::uuid and e.household_id = ${b.householdId}::uuid
          and e.program_id = p.id and e.status = 'active' and (e.person_id is null or e.person_id = ${b.personId}::uuid or ${b.personId}::uuid is null)) as enrolled
      from programs p where p.id = ${d.program_id}::uuid`.execute(tx)).rows[0];
    if (prog && !prog.one_off && !prog.enrolled) {
      return {
        error: 'not_enrolled_in_program',
        message: `${b.name} is not enrolled in ${prog.name}, so they cannot be listed. Enrol the family in the program from their profile (Program fit, then approval), or pick another family.`,
        params: { names: b.name, programName: prog.name },
      };
    }
    if (b.deceased) {
      return { error: 'person_deceased', message: `${b.name} is recorded as deceased, so they cannot be listed. Ask a case worker to correct the record if that is wrong.`, params: { names: b.name } };
    }
    const heldTrust = d.funding_source === 'held_trust';
    let eligible = false;
    let zakat: string = 'not_eligible';
    if (b.checkPersonId) {
      const base = { countryId, personId: b.checkPersonId, programId: d.program_id, eventDate: d.date, fund: 'zakat' as const, fundingSource: heldTrust ? 'held_trust' as const : 'pool' as const };
      if (heldTrust) {
        // every item must be covered by a wakalah in force on the distribution date
        for (const it of items) {
          const m = AID_KIND_MAP[it.kind];
          const c = await checkEvent(tx, { ...base, type: m.type, method: m.method }, d.date);
          eligible = c.eligibilityId !== null;
          zakat = c.zakat;
          if (c.zakat !== 'ok') break;
        }
      } else {
        const m = AID_KIND_MAP[items[0]!.kind];
        const c = await checkEvent(tx, { ...base, type: m.type, method: m.method }, d.date);
        eligible = c.eligibilityId !== null;
        zakat = c.zakat;
      }
    }
    if (d.fund_rule === 'zakat_only' && !eligible) {
      return {
        error: 'not_eligible_for_fund',
        message: `${b.name} is not eligible for zakat on the distribution date, and this distribution is Zakat only. Change the fund source to Zakat & Sadaqah, or ask someone with the Zakat assessment permission to review ${b.name}.`,
        params: { names: b.name },
      };
    }
    if (heldTrust) {
      if (zakat === 'no_wakalah' || zakat === 'wakalah_scope') {
        return {
          error: 'no_wakalah_for_distribution',
          message: `${b.name} has no wakalah in force on the distribution date that covers this aid, so held zakat cannot be spent. Record a wakalah on the person's page first, or pick another family.`,
          params: { names: b.name },
        };
      }
      const held = (await sql<{ b: string }>`select balance_minor::text as b from ledger_accounts
        where person_id = ${b.checkPersonId}::uuid and kind = 'held' and currency = ${d.currency} and closed_at is null limit 1`.execute(tx)).rows[0];
      if (BigInt(held?.b ?? '0') < itemsTotal) {
        return {
          error: 'insufficient_balance',
          message: `${b.name} has ${Money.fromMinor(BigInt(held?.b ?? '0'), d.currency).toString()} ${d.currency} of held zakat, which is less than the ${Money.fromMinor(itemsTotal, d.currency).toString()} ${d.currency} this distribution pays. Finance can record a receipt for them, or pick another family.`,
          params: { names: b.name },
        };
      }
      const waiting = await waitingHandovers(tx, b.checkPersonId!, d.currency);
      if (BigInt(held!.b) - waiting.minor < itemsTotal) {
        return {
          error: 'held_handovers_waiting',
          message: `${b.name} has ${waiting.count} earlier handover(s) paid from held zakat that still wait for a decision, and what is left would not cover this distribution. A Country Manager decides them in Needs review, and Finance posts the approved ones; then add ${b.name} again.`,
          params: { names: b.name, count: waiting.count },
        };
      }
    }
    return null;
  }
}
