import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { describe, expect, it } from 'vitest';

// Production URLs (infra/scripts/render-env.sh): sslmode=verify-full&sslrootcert=/etc/bms/rds-ca.pem.
// node-postgres must load the CA from sslrootcert and keep verification on; nothing connects here.
describe('Postgres TLS from the URL: worker (pg.Pool via pg-boss spreads its config into pg.Pool; pg.Client in startBoss)', () => {
  const ca = join(mkdtempSync(join(tmpdir(), 'bms-ca-')), 'rds-ca.pem');
  writeFileSync(ca, '-----BEGIN CERTIFICATE-----\nTEST\n-----END CERTIFICATE-----\n');
  const url = `postgres://u:p@db.example.internal:5432/bms?sslmode=verify-full&sslrootcert=${ca}`;

  it('pg.Client and pg.Pool get the CA with verification on', () => {
    const ssl = (new pg.Client({ connectionString: url }) as unknown as { connectionParameters: { ssl: Record<string, unknown> } })
      .connectionParameters.ssl;
    expect(ssl.ca).toContain('TEST');
    expect(ssl.rejectUnauthorized).not.toBe(false);
    const pool = new pg.Pool({ connectionString: url });
    expect((pool as unknown as { options: { connectionString: string } }).options.connectionString).toBe(url);
    void pool.end();
  });
});
