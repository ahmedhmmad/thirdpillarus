import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const defaultDir = join(dirname(fileURLToPath(import.meta.url)), 'migrations');

/**
 * Apply db/migrations/*.sql in filename order, once each. Applied files are
 * recorded with a sha256; if an applied file has since changed we refuse to run.
 * 0001_roles.sql and any later *_roles.sql run as the connecting user (they create roles); every other
 * file runs under SET ROLE app_owner so app_owner owns all objects.
 */
export async function migrate(url: string, dir: string = defaultDir): Promise<void> {
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    // Serialise concurrent runners.
    await client.query('select pg_advisory_lock(727274)');
    await client.query(
      `create table if not exists schema_migrations (
         name text primary key,
         sha256 text not null,
         applied_at timestamptz not null default now()
       )`,
    );
    const { rows } = await client.query<{ name: string; sha256: string }>(
      'select name, sha256 from schema_migrations',
    );
    const applied = new Map(rows.map((r) => [r.name, r.sha256]));

    const pending: { name: string; text: string; hash: string }[] = [];
    for (const name of files) {
      const text = readFileSync(join(dir, name), 'utf8').replace(/\r\n/g, '\n'); // line-ending-stable hash
      const hash = createHash('sha256').update(text).digest('hex');
      const prev = applied.get(name);
      if (prev === undefined) pending.push({ name, text, hash });
      else if (prev !== hash) throw new Error(`Applied migration ${name} has changed (sha256 mismatch)`);
    }

    for (const m of pending) {
      try {
        await client.query('begin');
        if (!m.name.endsWith('_roles.sql')) await client.query('set local role app_owner');
        await client.query(m.text);
        await client.query('reset role');
        await client.query('insert into schema_migrations (name, sha256) values ($1, $2)', [m.name, m.hash]);
        await client.query('commit');
      } catch (err) {
        await client.query('rollback').catch(() => undefined); // never mask the original error
        throw new Error(`Migration ${m.name} failed: ${(err as Error).message}`);
      }
    }
  } finally {
    await client.end();
  }
}
