import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import {
  decideFund, fieldPolicy, Money, PackageChunkSchema,
  type CurrencyCode, type DistributionStatus, type FieldDistributionHeader, type FieldRecipient, type FundRule, type PackageManifest,
  type RecipientStatus, type RecipientUnit,
} from '@bms/shared';
import type { DB } from '../../platform/db';
import { withTx, type RequestCtx } from '../../platform/tx';
import { DistributionError } from '../distributions/distributions.errors';
import { mayReceiveOf } from '../distributions/scan.service';
import { FILE_STORE, type FileStore } from '../families/file-store';
import { FIELD_SETTINGS } from './field.settings';
import { FieldError } from './field.errors';
import { signManifest } from './signing';
import { usableHub } from './hub';
import { issueHubToken } from './hub-token';
import { Thumbnails, type PhotoDocument } from './thumbnails';
import type { FieldSettings } from '../../config';

/** Recipients per chunk (plan call 6). */
export const CHUNK_SIZE = 50;
/** A package older than this is refused at the chunk and complete routes (FieldConfig.packageMaxAgeHours). */
export const PACKAGE_MAX_AGE_HOURS = 24;
/** A phone may make this many packages of one distribution per hour (a retry after a failed download is normal, a loop is not). */
export const PACKAGE_CREATES_PER_HOUR = 6;
/** The distributions a phone may download: dated from this many days ago to this many days ahead (country time zone). */
const WINDOW_DAYS_BACK = 2;
const WINDOW_DAYS_AHEAD = 14;
/** Roles whose people do not collect for the household (the same rule as the web list's "Collected by"). */
const NOT_COLLECTORS = new Set(['child', 'other_child']);
/** A wakalah without an end date runs until revoked: the contract wants a date. */
const OPEN_ENDED = '9999-12-31';

interface DistRow {
  id: string; ref: string; status: DistributionStatus; unit: RecipientUnit; fund_rule: FundRule; funding_source: 'pool' | 'held_trust';
  currency: CurrencyCode; date: string; program_id: string;
}
interface RecRow { id: string; household_id: string; person_id: string | null; station_id: string; status: RecipientStatus; ref: string | null; amount_minor: string | null }
interface PersonRow { id: string; household_id: string; role: string; name: string; photo: string | null; deceased: boolean }

/** Everything a package holds except thumbnails, read in one transaction. */
interface Snapshot {
  dist: DistRow;
  recs: RecRow[];
  persons: Map<string, PersonRow[]>;
  eligibility: Map<string, string>;
  wakalah: Map<string, { id: string; scopes: string[]; validFrom: string; validTo: string }>;
  tokens: Map<string, FieldRecipient['tokenHashes']>;
  items: FieldRecipient['amount']['items'];
  photos: PhotoDocument[];
}

@Injectable()
export class PackageService {
  private readonly thumbnails: Thumbnails;

  constructor(
    @Inject(FILE_STORE) files: FileStore,
    @Inject(FIELD_SETTINGS) private readonly settings: FieldSettings,
  ) {
    this.thumbnails = new Thumbnails(files);
  }

