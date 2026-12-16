import { DummyDriver, Kysely, PostgresAdapter, PostgresIntrospector, PostgresQueryCompiler } from 'kysely';
import { describe, expect, it } from 'vitest';
import { REPORT_REFRESH_QUEUE } from '@bms/shared';
import type { DB } from '../../platform/db';
import { queueLookup } from './refresh';

const dry = new Kysely<DB>({ dialect: { createAdapter: () => new PostgresAdapter(), createDriver: () => new DummyDriver(), createIntrospector: (db) => new PostgresIntrospector(db), createQueryCompiler: () => new PostgresQueryCompiler() } });

describe('markDirtyAndRefresh queue lookup', () => {
  it('takes FOR KEY SHARE on the queue row, so a concurrent delete or key change of it cannot race the send', () => {
    const q = queueLookup(dry).compile();
    expect(q.sql).toMatch(/from "pgboss"\."queue" where "name" = \$1 for key share$/);
    expect(q.parameters).toEqual([REPORT_REFRESH_QUEUE]);
  });
});
