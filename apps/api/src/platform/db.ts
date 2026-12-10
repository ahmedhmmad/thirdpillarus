import { Kysely, PostgresDialect, CompiledQuery, type Generated } from 'kysely';
import pg from 'pg';

export interface IdempotencyKeysTable {
  user_id: string;
  key: string;
  request_sha256: string;
  status_code: number;
  response: unknown;
  created_at: Generated<Date>;
}

/** Minimal typed surface; generated schema types replace this later. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export interface DB extends Record<string, any> {
  idempotency_keys: IdempotencyKeysTable;
}

export const DB_TOKEN = Symbol('BMS_DB');

export interface DbOptions {
  url: string;
  /** DB role to assume on every connection (tests connect as superuser, then SET ROLE). */
  role?: string;
  max?: number;
}

export function createDb({ url, role, max = 8 }: DbOptions): Kysely<DB> {
  const pool = new pg.Pool({ connectionString: url, max });
  return new Kysely<DB>({
    dialect: new PostgresDialect({
      pool,
      onCreateConnection: async (conn) => {
        if (role) {
          if (!/^[a-z_][a-z0-9_]*$/.test(role)) throw new Error(`Invalid role name: ${role}`);
          await conn.executeQuery(CompiledQuery.raw(`set role ${role}`));
        }
      },
    }),
  });
}

import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';

@Injectable()
export class DbLifecycle implements OnModuleDestroy {
  constructor(@Inject(DB_TOKEN) private readonly db: Kysely<DB>) {}
  async onModuleDestroy(): Promise<void> {
    await this.db.destroy();
  }
}
