import { Injectable, NotFoundException } from '@nestjs/common';
import { sql } from 'kysely';
import { isAllowedMapUrl, MAP_ALLOWED_HOSTS, type LocationInput, type LocationPatchInput, type Page, type PageQuery } from '@bms/shared';
import { decodeCursor, toPage } from '../../platform/pagination';
import { withTx, type RequestCtx } from '../../platform/tx';
import { DistributionError } from './distributions.errors';

export interface LocationRow {
  id: string;
  countryId: string;
  name: string;
  address: string;
  directions: string | null;
  mapUrl: string;
  active: boolean;
  /** Distributions that use the location ("Used by N distributions"); 0 until the distributions table exists (Task 3). */
  usedBy: number;
  createdAt: string;
}
interface Raw { id: string; country_id: string; name: string; address: string; directions: string | null; map_url: string; active: boolean; created_at: Date }
const toRow = (r: Raw, usedBy = 0): LocationRow => ({
  id: r.id, countryId: r.country_id, name: r.name, address: r.address, directions: r.directions, mapUrl: r.map_url,
  active: r.active, usedBy, createdAt: r.created_at.toISOString(),
});
const COLS = sql`id, country_id, name, address, directions, map_url, active, created_at`;

/** 422 map_url_invalid with the allowed hosts. The schema leaves the host check to here so the refusal carries them. */
export function assertMapUrl(url: string): void {
  if (!isAllowedMapUrl(url)) {
    throw new DistributionError('map_url_invalid', `The map link must be an https link from Google Maps (${MAP_ALLOWED_HOSTS.join(', ')}). Open the place in Google Maps, use Share, and paste the link.`, {
      allowedHosts: MAP_ALLOWED_HOSTS.join(', '),
    });
  }
}

const notFound = () => new NotFoundException({ error: 'location_not_found', message: 'This location does not exist in this country. Reload the list; it may belong to another country.' });

@Injectable()
export class LocationsService {
  list(ctx: RequestCtx, countryId: string, q: PageQuery & { q?: string; active?: boolean }): Promise<Page<LocationRow>> {
    const after = decodeCursor(q.cursor);
    const term = q.q?.toLowerCase() ?? null;
    return withTx(ctx, async (tx) => {
      const rows = (await sql<Raw>`select ${COLS} from locations
        where country_id = ${countryId}::uuid
          and (${after}::uuid is null or id > ${after}::uuid)
          and (${q.active ?? null}::boolean is null or active = ${q.active ?? null}::boolean)
          and (${term}::text is null or strpos(lower(name || ' ' || address), ${term}::text) > 0)
        order by id limit ${q.limit + 1}`.execute(tx)).rows;
      const page = toPage(rows, q);
      // Once distributions exist (Task 3) this becomes one grouped count over page.items.
      return { items: page.items.map((r) => toRow(r)), nextCursor: page.nextCursor };
    });
  }

  create(ctx: RequestCtx, countryId: string, input: LocationInput): Promise<LocationRow> {
    assertMapUrl(input.mapUrl);
    return withTx(ctx, async (tx) =>
      toRow((await sql<Raw>`insert into locations (country_id, name, address, directions, map_url, created_by)
        values (${countryId}::uuid, ${input.name}, ${input.address}, ${input.directions ?? null}, ${input.mapUrl}, ${ctx.userId}::uuid)
        returning ${COLS}`.execute(tx)).rows[0]!));
  }

  patch(ctx: RequestCtx, countryId: string, id: string, input: LocationPatchInput): Promise<LocationRow> {
    if (input.mapUrl !== undefined) assertMapUrl(input.mapUrl);
    return withTx(ctx, async (tx) => {
      const r = await sql<Raw>`update locations set
          name = coalesce(${input.name ?? null}, name),
          address = coalesce(${input.address ?? null}, address),
          directions = case when ${input.directions !== undefined} then ${input.directions ?? null} else directions end,
          map_url = coalesce(${input.mapUrl ?? null}, map_url),
          active = coalesce(${input.active ?? null}::boolean, active)
        where id = ${id}::uuid and country_id = ${countryId}::uuid
        returning ${COLS}`.execute(tx);
      if (!r.rows[0]) throw notFound();
      return toRow(r.rows[0]);
    });
  }
}
