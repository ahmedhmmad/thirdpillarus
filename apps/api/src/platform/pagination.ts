import { HttpException } from '@nestjs/common';
import { ZodPipe } from './zod.pipe';
import { PageQuerySchema, type Page, type PageQuery } from '@bms/shared';

export const pageQueryPipe = new ZodPipe(PageQuerySchema);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Cursors are opaque to clients: the base64url of the last row's id (keyset, ordered by id). */
export const encodeCursor = (id: string): string => Buffer.from(id).toString('base64url');

const invalidCursor = (): HttpException =>
  new HttpException({ error: 'validation_failed', issues: [{ code: 'invalid_cursor', path: ['cursor'], message: 'invalid cursor' }] }, 422);

export function decodeCursor(cursor: string | undefined): string | null {
  if (cursor === undefined) return null;
  const id = Buffer.from(cursor, 'base64url').toString();
  if (!UUID.test(id)) throw invalidCursor();
  return id;
}

/** rows must be fetched with limit + 1; trims the probe row and derives nextCursor. */
export function toPage<T extends { id: string }>(rows: T[], q: PageQuery): Page<T> {
  const items = rows.slice(0, q.limit);
  return { items, nextCursor: rows.length > q.limit ? encodeCursor(items[items.length - 1]!.id) : null };
}

/** Composite cursor for lists sorted by (sort values..., id): base64url JSON `{ v: [...], id }`. */
export const encodeKeyCursor = (values: (string | null)[], id: string): string =>
  Buffer.from(JSON.stringify({ v: values, id })).toString('base64url');

export function decodeKeyCursor(
  cursor: string | undefined,
  arity: number,
): { values: (string | null)[]; id: string } | null {
  if (cursor === undefined) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString());
  } catch {
    throw invalidCursor();
  }
  const o = parsed as { v?: unknown; id?: unknown } | null;
  if (
    !o ||
    typeof o !== 'object' ||
    !Array.isArray(o.v) ||
    o.v.length !== arity ||
    !o.v.every((x) => x === null || typeof x === 'string') ||
    typeof o.id !== 'string' ||
    !UUID.test(o.id)
  ) {
    throw invalidCursor();
  }
  return { values: o.v as (string | null)[], id: o.id };
}

/** rows must be fetched with limit + 1; `key` returns the sort values of a row (without id). */
export function toKeyPage<T extends { id: string }>(rows: T[], q: PageQuery, key: (row: T) => (string | null)[]): Page<T> {
  const items = rows.slice(0, q.limit);
  const last = items[items.length - 1];
  return { items, nextCursor: rows.length > q.limit && last ? encodeKeyCursor(key(last), last.id) : null };
}