  /**
   * The distributions a phone can download: pending or scheduled, from 14 days before the date to 2 days after the last collection day, in the country's time zone.
   * The title is the one families may see: the person signing on the phone reads it.
   * A held-trust distribution shows only to its assigned staff and to Country Managers (`lead`).
   */
  list(ctx: RequestCtx, countryId: string, lead: boolean): Promise<FieldDistributionHeader[]> {
    return withTx(ctx, async (tx) => {
      const rows = (await sql<{
        id: string; ref_code: string; title: string; date: string; late_until: string | null; status: DistributionStatus; unit: RecipientUnit; fund_rule: FundRule;
        funding_source: 'pool' | 'held_trust'; currency: string; location_name: string; location_address: string; stations: { id: string; name: string }[];
      }>`select d.id, d.ref_code, app.family_facing_title(d.title, d.program_id) as title, to_char(d.date, 'YYYY-MM-DD') as date, to_char(d.late_until, 'YYYY-MM-DD') as late_until, d.status, d.unit, d.fund_rule,
          d.funding_source, trim(d.currency) as currency, l.name as location_name, l.address as location_address,
          (select coalesce(json_agg(json_build_object('id', s.id, 'name', s.name) order by s.position), '[]'::json) from distribution_stations s where s.distribution_id = d.id) as stations
        from distributions d join countries c on c.id = d.country_id join locations l on l.id = d.location_id
        where d.country_id = ${countryId}::uuid and d.status in ('pending', 'scheduled')
          and coalesce(d.late_until, d.date) >= (now() at time zone c.time_zone)::date - ${WINDOW_DAYS_BACK}::int and d.date <= (now() at time zone c.time_zone)::date + ${WINDOW_DAYS_AHEAD}::int
          and (d.funding_source <> 'held_trust' or ${lead}::boolean
               or exists (select 1 from distribution_staff s where s.distribution_id = d.id and s.user_id = ${ctx.userId}::uuid))
        order by d.date, d.ref_code`.execute(tx)).rows;
      return rows.map((r) => ({
        id: r.id, refCode: r.ref_code, title: r.title, date: r.date, ...(r.late_until ? { lateUntil: r.late_until } : {}), status: r.status, unit: r.unit,
        fundRule: r.fund_rule, fundingSource: r.funding_source, currency: r.currency, stations: r.stations, location: { name: r.location_name, address: r.location_address },
      }));
    });
  }

