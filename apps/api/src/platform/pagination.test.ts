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
