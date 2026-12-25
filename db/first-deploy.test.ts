import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { Wait } from 'testcontainers';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { applyContainerDefaults, RUN_LABEL } from '../packages/test-db/src/container-env';
import { migrate } from './migrate';

const scripts = join(dirname(fileURLToPath(import.meta.url)), '..', 'infra', 'scripts');

/**
 * Rehearsal of docs/runbooks/first-deploy.md steps 4 and 5 on an empty database, as production meets them: the RDS master is
 * not a superuser, so everything the runbook asks it to do must work without superuser. The master here is a stand-in, not RDS: it
 * has what staging's first deploy showed the real one has on PostgreSQL 16 (it ran 0001, which changes BYPASSRLS on the app roles,
 * and then `set role app_owner`), and nothing more.
 */
describe('first deploy of an empty environment, as an RDS-like master', () => {
  let container: StartedPostgreSqlContainer;
  const url = (user: string, password: string) => `postgres://${user}:${password}@${container.getHost()}:${container.getPort()}/bms`;
  const master = () => url('bms_master', 'master-pw');
  const migrator = () => url('bms_migrator', 'migrator-pw');

  async function query<T extends pg.QueryResultRow>(u: string, text: string): Promise<T[]> {
    const c = new pg.Client({ connectionString: u });
    await c.connect();
    try {
      const r = await c.query<T>(text);
      return (Array.isArray(r) ? r[r.length - 1] : r).rows;
    } finally {
      await c.end();
    }
  }
  /**
   * Runs a script of infra/scripts as the master, with the psql commands those scripts use: `\set` (ignored: every error stops
   * here), `\ir file`, `:'var'` and `\gexec` (run each value the query returns). Any other psql command fails the test.
   */
  async function psql(file: string, vars: Record<string, string> = {}): Promise<void> {
    const c = new pg.Client({ connectionString: master() });
    await c.connect();
    const run = async (name: string): Promise<void> => {
      let sql = '';
      const flush = async (): Promise<void> => { if (sql.trim()) await c.query(sql); sql = ''; };
      for (const line of readFileSync(join(scripts, name), 'utf8').split(/\r?\n/)) {
        if (line.startsWith('--') || line.startsWith('\\set ')) continue;
        if (line.startsWith('\\ir ')) {
          await flush();
          await run(line.slice(4).trim());
          continue;
        }
        const text = line.replace(/:'(\w+)'/g, (_, v: string) => c.escapeLiteral(vars[v]!));
        if (!text.includes('\\')) { sql += `${text}\n`; continue; }
        if (!text.endsWith('\\gexec')) throw new Error(`psql command not known to this test: ${line}`);
        // Statements before a \gexec query end with a semicolon; the query itself does not.
        const all = sql + text.slice(0, -'\\gexec'.length);
        const cut = all.lastIndexOf(';') + 1;
        sql = all.slice(0, cut);
        await flush();
        const { rows } = await c.query<string[]>({ text: all.slice(cut), rowMode: 'array' });
        for (const cell of rows.flat()) await c.query(cell);
      }
      await flush();
    };
    try {
      await run(file);
    } finally {
      await c.end();
    }
  }
  const passwords = { api_pw: 'api-pw', worker_pw: 'worker-pw', migrator_pw: 'migrator-pw', boss_pw: 'boss-pw' };

  beforeAll(async () => {
    applyContainerDefaults();
    container = await new PostgreSqlContainer('postgres:16')
      .withLabels({ [RUN_LABEL]: process.env.BMS_TEST_RUN ?? 'none' })
      .withWaitStrategy(Wait.forLogMessage(/database system is ready to accept connections/, 2))
      .start();
    const su = container.getConnectionUri();
    await query(su, `create role bms_master login createrole createdb bypassrls password 'master-pw'`);
    await query(su, `alter role bms_master set createrole_self_grant = 'set'`);
    await query(su, `create database bms owner bms_master`);
  });
  afterAll(async () => {
    await container?.stop({ remove: true, removeVolumes: true });
  });

  it('steps 4 and 5 bring an empty database to a state the pipeline can take over', async () => {
    await expect(migrate(master())).rejects.toThrow(/0081_tags_rules\.sql.*app_medical_facts is missing/s);
    await psql('medical-facts-role.sql');
    await migrate(master());
    await psql('db-bootstrap.sql', passwords);

    // The pipeline's migrate step runs as bms_migrator: nothing is pending, and it can read the tracking table.
    await migrate(migrator());
    // The logins get exactly their role.
    expect(await query(url('bms_api', 'api-pw'), `set role app_api; select current_user u`)).toEqual([{ u: 'app_api' }]);
    expect(await query(url('bms_api', 'api-pw'), `set role app_public; select current_user u`)).toEqual([{ u: 'app_public' }]);
    expect(await query(url('bms_worker', 'worker-pw'), `set role app_worker; select current_user u`)).toEqual([{ u: 'app_worker' }]);
    await expect(query(url('bms_api', 'api-pw'), `set role app_owner`)).rejects.toThrow(/permission denied/);
    // pg-boss creates its own schema with this login.
    await query(url('bms_boss', 'boss-pw'), `create schema pgboss_probe; drop schema pgboss_probe`);
  });

  it('a new environment starts with messaging paused, and running the bootstrap again is harmless', async () => {
    await psql('db-bootstrap.sql', passwords);
    await migrate(migrator());
    const rows = await query(container.getConnectionUri().replace(/\/[^/]*$/, '/bms'), 'select global_paused from messaging_config');
    expect(rows).toEqual([{ global_paused: true }]);
  });
});