  /**
   * Builds the package of a distribution for a phone and stores it: the recipients in chunks of 50, each with its sha256, and the
   * signed manifest. Chunks are stored once, so a download that resumes gets the same bytes.
   */
  async create(ctx: RequestCtx, countryId: string, distributionId: string, deviceId: string, lead: boolean, hubFingerprint?: string, mayLog = false): Promise<PackageManifest> {
    const snap = await withTx(ctx, async (tx) => {
      const made = (await sql<{ n: number }>`select count(*)::int as n from field_packages
        where distribution_id = ${distributionId}::uuid and device_id = ${deviceId}::uuid and user_id = ${ctx.userId}::uuid
          and generated_at > now() - interval '1 hour'`.execute(tx)).rows[0]!.n;
      if (made >= PACKAGE_CREATES_PER_HOUR) {
        throw new FieldError('package_rate_limited', `This phone already downloaded this distribution ${made} times in the last hour, which is the most allowed. Wait an hour, or use the list already on the phone.`, { max: PACKAGE_CREATES_PER_HOUR });
      }
      const snapshot = await this.snapshot(tx, ctx, countryId, distributionId, lead);
      const assigned = (await sql`select 1 from distribution_staff where distribution_id = ${distributionId}::uuid and user_id = ${ctx.userId}::uuid`.execute(tx)).rows.length > 0;
      const hubStaff = lead && assigned ? (await sql<{ id: string; name: string }>`
        select u.id, u.name_en as name from distribution_staff s join users u on u.id = s.user_id
        where s.distribution_id = ${distributionId}::uuid and u.deactivated_at is null
        order by u.id`.execute(tx)).rows : [];
      if (hubFingerprint) {
        const android = lead && assigned && (await sql`
          select 1 from devices where id = ${deviceId}::uuid and user_id = ${ctx.userId}::uuid
            and platform = 'android' and revoked_at is null and wipe_requested_at is null`.execute(tx)).rows.length;
        if (!android) throw new FieldError('hub_registration_denied', 'This phone cannot be the hub: the hub is an Android phone of a Country Manager who is on the staff list of this distribution. Ask a Country Manager to add you to the staff list, or ask an assigned Country Manager to start the hub on their phone.');
        await sql`insert into field_hubs (distribution_id, country_id, device_id, fingerprint)
          values (${distributionId}::uuid, ${countryId}::uuid, ${deviceId}::uuid, ${hubFingerprint})
          on conflict do nothing`.execute(tx);
      }
      const hub = await usableHub(tx, countryId, distributionId);
      // Nothing was registered and nobody hosts: the earlier hub released itself or can no longer host, which needs an approved takeover.
      if (hubFingerprint && !hub) throw new FieldError('hub_takeover_needed', 'The earlier hub of this distribution has stopped. To make this phone the hub, choose Transfer hub: a supervisor enrolled on this phone must approve it with their PIN.');
      const country = (await sql<{ code: string; settings: Record<string, unknown> }>`
        select code, settings from countries where id = ${countryId}::uuid`.execute(tx)).rows[0]!;
      const supervisors = (await sql<{ id: string; name: string }>`
        select u.id, u.name_en as name from field_pin_enrollments e
        join users u on u.id = e.supervisor_id
        where e.device_id = ${deviceId}::uuid and e.distribution_id = ${distributionId}::uuid
          and e.enrolled_at is not null and app.field_supervisor(e.distribution_id, e.supervisor_id) order by u.id`.execute(tx)).rows;
      const hubApprovals = lead && hub?.deviceId === deviceId
        ? (await sql<{ deviceId: string; supervisorId: string }>`
          select e.device_id as "deviceId", e.supervisor_id as "supervisorId"
          from field_pin_enrollments e
          where e.distribution_id = ${distributionId}::uuid and e.enrolled_at is not null and app.field_supervisor(e.distribution_id, e.supervisor_id)
          order by e.device_id, e.supervisor_id`.execute(tx)).rows : [];
      const hubState = !assigned ? 'not_assigned' as const : hub ? 'ready' as const : 'none' as const;
      return { ...snapshot, hubStaff, supervisors, hubApprovals, hub, hubState, policy: fieldPolicy(country.code, country.settings) };
    });
    // photos are read and cut outside the transaction: S3 is slow and the connection is needed elsewhere
    const thumbs = await this.thumbnails.forDocuments(snap.photos);
    const recipients = snap.recs.map((r) => this.recipient(snap, r, thumbs));
    const chunks: string[] = [];
    for (let i = 0; i * CHUNK_SIZE < recipients.length; i++) {
      chunks.push(JSON.stringify(PackageChunkSchema.parse({
        index: i, recipients: recipients.slice(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE),
        ...(i === 0 && snap.supervisors.length ? { supervisors: snap.supervisors } : {}),
        ...(i === 0 && snap.hubApprovals.length ? { hubApprovals: snap.hubApprovals } : {}),
        ...(i === 0 && snap.hubStaff.length ? { hubStaff: snap.hubStaff } : {}),
        ...(i === 0 && snap.hub ? { hub: snap.hub } : {}),
        ...(i === 0 ? { hubState: snap.hubState } : {}),
        ...(i === 0 ? { attachments: true } : {}),
        ...(i === 0 && snap.dist.funding_source === 'held_trust' ? { heldReview: true } : {}),
        ...(i === 0 && mayLog && snap.dist.funding_source === 'pool' ? { assistanceProgramId: snap.dist.program_id } : {}),
        ...(i === 0 ? { fieldPolicy: snap.policy } : {}),
      })));
    }
    return withTx(ctx, async (tx) => {
      const p = (await sql<{ id: string; generated_at: Date }>`
        insert into field_packages (distribution_id, country_id, device_id, chunk_count)
        values (${distributionId}::uuid, ${countryId}::uuid, ${deviceId}::uuid, ${chunks.length}) returning id, generated_at`.execute(tx)).rows[0]!;
      for (const [index, body] of chunks.entries()) {
        await sql`insert into field_package_chunks (package_id, index, body) values (${p.id}::uuid, ${index}, ${body}::jsonb)`.execute(tx);
      }
      const hashes = (await sql<{ sha256: string }>`select sha256 from field_package_chunks where package_id = ${p.id}::uuid order by index`.execute(tx)).rows.map((r) => r.sha256);
      const unsigned = {
        packageId: p.id, distributionId, generatedAt: p.generated_at.toISOString(), chunkCount: chunks.length, chunkSha256: hashes,
        publicKeyId: this.settings.signingPublicKeyId,
      };
      const assignment = (await sql<{ ends: Date }>`
        select ((coalesce(d.late_until, d.date) + 1)::timestamp at time zone c.time_zone) as ends
        from distributions d join countries c on c.id = d.country_id
        join distribution_staff s on s.distribution_id = d.id
        where d.id = ${distributionId}::uuid and d.country_id = ${countryId}::uuid
          and s.user_id = ${ctx.userId}::uuid and d.status in ('pending', 'scheduled')
      `.execute(tx)).rows[0];
      const hubToken = assignment && issueHubToken(
        { countryId, distributionId, userId: ctx.userId, deviceId, packageId: p.id },
        p.generated_at.getTime(), assignment.ends.getTime(), this.settings.signingKey,
      );
      return { ...unsigned, signature: signManifest(unsigned, this.settings.signingKey), ...(hubToken ? { hubToken } : {}) };
    });
  }

