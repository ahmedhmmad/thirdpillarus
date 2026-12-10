import { HttpException } from '@nestjs/common';
import { ZodPipe } from './zod.pipe';
import { PageQuerySchema, type Page, type PageQuery } from '@bms/shared';

export const pageQueryPipe = new ZodPipe(PageQuerySchema);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Cursors are opaque to clients: the base64url of the last row's id (keyset, ordered by id). */
export const encodeCursor = (id: string): string => Buffer.from(id).toString('base64url');

export function decodeCursor(cursor: string | undefined): string | null {
  if (cursor === undefined) return null;
  const id = Buffer.from(cursor, 'base64url').toString();
  if (!UUID.test(id)) {
    throw new HttpException({ error: 'validation_failed', issues: [{ code: 'invalid_cursor', path: ['cursor'], message: 'invalid cursor' }] }, 422);
  }
  return id;
}

/** rows must be fetched with limit + 1; trims the probe row and derives nextCursor. */
export function toPage<T extends { id: string }>(rows: T[], q: PageQuery): Page<T> {
  const items = rows.slice(0, q.limit);
  return { items, nextCursor: rows.length > q.limit ? encodeCursor(items[items.length - 1]!.id) : null };
}
