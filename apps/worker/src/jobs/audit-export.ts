import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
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

/**
 * Export one UTC day of audit_log as gzipped JSONL. Line 1 is
 * {"prev_sha256": <sha256 of the previous day's file, or null for genesis>}.
 * "Genesis" = no earlier export exists at all. If earlier exports exist but the previous
 * day is missing, the missing days are exported first.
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
  const rows = await sql<Record<string, unknown>>`
    select id::text as id, at, table_name, row_id, action, before, after, changed_fields,
           user_id, request_id, kind, reason, context
    from audit_log
    where at >= ${`${date}T00:00:00Z`}::timestamptz and at < ${`${date}T00:00:00Z`}::timestamptz + interval '1 day'
    order by id`.execute(db);

  const lines = [JSON.stringify({ prev_sha256: prevFile ? sha256(prevFile) : null })];
  for (const r of rows.rows) lines.push(JSON.stringify(r));
  const body = gzipSync(Buffer.from(lines.join('\n') + '\n', 'utf8'));
  await s3.put(key, body);
  return { key, sha256: sha256(body) };
}
