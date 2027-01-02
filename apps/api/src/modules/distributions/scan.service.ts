import { Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import {
  classifyScan, decideFund, extractToken, Money,
  type AidKind, type CurrencyCode, type DistributionStatus, type FundRule, type RecipientStatus, type RecipientUnit, type ScanFacts, type ScanDenialInput, type ScanRequestInput,
  type ScanResultCode, type TokenKind,
} from '@bms/shared';
import type { DB } from '../../platform/db';
import { withTx, type RequestCtx } from '../../platform/tx';
import { DistributionError } from './distributions.errors';
import { itemsFor } from './recipient-amount';
import { TokensService, type CardHolder } from './tokens.service';

export const SCAN_LIMIT_PER_MINUTE = 120;

export interface ScanRecipient {
  /** The recipient id; for `not_on_list` it is the household id (what "Override: add to distribution" takes). */
  id: string;
  householdRef: string | null;
  displayName: string;
  size: number;
  stationName: string | null;
  status: string | null;
  fund: 'zakat' | 'sadaqah' | null;
  /** Who may receive zakat-funded aid. `note` is a code the web renders ('beneficiary', 'guardian', 'head_of_household'), not a sentence. */
  mayReceive: { name: string; note: string }[];
  items: { kind: AidKind; amount: string; item?: string; quantity?: number }[];
  photoDocumentId?: string;
  /** Whose card was scanned (head or spouse). Absent for a distribution token. */
  holder?: CardHolder;
  /** Who collects (what `collectedByPersonId` takes): the card's holder, else the living head of household. */
  collector?: { id: string; name: string };
}
export interface ScanResponse {
  result: ScanResultCode;
  recipient?: ScanRecipient;
  previous?: { at: string; stationName: string; staffName: string; collectedByName?: string };
}

/** Sliding one-minute window per user. */
class Window {
  private readonly hits = new Map<string, number[]>();
  take(key: string, limit: number, now = Date.now()): boolean {
    const recent = (this.hits.get(key) ?? []).filter((t) => now - t < 60_000);
    if (recent.length >= limit) { this.hits.set(key, recent); return false; }
    recent.push(now);
    this.hits.set(key, recent);
    if (this.hits.size > 5000) for (const [k, v] of this.hits) if (v.every((t) => now - t >= 60_000)) this.hits.delete(k);
    return true;
  }
}

/**
 * Who may receive the aid, as the scan and the offline package show it. `note` is a code the web and the app render
 * ('beneficiary', 'guardian', 'head_of_household'), not a sentence.
 */
export function mayReceiveOf(a: {
  fund: 'zakat' | 'sadaqah' | null; fundRule: FundRule; unit: RecipientUnit; personRecipient: boolean;
  forPerson: { id: string; name: string } | undefined; head: { id: string; name: string } | undefined;
}): { name: string; note: string }[] {
  const out: { name: string; note: string }[] = [];
  if (a.fund === 'zakat' || (a.fundRule !== 'sadaqah_only' && a.unit === 'person' && a.personRecipient)) {
    if (a.unit === 'person' && a.forPerson && a.head && a.forPerson.id !== a.head.id) {
      if (a.fund === 'zakat') out.push({ name: a.forPerson.name, note: 'beneficiary' });
      out.push({ name: a.head.name, note: 'guardian' });
    } else if (a.head) {
      out.push({ name: a.head.name, note: 'head_of_household' });
    }
  }
  return out;
}

interface DistRow { id: string; status: DistributionStatus; unit: RecipientUnit; fund_rule: FundRule; currency: CurrencyCode }
interface RecRow { id: string; person_id: string | null; station_id: string; station_name: string; status: RecipientStatus; amount_minor: string | null }

@Injectable()
export class ScanService {
  private readonly window = new Window();

  constructor(@Inject(TokensService) private readonly tokens: TokensService) {}

  /**
   * Resolves a scanned token (raw or URL-shaped) against one distribution of the caller's country. The token is hashed at
   * once and never stored or logged in plaintext. A token of another country, an unknown one and a revoked one answer with
   * no household data. Every result except `on_list` is written to scan_log.
   */
  async resolve(ctx: RequestCtx, distributionId: string, req: ScanRequestInput, countryId: string): Promise<ScanResponse> {
    if (!this.window.take(ctx.userId, SCAN_LIMIT_PER_MINUTE)) {
      throw new DistributionError('scan_rate_limited', `More than ${SCAN_LIMIT_PER_MINUTE} scans in a minute from this account. Wait a moment, then scan again; use manual search if the queue is waiting.`, { limit: SCAN_LIMIT_PER_MINUTE });
    }
    const tokenHash = 'tokenHash' in req ? req.tokenHash : this.tokens.hash(extractToken(req.token));
    return withTx(ctx, async (tx) => {
      const d = (await sql<DistRow>`select id, status, unit, fund_rule, trim(currency) as currency from distributions
        where id = ${distributionId}::uuid and country_id = ${countryId}::uuid`.execute(tx)).rows[0];
      if (!d) {
        throw new NotFoundException({ error: 'distribution_not_found', message: 'This distribution does not exist in this country. Reload the list; it may belong to another country.' });
      }
      const found = await this.tokens.lookupHash(tx, tokenHash);
      // A token of another country is as good as unknown: nothing about it is revealed.
      const t = found && found.countryId === countryId ? found : null;

      let rec: RecRow | undefined;
      let fund: 'zakat' | 'sadaqah' | null = null;
      let eligible = false;
      if (t) {
        rec = await this.recipientOf(tx, distributionId, t.householdId);
        if (rec) {
          fund = (await this.fundOf(tx, distributionId, rec.id)) ?? null;
          eligible = fund === 'zakat';
        }
      }
      const facts: ScanFacts = {
        tokenHash,
        ...(t ? { tokenKind: t.kind as TokenKind, tokenRevoked: t.revokedAt !== null, ...(t.distributionId ? { tokenDistributionId: t.distributionId } : {}) } : {}),
        distribution: { id: d.id, status: d.status, unit: d.unit },
        ...(rec ? { recipient: { id: rec.id, stationId: rec.station_id, status: rec.status, fundRule: d.fund_rule, eligibleForFund: eligible } } : {}),
        ...(req.stationId ? { scannedStationId: req.stationId } : {}),
      };
      const { result } = classifyScan(facts);
      const out: ScanResponse = { result };

      const shows = result === 'on_list' || result === 'on_list_other_station' || result === 'already_collected' || result === 'not_eligible_for_fund' || result === 'not_on_list';
      if (t && shows) {
        out.recipient = await this.describe(tx, countryId, d, t.householdId, rec, result === 'not_on_list' ? null : fund, t.holder);
        if (result === 'already_collected' && rec) {
          const first = (await sql<{ at: Date; station: string; staff: string; by_name: string | null }>`
            select ce.received_at as at, s.name as station, coalesce(u.name_en, '') as staff, coalesce(cp.name_ar, cp.name_en) as by_name
            from collection_events ce join distribution_stations s on s.id = ce.station_id join users u on u.id = ce.staff_user_id
              left join persons cp on cp.id = ce.collected_by_person_id
            where ce.recipient_id = ${rec.id}::uuid and not ce.reversed order by ce.duplicate, ce.received_at limit 1`.execute(tx)).rows[0];
          if (first) out.previous = { at: first.at.toISOString(), stationName: first.station, staffName: first.staff, ...(first.by_name ? { collectedByName: first.by_name } : {}) };
        }
      }
      if (result !== 'on_list') {
        await sql`insert into scan_log (country_id, distribution_id, household_id, result, token_hash, station_id)
          values (${countryId}::uuid, ${distributionId}::uuid, ${t?.householdId ?? null}::uuid, ${result}, decode(${tokenHash}, 'hex'), ${req.stationId ?? rec?.station_id ?? null}::uuid)`.execute(tx);
      }
      return out;
    });
  }

  /**
   * Records a denial for a person who is not on the list. The token is hashed at once (never stored or logged); a household is
   * attached only when the token is valid in this country. The scan log is audited.
   */
  async deny(ctx: RequestCtx, distributionId: string, body: ScanDenialInput, countryId: string): Promise<{ id: string }> {
    const tokenHash = 'tokenHash' in body ? body.tokenHash : this.tokens.hash(extractToken(body.token));
    return withTx(ctx, async (tx) => {
      const d = (await sql<{ id: string; status: DistributionStatus }>`select id, status from distributions where id = ${distributionId}::uuid and country_id = ${countryId}::uuid`.execute(tx)).rows[0];
      if (!d) {
        throw new NotFoundException({ error: 'distribution_not_found', message: 'This distribution does not exist in this country. Reload the list; it may belong to another country.' });
      }
      if (d.status === 'cancelled') throw new DistributionError('distribution_cancelled', 'This distribution was cancelled, so nothing can be recorded on it. Create a new distribution instead.');
      if (d.status === 'closed') throw new DistributionError('distribution_closed', 'This distribution is closed, so it cannot be changed. Ask a Country Manager to reopen it.', { needsPermission: 'approve_overrides' });
      if (d.status === 'pending') throw new DistributionError('not_scheduled', 'This distribution is still pending, so nothing can be recorded on it yet. Ask whoever manages it to schedule it first.');
      if (body.stationId) {
        const st = (await sql`select 1 from distribution_stations where id = ${body.stationId}::uuid and distribution_id = ${distributionId}::uuid`.execute(tx)).rows[0];
        if (!st) throw new UnprocessableEntityException({ error: 'station_not_found', message: 'This station is not on this distribution. Reload the distribution; it may have been changed.', params: {} });
      }
      const found = await this.tokens.lookupHash(tx, tokenHash);
      const household = found && found.countryId === countryId ? found.householdId : null;
      const reason = body.note ? `${body.reason}: ${body.note}` : body.reason;
      const row = (await sql<{ id: string }>`insert into scan_log (country_id, distribution_id, household_id, result, token_hash, station_id, reason)
        values (${countryId}::uuid, ${distributionId}::uuid, ${household}::uuid, 'denied', decode(${tokenHash}, 'hex'), ${body.stationId ?? null}::uuid, ${reason}) returning id`.execute(tx)).rows[0]!;
      return { id: row.id };
    });
  }

  /** On a person distribution a household may list several children: a waiting one comes first. */
  private async recipientOf(tx: Kysely<DB>, distributionId: string, householdId: string): Promise<RecRow | undefined> {
    return (await sql<RecRow>`select r.id, r.person_id, r.station_id, s.name as station_name, r.status, r.amount_minor::text
      from distribution_recipients r join distribution_stations s on s.id = r.station_id
      where r.distribution_id = ${distributionId}::uuid and r.household_id = ${householdId}::uuid and r.status <> 'removed'
      order by (r.status = 'waiting') desc, r.added_at, r.id limit 1`.execute(tx)).rows[0];
  }

  /** The fund on the distribution date, as the recipient list computes it (shared decideFund over the eligibility lookup). */
  private async fundOf(tx: Kysely<DB>, distributionId: string, recipientId: string): Promise<'zakat' | 'sadaqah' | null> {
    const r = (await sql<{ rule: FundRule; ok: boolean }>`
      select d.fund_rule as rule, el.ok
      from distribution_recipients r join distributions d on d.id = r.distribution_id join countries c on c.id = d.country_id
      left join lateral (select p.id from persons p where p.household_id = r.household_id
        and (case when r.person_id is not null then p.id = r.person_id else p.role_in_household = 'head' end) order by p.created_at, p.id limit 1) bp on true
      cross join lateral (select exists (select 1 from zakat_eligibility_determinations z
        where z.person_id = bp.id and z.status = 'eligible'
          and z.valid_from <= (d.date)::timestamp at time zone c.time_zone
          and (z.valid_to is null or z.valid_to > (d.date)::timestamp at time zone c.time_zone)) as ok) el
      where r.id = ${recipientId}::uuid and r.distribution_id = ${distributionId}::uuid`.execute(tx)).rows[0];
    return r ? decideFund(r.rule, r.ok) : null;
  }

  /** Only what staff need at the table: no ID number, phone or medical data is ever selected. */
  private async describe(tx: Kysely<DB>, countryId: string, d: DistRow, householdId: string, rec: RecRow | undefined, fund: 'zakat' | 'sadaqah' | null, holder: CardHolder | null = null): Promise<ScanRecipient> {
    const people = (await sql<{ id: string; role: string; name: string; photo: string | null; deceased: boolean }>`
      select id, role_in_household as role, coalesce(name_ar, name_en, '') as name, photo_document_id as photo, deceased
      from persons where household_id = ${householdId}::uuid and country_id = ${countryId}::uuid order by created_at, id`.execute(tx)).rows;
    const head = people.find((p) => p.role === 'head' && !p.deceased) ?? people.find((p) => p.role === 'head');
    const forPerson = d.unit === 'person' && rec?.person_id ? people.find((p) => p.id === rec.person_id) : head;
    const h = (await sql<{ ref: string | null }>`select ref_code as ref from households where id = ${householdId}::uuid and country_id = ${countryId}::uuid`.execute(tx)).rows[0];
    const items = (await sql<{ kind: AidKind; amount_minor: string; item: string | null; quantity: number | null }>`
      select kind, amount_minor::text, item, quantity from distribution_items where distribution_id = ${d.id}::uuid order by kind`.execute(tx)).rows;

    const holderPerson = holder ? people.find((p) => p.id === holder.personId && !p.deceased) : undefined;
    const holderCollector = holderPerson ? { collector: { id: holderPerson.id, name: holderPerson.name } } : undefined;
    const mayReceive = mayReceiveOf({ fund, fundRule: d.fund_rule, unit: d.unit, personRecipient: Boolean(rec?.person_id), forPerson, head });
    return {
      id: rec?.id ?? householdId,
      householdRef: h?.ref ?? null,
      displayName: forPerson?.name || h?.ref || '',
      size: people.filter((p) => !p.deceased).length,
      stationName: rec?.station_name ?? null,
      status: rec?.status ?? null,
      fund,
      mayReceive,
      items: itemsFor(items, rec?.amount_minor).map((i) => ({
        kind: i.kind, amount: Money.fromMinor(BigInt(i.amount_minor), d.currency).toString(),
        ...(i.item ? { item: i.item } : {}), ...(i.quantity !== null ? { quantity: i.quantity } : {}),
      })),
      ...(forPerson?.photo ? { photoDocumentId: forPerson.photo } : {}),
      ...(holder ? { holder } : {}),
      // the holder collects on their own card; a deceased holder cannot, so the head stands in
      ...(holderCollector ?? (head && !head.deceased ? { collector: { id: head.id, name: head.name } } : {})),
    };
  }
}
