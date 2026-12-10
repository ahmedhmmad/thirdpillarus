import { createHash } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import { sql, type Kysely } from 'kysely';

export interface ObjectStore {
  get(key: string): Promise<Buffer | null>;
  put(key: string, body: Buffer): Promise<void>;
  list(prefix: string): Promise<string[]>;
}

/** Test double for the Object Lock bucket: write-once, like the real thing. */
export class MemoryObjectStore implements ObjectStore {
  private readonly objects = new Map<string, Buffer>();
  putCount = 0;
  async list(prefix: string): Promise<string[]> {
    return [...this.objects.keys()].filter((k) => k.startsWith(prefix)).sort();
  }
  async get(key: string): Promise<Buffer | null> {
    return this.objects.get(key) ?? null;
  }
  async put(key: string, body: Buffer): Promise<void> {
    if (this.objects.has(key)) throw new Error(`Object ${key} is locked`);
    this.objects.set(key, body);
    this.putCount++;
  }
}

export interface AuditExportDeps {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: Kysely<any>;
  s3: ObjectStore;
  /** UTC calendar day, YYYY-MM-DD. */
  date: string;
}

const keyFor = (date: string): string => `audit/${date}.jsonl.gz`;
const sha256 = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

function nextDay(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

function previousDay(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== date) throw new Error(`Invalid date: ${date}`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

/** Header (line 1) of a day file: link to the previous file and the highest audit_log id exported so far. */
interface Header { prev_sha256: string | null; max_id: string }

function headerOf(file: Buffer): Partial<Header> {
  try {
    return JSON.parse(gunzipSync(file).toString('utf8').split('\n')[0] ?? '{}') as Partial<Header>;
  } catch {
    return {};
  }
}

/**
 * Export one UTC day of audit_log as gzipped JSONL. Line 1 is
 * {"prev_sha256": <sha256 of the previous day's file, or null for genesis>, "max_id": <highest id exported so far>}.
 * Rows are selected by id, not by `at`: the day contains every committed row with
 * id > (previous file's max_id) and id <= (highest id whose `at` is before the end of the day).
 * A transaction that straddles midnight (`at` on the day, committed after its export) therefore
 * lands in the next day's file instead of being lost. (Residual: a row whose id was allocated
 * before the export started but that commits only after it, i.e. a transaction open for longer
 * than the gap between midnight and the 00:15 job, is not covered.)
 * "Genesis" = no earlier export exists at all (then the day also carries all older rows).
 * If earlier exports exist but the previous day is missing, the missing days are exported first.
 * Idempotent: an existing file is never rewritten (Object Lock forbids it).
 */
export async function exportAuditDay(deps: AuditExportDeps): Promise<{ key: string; sha256: string }> {
  const { db, s3, date } = deps;
  const prev = previousDay(date);
  const key = keyFor(date);

  const existing = await s3.get(key);
  if (existing) return { key, sha256: sha256(existing) };

  let prevFile = await s3.get(keyFor(prev));
  if (!prevFile) {
    // Missing previous day: if any earlier export exists, backfill the gap (oldest first)
    // so the chain stays continuous. Genesis (null) only when no earlier export exists.
    const earlier = (await s3.list('audit/'))
      .map((k) => /^audit\/(\d{4}-\d{2}-\d{2})\.jsonl\.gz$/.exec(k)?.[1])
      .filter((d): d is string => d !== undefined && d < date)
      .sort();
    const last = earlier[earlier.length - 1];
    if (last) {
      for (let d = nextDay(last); d < date; d = nextDay(d)) await exportAuditDay({ db, s3, date: d });
      prevFile = await s3.get(keyFor(prev));
    }
  }
  const startOfDay = `${date}T00:00:00Z`;
  const endOfDay = `${nextDay(date)}T00:00:00Z`;
  // Where the previous file stopped. A pre-high-water file has no max_id: fall back to its day boundary.
  let afterId = '0';
  if (prevFile) {
    const m = headerOf(prevFile).max_id;
    afterId = typeof m === 'string' && /^\d+$/.test(m)
      ? m
      : (await sql<{ m: string }>`select coalesce(max(id), 0)::text as m from audit_log where at < ${startOfDay}::timestamptz`.execute(db)).rows[0]!.m;
  }
  const bound = (await sql<{ m: string }>`
    select greatest(coalesce(max(id), 0), ${afterId}::bigint)::text as m from audit_log where at < ${endOfDay}::timestamptz`.execute(db)).rows[0]!.m;
  const rows = await sql<Record<string, unknown>>`
    select id::text as id, at, table_name, row_id, action, before, after, changed_fields,
           user_id, request_id, kind, reason, context
    from audit_log
    where id > ${afterId}::bigint and id <= ${bound}::bigint
    order by id`.execute(db);

  const header: Header = { prev_sha256: prevFile ? sha256(prevFile) : null, max_id: bound };
  const lines = [JSON.stringify(header)];
  for (const r of rows.rows) lines.push(JSON.stringify(r));
  const body = gzipSync(Buffer.from(lines.join('\n') + '\n', 'utf8'));
  await s3.put(key, body);
  return { key, sha256: sha256(body) };
}
