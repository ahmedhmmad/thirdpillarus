import { Inject, Injectable } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import type { Page, PageQuery } from '@bms/shared';
import { DB_TOKEN, type DB } from '../../platform/db';
import { HttpException } from '@nestjs/common';
import { withTx, type RequestCtx } from '../../platform/tx';

export interface AuditEntry {
  id: string;
  at: Date;
  tableName: string | null;
  rowId: string | null;
  action: string;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  changedFields: string[] | null;
  userId: string | null;
  requestId: string | null;
  kind: 'row' | 'business';
  reason: string | null;
  context: Record<string, unknown> | null;
}

interface Raw {
  id: string; at: Date; table_name: string | null; row_id: string | null; action: string;
  before: Record<string, unknown> | null; after: Record<string, unknown> | null; changed_fields: string[] | null;
  user_id: string | null; request_id: string | null; kind: 'row' | 'business'; reason: string | null; context: Record<string, unknown> | null;
}

export interface AuditScope {
  /** System admin: every row. Otherwise only rows attributable to these countries. */
  all: boolean;
  countryIds: string[];
  /** Reader holds `users` somewhere in scope: identity values are shown. */
  canSeeUsers: boolean;
  /** Countries where the reader holds `country_settings`: settings values are shown. */
  settingsCountryIds: Set<string>;
}

export const MASK = '***';
const USER_PII = ['email', 'name_ar', 'name_en', 'cognito_sub'];

function maskValues(v: Record<string, unknown> | null, keys: string[]): Record<string, unknown> | null {
  if (!v) return v;
  const out = { ...v };
  for (const k of keys) if (k in out) out[k] = MASK;
  return out;
}

/** Masks values the reader's permissions do not cover. The row triggers already drop write-only secrets. */
export function maskEntry(e: AuditEntry, scope: AuditScope): AuditEntry {
  if (e.tableName === 'users' && !scope.canSeeUsers) {
    return { ...e, before: maskValues(e.before, USER_PII), after: maskValues(e.after, USER_PII) };
  }
  if (e.tableName === 'countries' && !(e.rowId && scope.settingsCountryIds.has(e.rowId))) {
    return { ...e, before: maskValues(e.before, ['settings']), after: maskValues(e.after, ['settings']) };
  }
  return e;
}

const encode = (id: string): string => Buffer.from(id).toString('base64url');
function decode(cursor: string | undefined): string | null {
  if (cursor === undefined) return null;
  const id = Buffer.from(cursor, 'base64url').toString();
  if (!/^\d{1,18}$/.test(id)) {
    throw new HttpException({ error: 'validation_failed', issues: [{ code: 'invalid_cursor', path: ['cursor'], message: 'invalid cursor' }] }, 422);
  }
  return id;
}

@Injectable()
export class AuditService {
  constructor(@Inject(DB_TOKEN) private readonly db: Kysely<DB>) {}

  async list(ctx: RequestCtx, scope: AuditScope, q: PageQuery & { cursor?: string }): Promise<Page<AuditEntry>> {
    const before = decode(q.cursor);
    // withTx sets app.medical_country_ids: audit_read hides medical rows from readers without `medical`.
    const r = await withTx(ctx, (tx) => sql<Raw>`
      select * from app.audit_read(${scope.all}, ${scope.countryIds}::uuid[], ${before}::bigint, ${q.limit + 1})`.execute(tx));
    const items = r.rows.slice(0, q.limit).map((x): AuditEntry => maskEntry({
      id: String(x.id), at: x.at, tableName: x.table_name, rowId: x.row_id, action: x.action, before: x.before, after: x.after,
      changedFields: x.changed_fields, userId: x.user_id, requestId: x.request_id, kind: x.kind, reason: x.reason, context: x.context,
    }, scope));
    return { items, nextCursor: r.rows.length > q.limit ? encode(items[items.length - 1]!.id) : null };
  }
}