  /**
   * One stored chunk, as the exact text whose sha256 is in the manifest (jsonb prints deterministically, and the controller sends
   * this text as it is). Only the user and phone that made the package may read it, for 24 hours.
   */
  chunk(ctx: RequestCtx, packageId: string, index: number, deviceId: string): Promise<string> {
    return withTx(ctx, async (tx) => {
      await this.own(tx, ctx, packageId, deviceId, true);
      const c = (await sql<{ text: string }>`select body::text as text from field_package_chunks where package_id = ${packageId}::uuid and index = ${index}`.execute(tx)).rows[0];
      if (!c) throw this.notFound();
      return c.text;
    });
  }

  /** The phone has downloaded and checked every chunk. A package that is already complete answers the same. */
  complete(ctx: RequestCtx, packageId: string, deviceId: string): Promise<void> {
    return withTx(ctx, async (tx) => {
      await this.own(tx, ctx, packageId, deviceId, true);
      await sql`select app.complete_field_package(${packageId}::uuid)`.execute(tx);
    });
  }

  private notFound(): FieldError {
    return new FieldError('package_not_found', 'This download is not available to this phone. It may belong to another phone or user, or be a part that does not exist. Download the distribution again.');
  }

  /** The package must be this user's and this phone's (anyone else's reads as unknown), and fresh when it is being used. */
  private async own(tx: Kysely<DB>, ctx: RequestCtx, packageId: string, deviceId: string, fresh: boolean): Promise<void> {
    const p = (await sql<{ user_id: string; device_id: string; age_hours: number }>`
      select user_id, device_id, extract(epoch from now() - generated_at) / 3600 as age_hours from field_packages where id = ${packageId}::uuid`.execute(tx)).rows[0];
    if (!p || p.user_id !== ctx.userId || p.device_id !== deviceId) throw this.notFound();
    if (fresh && Number(p.age_hours) > PACKAGE_MAX_AGE_HOURS) {
      throw new FieldError('package_expired', `This offline list was made more than ${PACKAGE_MAX_AGE_HOURS} hours ago, so it can no longer be used. Connect to the internet and download the distribution again.`);
    }
  }

  // ---- reading the distribution

