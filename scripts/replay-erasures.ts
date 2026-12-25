/**
 * After a restore from a backup: deletes again the families whose personal data was deleted since the restore point (infra/scripts/restore-drill.md).
 *
 *   npx tsx scripts/replay-erasures.ts --since 2027-01-10T09:00:00Z --dir <folder with audit/*.jsonl.gz> [--apply]
 *
 * DATABASE_URL: the restored database, as a user that may `set role app_owner`. Without --apply it only lists. Prints ids, never names.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { gunzipSync } from 'node:zlib';
import pg from 'pg';

export interface ErasedEntry { erasureId: string; householdId: string; countryId: string; reason: string; requestedBy: string | null; requestedAt: string }
/** to_erase: listed only; erased; already: nothing to do; absent: the restored database never had the family; needs_a_person: see `why`. */
export interface ReplayResult { erasureId: string; householdId: string; result: 'to_erase' | 'erased' | 'already' | 'absent' | 'needs_a_person'; why?: string }

/** The deletions after `since`, from the text of the exported day files (line 1 of a file is its header). */
export function erasedSince(files: string[], since: Date): ErasedEntry[] {
  const out = new Map<string, ErasedEntry>();
  for (const line of files.flatMap((f) => f.split('\n').slice(1))) {
    if (!line.includes('family_erased')) continue;
    const row = JSON.parse(line) as { action: string; at: string; context: ErasedEntry };
    if (row.action === 'family_erased' && new Date(row.at) >= since) out.set(row.context.erasureId, row.context);
  }
  return [...out.values()];
}

/** Each family in a transaction of its own, so that one that cannot be deleted does not hold up the others. */
export async function replayErasures(c: pg.Client, entries: ErasedEntry[], apply: boolean): Promise<ReplayResult[]> {
  const out: ReplayResult[] = [];
  for (const e of entries) {
    const say = (result: ReplayResult['result'], why?: string) => void out.push({ erasureId: e.erasureId, householdId: e.householdId, result, ...(why ? { why } : {}) });
    await c.query('begin');
    try {
      await c.query('set local role app_owner');
      const h = (await c.query(`select erased_at is not null as erased from households where id = $1`, [e.householdId])).rows[0] as { erased: boolean } | undefined;
      if (!h || h.erased) {
        say(h ? 'already' : 'absent');
      } else if (!apply) {
        say('to_erase');
      } else {
        // The request may be newer than the backup too: it comes back with its own id and person. Another open one for the family gives way.
        await c.query(`update erasures set status = 'cancelled', cancelled_at = now() where household_id = $1 and id <> $2 and status = 'waiting'`, [e.householdId, e.erasureId]);
        await c.query(`insert into erasures (id, country_id, household_id, reason, requested_by, requested_at, run_after) values ($1,$2,$3,$4,$5,$6, now())
          on conflict (id) do update set status = 'waiting', cancelled_at = null, cancelled_by = null, run_after = now()`, [e.erasureId, e.countryId, e.householdId, e.reason, e.requestedBy, e.requestedAt]);
        const r = (await c.query(`select app.erase_family($1) as r`, [e.erasureId])).rows[0].r as { result: string; blockers?: string[] };
        if (r.result === 'erased') say('erased');
        else say('needs_a_person', r.blockers?.join(', ') ?? r.result);
      }
      await c.query('commit');
    } catch (err) {
      await c.query('rollback');
      // the code only: the text of a database error can hold the row it refused
      say('needs_a_person', `database error ${(err as { code?: string }).code ?? 'unknown'}`);
    }
  }
  return out;
}

async function main(): Promise<void> {
  const { values: v } = parseArgs({ options: { since: { type: 'string' }, dir: { type: 'string' }, apply: { type: 'boolean', default: false } } });
  const since = new Date(v.since ?? '');
  if (Number.isNaN(since.getTime()) || !v.dir || !process.env.DATABASE_URL) throw new Error('needs --since <UTC time of the restore point>, --dir <folder with the audit day files> and DATABASE_URL');
  const names = readdirSync(v.dir).filter((n) => /^\d{4}-\d{2}-\d{2}\.jsonl\.gz$/.test(n)).sort();
  if (names.length === 0) throw new Error(`no audit day files (YYYY-MM-DD.jsonl.gz) in ${v.dir}`);
  const entries = erasedSince(names.map((n) => gunzipSync(readFileSync(join(v.dir!, n))).toString('utf8')), since);
  const c = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await c.connect();
  try {
    const done = await replayErasures(c, entries, v.apply);
    for (const r of done) console.log(`${r.result}\tfamily ${r.householdId}\tdeletion ${r.erasureId}${r.why ? `\t${r.why}` : ''}`);
    const open = done.filter((r) => r.result === 'needs_a_person').length;
    console.log(`${names.length} day files, last ${names.at(-1)}; ${entries.length} deletions since ${since.toISOString()}; ${open} need a person${v.apply ? '' : '. Nothing was changed: run again with --apply'}`);
    if (open > 0) process.exitCode = 1;
  } finally {
    await c.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) void main().catch((e: Error) => { console.error(e.message); process.exitCode = 1; });
