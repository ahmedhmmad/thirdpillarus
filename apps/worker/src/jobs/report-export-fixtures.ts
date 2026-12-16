import pg from 'pg';
import type { ExportData } from '@bms/shared';

/** Test helpers for the export jobs: an owner-level SQL runner and a seeded export row. Not used in production code. */
export type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export const makeAdmin = (url: string) => async <T extends pg.QueryResultRow = Row>(text: string, params: unknown[] = []): Promise<T[]> => {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    return (await c.query<T>(text, params)).rows;
  } finally {
    await c.end();
  }
};
export type Admin = ReturnType<typeof makeAdmin>;

export const USER_ID = '00000000-0000-0000-0000-0000000000b1';

/** A user holding country_manager (which includes `export`) in Egypt; returns Egypt's id. */
export async function seedRequester(admin: Admin): Promise<string> {
  const eg = (await admin(`select id from countries where code = 'EG'`))[0]!.id as string;
  await admin(`insert into users (id, email, name_en) values ($1, 'req@example.org', 'Requester') on conflict do nothing`, [USER_ID]);
  await admin(`insert into user_country_roles (user_id, country_id, role) values ($1, $2, 'country_manager') on conflict do nothing`, [USER_ID, eg]);
  return eg;
}

export async function seedExport(admin: Admin, countryId: string, data: ExportData | null, over: Record<string, unknown> = {}): Promise<string> {
  const v: Record<string, unknown> = {
    kind: data?.kind ?? 'dashboard', country_ids: [countryId], required_any: ['export'], params: '{}', lang: data?.lang ?? 'en',
    display_time_zone: 'Africa/Cairo', file_name: 'x.pdf', report_data: data ? JSON.stringify(data) : null,
    data_as_of: new Date().toISOString(), schema_version: 1, calc_version: 1, requested_by: USER_ID, ...over,
  };
  const cols = Object.keys(v);
  return (await admin(`insert into report_exports (${cols.join(', ')}) values (${cols.map((_, i) => `$${i + 1}`).join(', ')}) returning id`, Object.values(v)))[0]!.id as string;
}

export const exportRow = async (admin: Admin, id: string) =>
  (await admin(`select status, attempt_count, heartbeat_at, error, error_params, s3_key, size_bytes, job_id, expires_at, report_data, file_name from report_exports where id = $1`, [id]))[0]!;

/** In-memory stand-in for S3FileStore. */
export class FakeS3 {
  objects = new Map<string, { body: Buffer; contentType: string }>();
  deleted: string[] = [];
  async put(key: string, body: Buffer, contentType: string): Promise<void> { this.objects.set(key, { body, contentType }); }
  async delete(key: string): Promise<void> { this.objects.delete(key); this.deleted.push(key); }
}