  private async snapshot(tx: Kysely<DB>, ctx: RequestCtx, countryId: string, distributionId: string, lead: boolean): Promise<Snapshot> {
    const dist = (await sql<DistRow>`select id, ref_code as ref, status, unit, fund_rule, funding_source, program_id, trim(currency) as currency, to_char(date, 'YYYY-MM-DD') as date
      from distributions where id = ${distributionId}::uuid and country_id = ${countryId}::uuid`.execute(tx)).rows[0];
    if (!dist) throw new NotFoundException({ error: 'distribution_not_found', message: 'This distribution does not exist in this country. Reload the list; it may belong to another country.' });
    if (dist.status === 'closed' || dist.status === 'cancelled') {
      throw new FieldError('distribution_not_downloadable', `This distribution is ${dist.status}, so it cannot be downloaded for offline use. Choose a distribution that is pending or scheduled.`, { status: dist.status });
    }
    if (dist.funding_source === 'held_trust' && !lead) {
      const assigned = (await sql`select 1 from distribution_staff where distribution_id = ${distributionId}::uuid and user_id = ${ctx.userId}::uuid`.execute(tx)).rows.length > 0;
      if (!assigned) {
        throw new DistributionError('staff_not_assigned', `You are not assigned to the distribution ${dist.ref}, which pays from held zakat, so only its assigned staff or a Country Manager can download it. Ask a Country Manager to add you to its staff.`, { distributionRef: dist.ref });
      }
    }
    const recs = (await sql<RecRow>`select r.id, r.household_id, r.person_id, r.station_id, r.status, h.ref_code as ref, r.amount_minor::text
      from distribution_recipients r join households h on h.id = r.household_id
      where r.distribution_id = ${distributionId}::uuid and r.country_id = ${countryId}::uuid and r.status <> 'removed'
      order by r.added_at, r.id`.execute(tx)).rows;
    const households = [...new Set(recs.map((r) => r.household_id))];

    const personRows = (await sql<PersonRow>`select id, household_id, role_in_household as role, coalesce(name_ar, name_en, '') as name, photo_document_id as photo, deceased
      from persons where household_id = any (${households}::uuid[]) and country_id = ${countryId}::uuid order by created_at, id`.execute(tx)).rows;
    const persons = new Map<string, PersonRow[]>();
    for (const p of personRows) persons.set(p.household_id, [...(persons.get(p.household_id) ?? []), p]);

    // the person a recipient is "for": the child on a person distribution, else the first head of household (as the recipient list picks it)
    const beneficiary = (r: RecRow): string | undefined => r.person_id ?? persons.get(r.household_id)?.find((p) => p.role === 'head')?.id;
    const beneficiaries = [...new Set(recs.map(beneficiary).filter((x): x is string => x !== undefined))];

    // zakat eligibility on the distribution date at 00:00 in the country's time zone, as the recipient list and the scan decide it
    const eligibility = new Map((await sql<{ person_id: string; id: string }>`
      select distinct on (z.person_id) z.person_id, z.id
      from zakat_eligibility_determinations z, distributions d join countries c on c.id = d.country_id
      where d.id = ${distributionId}::uuid and z.person_id = any (${beneficiaries}::uuid[]) and z.status = 'eligible'
        and z.valid_from <= (d.date)::timestamp at time zone c.time_zone and (z.valid_to is null or z.valid_to > (d.date)::timestamp at time zone c.time_zone)
      order by z.person_id, z.valid_from desc`.execute(tx)).rows.map((r) => [r.person_id, r.id]));

    // held trust: the beneficiary's wakalah in force on the distribution date (the oldest, as the collection check takes it)
    const wakalah = new Map<string, { id: string; scopes: string[]; validFrom: string; validTo: string }>();
    if (dist.funding_source === 'held_trust') {
      const rows = (await sql<{ person_id: string; id: string; scopes: string[]; valid_from: string; valid_until: string | null }>`
        select w.person_id, w.id, w.scopes, to_char(w.valid_from, 'YYYY-MM-DD') as valid_from, to_char(w.valid_until, 'YYYY-MM-DD') as valid_until
        from wakalah_authorizations w join countries c on c.id = w.country_id
        where w.person_id = any (${beneficiaries}::uuid[]) and w.country_id = ${countryId}::uuid
          and w.valid_from <= ${dist.date}::date and (w.valid_until is null or w.valid_until >= ${dist.date}::date)
          and (w.revoked_at is null or (w.revoked_at at time zone c.time_zone)::date > ${dist.date}::date)
        order by w.valid_from, w.created_at`.execute(tx)).rows;
      for (const w of rows) if (!wakalah.has(w.person_id)) wakalah.set(w.person_id, { id: w.id, scopes: w.scopes, validFrom: w.valid_from, validTo: w.valid_until ?? OPEN_ENDED });
    }

    // token HASHES only (never a token): the family and digital cards (each with its holder's name) and this distribution's tokens, revoked ones marked so the phone refuses them
    const tokens = new Map<string, FieldRecipient['tokenHashes']>();
    const tokenRows = (await sql<{ household_id: string; hash: string; kind: 'family' | 'distribution' | 'digital'; revoked: boolean; distribution_id: string | null; holder_person_id: string | null; holder_role: 'head' | 'spouse' | 'representative' | null; holder_name: string | null }>`
      select i.household_id, encode(i.token_hash, 'hex') as hash, i.kind, i.revoked_at is not null as revoked, i.distribution_id,
             i.holder_person_id, i.holder_role, coalesce(p.name_ar, p.name_en, '') as holder_name
      from digital_ids i left join persons p on p.id = i.holder_person_id and p.country_id = i.country_id
      where i.household_id = any (${households}::uuid[]) and i.country_id = ${countryId}::uuid and (i.kind in ('family', 'digital') or i.distribution_id = ${distributionId}::uuid)
      order by i.issued_at, i.id`.execute(tx)).rows;
    for (const t of tokenRows) {
      tokens.set(t.household_id, [...(tokens.get(t.household_id) ?? []), {
        hash: t.hash, kind: t.kind, revoked: t.revoked, ...(t.distribution_id ? { distributionId: t.distribution_id } : {}),
        ...(t.holder_person_id && t.holder_role ? { holder: { personId: t.holder_person_id, name: t.holder_name ?? '', role: t.holder_role } } : {}),
      }]);
    }

    const items = (await sql<{ kind: FieldRecipient['amount']['items'][number]['kind']; amount_minor: string; item: string | null; quantity: number | null }>`
      select kind, amount_minor::text, item, quantity from distribution_items where distribution_id = ${distributionId}::uuid order by kind`.execute(tx)).rows
      .map((i) => ({
        kind: i.kind, money: { amount: Money.fromMinor(BigInt(i.amount_minor), dist.currency).toString(), currency: dist.currency },
        ...(i.item ? { item: i.item } : {}), ...(i.quantity !== null ? { quantity: i.quantity } : {}),
      }));

    // photos of the people who may collect (general documents only: never a medical one)
    const photoIds = [...new Set(personRows.filter((p) => !p.deceased && !NOT_COLLECTORS.has(p.role) && p.photo).map((p) => p.photo!))];
    const photos = photoIds.length === 0 ? [] : (await sql<{ id: string; s3_key: string }>`
      select id, s3_key from documents where id = any (${photoIds}::uuid[]) and country_id = ${countryId}::uuid and area = 'general'
        and status = 'uploaded' and content_type like 'image/%'`.execute(tx)).rows.map((d) => ({ id: d.id, s3Key: d.s3_key }));

    return { dist, recs, persons, eligibility, wakalah, tokens, items, photos };
  }

