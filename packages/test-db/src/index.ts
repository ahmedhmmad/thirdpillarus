import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { Wait } from 'testcontainers';
import { CompiledQuery, Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import { migrate } from '../../../db/migrate';
import { applyContainerDefaults, RUN_LABEL } from './container-env';

export type DbRole = 'app_api' | 'app_worker' | 'app_hooks' | 'app_public' | 'app_migrator';

/** Placeholder until the generated schema types land. */
export type DB = Record<string, never>;

export interface TestDb {
  url: string;
  migrate(): Promise<void>;
  asRole(role: DbRole, countryIds?: string[], userId?: string): Kysely<DB>;
  stop(): Promise<void>;
}

export async function startTestDb(): Promise<TestDb> {
  applyContainerDefaults();
  const container = await new PostgreSqlContainer('postgres:16')
    .withLabels({ [RUN_LABEL]: process.env.BMS_TEST_RUN ?? 'none' })
    // Log-based wait only: the default internal-port check hangs on Podman.
    .withWaitStrategy(Wait.forLogMessage(/database system is ready to accept connections/, 2))
    .start();
  const url = container.getConnectionUri();
  const open: Kysely<DB>[] = [];

  return {
    url,
    migrate: () => migrate(url),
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
