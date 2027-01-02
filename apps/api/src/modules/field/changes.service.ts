import { Injectable, BadRequestException, NotFoundException } from '@nestjs/common';
import { sql } from 'kysely';
import type { Changes, DistributionStatus } from '@bms/shared';
import { withTx, type RequestCtx } from '../../platform/tx';
import { FEED_OVERLAP_SECONDS } from './feed-overlap';
import { usableHub } from './hub';

/** Microsecond UTC timestamps, as text: a JS Date would drop the last three digits and a cursor must compare exactly. */
const TS = (col: string) => `to_char(${col} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
const ISO_US = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const EPOCH = '1970-01-01T00:00:00.000000Z';

/** Rows are read from the cursor minus FEED_OVERLAP_SECONDS (late commits); the cursor itself only moves forward. */
const BELOW = sql`make_interval(secs => ${FEED_OVERLAP_SECONDS})`;

/** The opaque cursor: the newest server time seen in each source (collections, revocations, removals, reversals). Never the phone's clock. */
interface Cursor { c: string; r: string; m: string; v: string }
const encode = (c: Cursor): string => Buffer.from(JSON.stringify(c), 'utf8').toString('base64url');
function decode(text: string): Cursor {
  try {
    const v = JSON.parse(Buffer.from(text, 'base64url').toString('utf8')) as Partial<Cursor>;
    // a cursor made before reversals were in the feed has no `v`: reversals are read from its collections position
    const rv = v.v ?? v.c;
    if (typeof v.c === 'string' && typeof v.r === 'string' && typeof v.m === 'string' && typeof rv === 'string' && ISO_US.test(v.c) && ISO_US.test(v.r) && ISO_US.test(v.m) && ISO_US.test(rv)) return { c: v.c, r: v.r, m: v.m, v: rv };
  } catch { /* falls through */ }
  throw new BadRequestException({ error: 'invalid_cursor', params: {}, message: 'The changes cursor is not one this server made. Ask for the changes again without `since`.' });
}
const newest = (seen: string[], from: string): string => seen.reduce((a, b) => (b > a ? b : a), from);

@Injectable()
export class ChangesService {
  /**
   * What changed in one distribution since `since`. Without a cursor the start is the phone's latest package of it (what the
   * package already holds is not repeated), or the beginning when there is none. Reading the feed stamps the package's last pull.
   * Items stamped within FEED_OVERLAP_SECONDS below the cursor are listed again (idempotent: the phone dedups by id/hash).
   * A country locked down answers only "delete this list", to the phone and person that downloaded it there; it is not a pull.
   * A phone with a wipe order never gets here: the field guard answers 410 device_wipe first, so `wipe: 'all'` is the guard's.
   */
  changes(ctx: RequestCtx, countryId: string, distributionId: string, deviceId: string, since: string | undefined, lead: boolean): Promise<Changes> {
    return withTx(ctx, async (tx) => {
      const lockdown = (await sql<{ yes: boolean }>`
        select exists (select 1 from countries where id = ${countryId}::uuid and locked_at is not null
          and id = app.field_download_country(${distributionId}::uuid, ${deviceId}::uuid)) as yes`.execute(tx)).rows[0]!.yes;
      if (lockdown) {
        return {
          cursor: since ?? encode({ c: EPOCH, r: EPOCH, m: EPOCH, v: EPOCH }), revokedHashes: [], removedRecipientIds: [], reversedRecipientIds: [],
          collectedRecipientIds: [], hub: null, wipe: 'distribution', wipeReason: 'lockdown',
        };
      }
      const dist = (await sql<{ status: DistributionStatus; late_until: string | null; locked: boolean; title: string; date: string; location_name: string; location_address: string }>`
        select d.status, to_char(d.late_until, 'YYYY-MM-DD') as late_until, c.locked_at is not null as locked,
               app.family_facing_title(d.title, d.program_id) as title, to_char(d.date, 'YYYY-MM-DD') as date, l.name as location_name, l.address as location_address
        from distributions d join countries c on c.id = d.country_id join locations l on l.id = d.location_id
        where d.id = ${distributionId}::uuid and d.country_id = ${countryId}::uuid
          and (d.funding_source <> 'held_trust' or ${lead}::boolean
               or exists (select 1 from distribution_staff s where s.distribution_id = d.id and s.user_id = ${ctx.userId}::uuid))`.execute(tx)).rows[0];
      if (!dist) throw new NotFoundException({ error: 'distribution_not_found', message: 'This distribution does not exist in this country. Reload the list; it may belong to another country.' });

      let from: Cursor;
      if (since !== undefined) from = decode(since);
      else {
        const pkg = (await sql<{ t: string }>`select ${sql.raw(TS('generated_at'))} as t from field_packages
          where distribution_id = ${distributionId}::uuid and device_id = ${deviceId}::uuid and user_id = ${ctx.userId}::uuid
          order by generated_at desc limit 1`.execute(tx)).rows[0];
        const t = pkg?.t ?? EPOCH;
        from = { c: t, r: t, m: t, v: t };
      }

      const collected = (await sql<{ id: string; collection: string; at: string; station: string; staff: string; t: string }>`
        select ce.recipient_id as id, ce.id as collection, ${sql.raw(TS('ce.received_at'))} as t, to_char(ce.received_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as at,
               s.name as station, coalesce(u.name_en, '') as staff
        from collection_events ce join distribution_stations s on s.id = ce.station_id left join users u on u.id = ce.staff_user_id
        where ce.distribution_id = ${distributionId}::uuid and ce.country_id = ${countryId}::uuid and not ce.reversed
          and ce.received_at > ${from.c}::timestamptz - ${BELOW}
        order by ce.received_at, ce.id`.execute(tx)).rows;
      const revoked = (await sql<{ hash: string; t: string }>`
        select encode(i.token_hash, 'hex') as hash, ${sql.raw(TS('i.revoked_at'))} as t from digital_ids i
        where i.country_id = ${countryId}::uuid and i.revoked_at > ${from.r}::timestamptz - ${BELOW}
          and (i.distribution_id = ${distributionId}::uuid
               or (i.kind in ('family', 'digital') and i.household_id in (select r.household_id from distribution_recipients r where r.distribution_id = ${distributionId}::uuid)))
        order by i.revoked_at, i.id`.execute(tx)).rows;
      const removed = (await sql<{ id: string; t: string }>`
        select r.id, ${sql.raw(TS('r.removed_at'))} as t from distribution_recipients r
        where r.distribution_id = ${distributionId}::uuid and r.country_id = ${countryId}::uuid and r.status = 'removed' and r.removed_at > ${from.m}::timestamptz - ${BELOW}
        order by r.removed_at, r.id`.execute(tx)).rows;

      // A collection reversed since: its recipient is waiting again, unless another of their collections stands (a corrected one, or a
      // second one). The same reversal is read again until a newer one comes, long after the corrected collection left its own window.
      const reversed = (await sql<{ id: string; reversal: string; at: string; t: string }>`
        select ce.recipient_id as id, cr.id as reversal, ${sql.raw(TS('cr.created_at'))} as t, to_char(cr.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as at
        from collection_reversals cr join collection_events ce on ce.id = cr.collection_id
        where ce.distribution_id = ${distributionId}::uuid and ce.country_id = ${countryId}::uuid
          and not exists (select 1 from collection_events x where x.recipient_id = ce.recipient_id and not x.reversed)
          and cr.created_at > ${from.v}::timestamptz - ${BELOW}
        order by cr.created_at, cr.id`.execute(tx)).rows;

      // the newest reversal of each family (the rows come oldest first)
      const latest = new Map(reversed.map((r) => [r.id, { id: r.id, reversalId: r.reversal, at: r.at }]));

      const hub = await usableHub(tx, countryId, distributionId);

      await sql`select app.record_field_pull(${distributionId}::uuid, ${deviceId}::uuid)`.execute(tx);

      const closed = dist.status === 'closed' || dist.status === 'cancelled';
      return {
        cursor: encode({ c: newest(collected.map((r) => r.t), from.c), r: newest(revoked.map((r) => r.t), from.r), m: newest(removed.map((r) => r.t), from.m), v: newest(reversed.map((r) => r.t), from.v) }),
        reversedRecipientIds: [...latest.keys()],
        reversals: [...latest.values()],
        revokedHashes: revoked.map((r) => r.hash),
        removedRecipientIds: removed.map((r) => r.id),
        collectedRecipientIds: collected.map((r) => ({ id: r.id, collectionId: r.collection, at: r.at, stationName: r.station, staffName: r.staff })),
        hub,
        distribution: {
          status: dist.status, ...(dist.late_until ? { lateUntil: dist.late_until } : {}),
          title: dist.title, date: dist.date, location: { name: dist.location_name, address: dist.location_address },
        },
        ...(closed || dist.locked
          ? { wipe: 'distribution' as const, wipeReason: dist.locked ? ('lockdown' as const) : ('closed' as const) }
          : {}),
      };
    });
  }
}
