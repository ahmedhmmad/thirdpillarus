import pg from 'pg';

/** Ordered list of migrations. Task 3 replaces this stub with the real runner. */
export const migrations: ReadonlyArray<{ name: string; sql: string }> = [];

export async function migrate(url: string): Promise<void> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    for (const m of migrations) await client.query(m.sql);
  } finally {
    await client.end();
  }
}
