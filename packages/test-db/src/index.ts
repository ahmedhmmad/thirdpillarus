import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { Wait } from 'testcontainers';
import { CompiledQuery, Kysely, PostgresDialect } from 'kysely';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { migrate } from '../../../db/migrate';
import { applyContainerDefaults, RUN_LABEL } from './container-env';

/**
 * What the master account runs once per environment before Phase 5b (infra/scripts/medical-facts-role.sql), so tests mirror
 * staging and prod. app_owner is created first (as 0001 would) because the grant names it.
 */
export async function bootstrapMasterRoles(url: string): Promise<void> {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    await c.query(`do $$ begin if not exists (select 1 from pg_roles where rolname = 'app_owner') then create role app_owner nologin nobypassrls; end if; end $$`);
    await c.query(readFileSync(new URL('../../../infra/scripts/medical-facts-role.sql', import.meta.url), 'utf8'));
  } finally {
    await c.end();
  }
}

/** Takes out the programs of 0123. Only for a database without families. */
export async function dropSeededPrograms(url: string): Promise<void> {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    await c.query(`create temporary table seeded as select id from programs
      where code in ('gca','gca_w','gca_c','gca_e','gca_m','gca_a','med','hs_rent','hs_furn','orph','stud','fam','cl_o','cl_g','ev_og','ev_om','ow','meals','quran')`);
    for (const t of ['program_rules', 'program_countries']) await c.query(`delete from ${t} where program_id in (select id from seeded)`);
    await c.query('delete from programs where id in (select id from seeded)');
  } finally {
    await c.end();
  }
}

export type DbRole = 'app_api' | 'app_worker' | 'app_hooks' | 'app_public' | 'app_migrator';

/** Placeholder until the generated schema types land. */
export type DB = Record<string, never>;

export interface TestDb {
  url: string;
  /**
   * Runs every migration. The Egypt programs that 0123 adds are taken out again, so a test sees only the programs it makes itself;
   * `seededPrograms: true` keeps them.
   */
  migrate(opts?: { seededPrograms?: boolean }): Promise<void>;
  asRole(role: DbRole, countryIds?: string[], userId?: string): Kysely<DB>;
  stop(): Promise<void>;
}

export async function startTestDb(): Promise<TestDb> {
  applyContainerDefaults();
  const container = await new PostgreSqlContainer('postgres:16')
    .withLabels({ [RUN_LABEL]: process.env.BMS_TEST_RUN ?? 'none' })
    // The module's own health check runs pg_isready four times a second for as long as the container lives. Nothing here waits for it, and on a
    // busy machine a check that times out kills a server process (SIGPIPE), which puts the whole database in recovery mode.
    .withHealthCheck({ test: ['NONE'] as unknown as ['CMD', string] }) // Docker's "no check"; the library's type leaves it out
    // Log-based wait only: the default internal-port check hangs on Podman.
    .withWaitStrategy(Wait.forLogMessage(/database system is ready to accept connections/, 2))
    .start();
  const url = container.getConnectionUri();
  const open: Kysely<DB>[] = [];

  return {
    url,
    migrate: async (opts = {}) => {
      await bootstrapMasterRoles(url);
      await migrate(url);
      if (!opts.seededPrograms) await dropSeededPrograms(url);
    },
    asRole(role, countryIds = [], userId = '') {
      const pool = new pg.Pool({ connectionString: url, max: 1 });
      // An idle pooled client gets 57P01 when stop() shuts the container down; without a listener the
      // pool re-emits it as an unhandled error and fails the whole run. Anything else still surfaces.
      pool.on('error', (e: Error & { code?: string }) => {
        if (e.code !== '57P01') throw e;
      });
      const db = new Kysely<DB>({ dialect: new PostgresDialect({
          pool,
          // Session-level role + settings on every new connection.
          onCreateConnection: async (conn) => {
            await conn.executeQuery(CompiledQuery.raw(`set role ${role}`));
            await conn.executeQuery(
              CompiledQuery.raw(
                `select set_config('app.country_ids', $1, false), set_config('app.user_id', $2, false)`,
                [countryIds.join(','), userId],
              ),
            );
          },
        }) });
      open.push(db);
      return db;
    },
    async stop() {
      await Promise.allSettled(open.map((d) => d.destroy()));
      await container.stop({ remove: true, removeVolumes: true });
    },
  };
}
