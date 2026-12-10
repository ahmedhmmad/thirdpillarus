import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { Wait } from 'testcontainers';
import { CompiledQuery, Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import { migrate } from './db/migrate';

export type DbRole = 'app_api' | 'app_worker' | 'app_hooks' | 'app_public' | 'app_migrator';

/** Placeholder until the generated schema types land. */
export type DB = Record<string, never>;

export interface TestDb {
  url: string;
  migrate(): Promise<void>;
  asRole(role: DbRole, countryIds?: string[], userId?: string): Kysely<DB>;
  stop(): Promise<void>;
}

const ROLES: DbRole[] = ['app_api', 'app_worker', 'app_hooks', 'app_public', 'app_migrator'];

// Podman on Windows; CI (Linux) uses its normal Docker. Also set in global-setup.
function applyContainerDefaults(): void {
  if (process.platform === 'win32') {
    process.env.DOCKER_HOST ??= 'npipe:////./pipe/podman-machine-default';
    process.env.TESTCONTAINERS_RYUK_DISABLED ??= 'true';
  }
}

/**
 * Test bootstrap only: create the app roles if missing (NOLOGIN, no BYPASSRLS)
 * until Task 3's 0001_roles.sql owns them.
 */
async function ensureRoles(url: string): Promise<void> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    for (const role of ROLES) {
      await client.query(
        `do $$ begin
           if not exists (select 1 from pg_roles where rolname = '${role}') then
             create role ${role} nologin nobypassrls;
           end if;
         end $$`,
      );
    }
  } finally {
    await client.end();
  }
}

export async function startTestDb(): Promise<TestDb> {
  applyContainerDefaults();
  const container = await new PostgreSqlContainer('postgres:16')
    // Log-based wait only: the default internal-port check hangs on Podman.
    .withWaitStrategy(Wait.forLogMessage(/database system is ready to accept connections/, 2))
    .start();
  const url = container.getConnectionUri();
  await ensureRoles(url);
  const open: Kysely<DB>[] = [];

  return {
    url,
    migrate: () => migrate(url),
    asRole(role, countryIds = [], userId = '') {
      const pool = new pg.Pool({ connectionString: url, max: 1 });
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
      await container.stop();
    },
  };
}