  /** One recipient as the phone needs them at the table: no ID number, phone, medical field or token (only token hashes). */
  private recipient(s: Snapshot, r: RecRow, thumbs: Map<string, string>): FieldRecipient {
    const people = s.persons.get(r.household_id) ?? [];
    const living = people.filter((p) => !p.deceased);
    const head = people.find((p) => p.role === 'head' && !p.deceased) ?? people.find((p) => p.role === 'head');
    const forPerson = s.dist.unit === 'person' && r.person_id ? people.find((p) => p.id === r.person_id) : head;
    const beneficiary = r.person_id ?? people.find((p) => p.role === 'head')?.id;
    const eligibilityId = beneficiary ? s.eligibility.get(beneficiary) : undefined;
    const fund = decideFund(s.dist.fund_rule, eligibilityId !== undefined);
    const wakalah = beneficiary ? s.wakalah.get(beneficiary) : undefined;
    return {
      id: r.id,
      householdId: r.household_id,
      householdRef: r.ref ?? '',
      displayName: forPerson?.name || r.ref || '',
      size: living.length,
      stationId: r.station_id,
      status: r.status,
      fundRule: s.dist.fund_rule,
      eligibleForFund: fund === 'zakat',
      ...(eligibilityId ? { eligibilityId } : {}),
      ...(wakalah ? { wakalah } : {}),
      amount: {
        items: r.amount_minor === null ? s.items
          : s.items.map((i) => (i.kind === 'cash' ? { ...i, money: { amount: Money.fromMinor(BigInt(r.amount_minor!), s.dist.currency).toString(), currency: s.dist.currency } } : i)),
      },
      tokenHashes: s.tokens.get(r.household_id) ?? [],
      people: living.map((p) => {
        const mayCollect = !NOT_COLLECTORS.has(p.role);
        const thumbnail = mayCollect && p.photo ? thumbs.get(p.photo) : undefined;
        return { id: p.id, name: p.name, role: p.role, mayCollect, ...(thumbnail ? { thumbnail } : {}) };
      }),
      mayReceive: mayReceiveOf({
        fund, fundRule: s.dist.fund_rule, unit: s.dist.unit, personRecipient: r.person_id !== null,
        forPerson: forPerson && { id: forPerson.id, name: forPerson.name }, head: head && { id: head.id, name: head.name },
      }),
    };
  }
}
