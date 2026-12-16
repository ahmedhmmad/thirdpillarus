import { Injectable, NotFoundException } from '@nestjs/common';
import { sql } from 'kysely';
import { withTx, type RequestCtx } from '../../platform/tx';

export interface NotificationView {
  id: string;
  kind: 'zakat_changes' | 'override_added' | 'export_threshold';
  countryId: string;
  /** Ids only: never names or outcome values. */
  payload: { householdId?: string; runId?: string; distributionId?: string; recipientId?: string; count?: number };
  readAt: string | null;
  createdAt: string;
}

const UNREAD_CAP = 100;

/** The signed-in user's own in-app notices (RLS limits rows to the user and their open countries). */
@Injectable()
export class NotificationsService {
  /** Newest 50 and the unread count, capped at 100 (the bell shows "99+"). */
  async list(ctx: RequestCtx): Promise<{ items: NotificationView[]; unread: number }> {
    return withTx(ctx, async (tx) => {
      const rows = await sql<{ id: string; country_id: string; kind: 'zakat_changes' | 'override_added' | 'export_threshold'; payload: NotificationView['payload']; read_at: Date | null; created_at: Date }>`
        select id, country_id, kind, payload, read_at, created_at from staff_notifications
        order by created_at desc, id desc limit 50`.execute(tx);
      const n = await sql<{ n: string }>`select count(*)::text as n from (select 1 from staff_notifications where read_at is null limit ${UNREAD_CAP}) u`.execute(tx);
      return {
        items: rows.rows.map((r) => ({ id: r.id, countryId: r.country_id, kind: r.kind, payload: publicPayload(r.payload), readAt: r.read_at ? r.read_at.toISOString() : null, createdAt: r.created_at.toISOString() })),
        unread: Number(n.rows[0]!.n),
      };
    });
  }

  /** Marks one of the user's notices read (reading it again keeps the first read time). */
  async markRead(ctx: RequestCtx, id: string): Promise<{ id: string; readAt: string }> {
    return withTx(ctx, async (tx) => {
      const r = await sql<{ id: string; read_at: Date }>`
        update staff_notifications set read_at = coalesce(read_at, now()) where id = ${id}::uuid returning id, read_at`.execute(tx);
      const row = r.rows[0];
      if (!row) throw new NotFoundException('notification not found');
      return { id: row.id, readAt: row.read_at.toISOString() };
    });
  }
}

/** The staff id an export alert carries (who exported) is protected data: it stays in the table and never leaves the API. */
function publicPayload(p: NotificationView['payload'] & { userId?: string }): NotificationView['payload'] {
  const rest = { ...p };
  delete rest.userId;
  return rest;
}
