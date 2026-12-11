import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { startTestDb, type TestDb } from '@bms/test-db';
import { HttpException } from '@nestjs/common';
import { decodeCursor, decodeKeyCursor, encodeCursor, encodeKeyCursor, toKeyPage, toPage } from './pagination';

const ID = '11111111-1111-4111-8111-111111111111';

describe('composite keyset cursors', () => {
  it('round-trips Arabic values, nulls and the id', () => {
    const c = encodeKeyCursor(['عبد الله', null], ID);
    expect(decodeKeyCursor(c, 2)).toEqual({ values: ['عبد الله', null], id: ID });
    expect(decodeKeyCursor(undefined, 2)).toBeNull();
  });

  it('rejects arity mismatch and malformed cursors with 422', () => {
    const c = encodeKeyCursor(['a'], ID);
    for (const bad of [c, 'not-json', Buffer.from('{"v":["a"],"id":"x"}').toString('base64url'), Buffer.from('{"v":[1],"id":"' + ID + '"}').toString('base64url')]) {
      let err: unknown;
      try {
        decodeKeyCursor(bad, bad === c ? 2 : 1);
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(HttpException);
      expect((err as HttpException).getStatus()).toBe(422);
    }
  });

  it('rejects NUL, oversize and hostile shapes with 422', () => {
    const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const bad = [
      enc({ v: ['a\u0000b'], id: ID }),
      encodeKeyCursor(['x'.repeat(3000)], ID),
      enc([]),
      enc(null),
      enc({ v: ['a'], id: 5 }),
      enc({ id: ID }),
    ];
    for (const c of bad) {
      let err: unknown;
      try {
        decodeKeyCursor(c, 1);
      } catch (e) {
        err = e;
      }
      expect((err as HttpException)?.getStatus?.()).toBe(422);
    }
  });

  it('keeps the id-only helpers working', () => {
    expect(decodeCursor(encodeCursor(ID))).toBe(ID);
    expect(toPage([{ id: ID }], { limit: 1 }).nextCursor).toBeNull();
  });

  describe('against a real database', () => {
    let db: TestDb;
    let client: pg.Client;
    beforeAll(async () => {
      db = await startTestDb();
      client = new pg.Client({ connectionString: db.url });
      await client.connect();
      await client.query('create temp table kp (id uuid primary key default gen_random_uuid(), name text)');
      // 120 rows with duplicate names so the id tiebreak matters
      await client.query(
        `insert into kp (name) select case when g % 3 = 0 then 'عبد الله' else 'اسم ' || (g % 40) end from generate_series(1, 120) g`,
      );
    });
    afterAll(async () => {
      await client.end();
      await db.stop();
    });

    it('walks pages across null names (nulls last) returning every row once', async () => {
      await client.query('create temp table kn (id uuid primary key default gen_random_uuid(), name text)');
      await client.query(`insert into kn (name) select case when g % 4 = 0 then null else 'اسم ' || (g % 10) end from generate_series(1, 120) g`);
      const q = { limit: 25 };
      const seen: { id: string; name: string | null }[] = [];
      let cursor: string | undefined;
      do {
        const after = decodeKeyCursor(cursor, 1);
        const { rows } = await client.query(
          `select id, name from kn
           where ($1::boolean or case when $2::text is null then (name is null and id > $3::uuid)
                  else (name is null or (name collate "ar-x-icu", id) > ($2::text collate "ar-x-icu", $3::uuid)) end)
           order by name collate "ar-x-icu" asc nulls last, id limit $4`,
          [after === null, after?.values[0] ?? null, after?.id ?? ID, q.limit + 1],
        );
        const page = toKeyPage(rows as { id: string; name: string | null }[], q, (r) => [r.name]);
        seen.push(...page.items);
        cursor = page.nextCursor ?? undefined;
      } while (cursor);
      const { rows: all } = await client.query(`select id, name from kn order by name collate "ar-x-icu" asc nulls last, id`);
      expect(seen).toEqual(all);
      expect(seen.filter((r) => r.name === null)).toHaveLength(30);
    });

    it('walks 3 pages and returns every row once, in order', async () => {
      const q = { limit: 50 };
      const seen: { id: string; name: string }[] = [];
      let cursor: string | undefined;
      let pages = 0;
      do {
        const after = decodeKeyCursor(cursor, 1);
        const { rows } = await client.query(
          `select id, name from kp
           where ($1::text is null or (name collate "ar-x-icu", id) > ($1::text collate "ar-x-icu", $2::uuid))
           order by name collate "ar-x-icu", id limit $3`,
          [after?.values[0] ?? null, after?.id ?? null, q.limit + 1],
        );
        const page = toKeyPage(rows as { id: string; name: string }[], q, (r) => [r.name]);
        seen.push(...page.items);
        cursor = page.nextCursor ?? undefined;
        pages++;
      } while (cursor);
      expect(pages).toBe(3);
      const { rows: all } = await client.query(`select id, name from kp order by name collate "ar-x-icu", id`);
      expect(seen).toEqual(all);
      expect(new Set(seen.map((r) => r.id)).size).toBe(120);
    });
  });
});
