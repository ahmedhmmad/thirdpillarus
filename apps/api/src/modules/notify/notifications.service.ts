import { Injectable, NotFoundException } from '@nestjs/common';
import { sql } from 'kysely';
import type { MisuseSignal } from '@bms/shared';
import { withTx, type RequestCtx } from '../../platform/tx';

type NotificationKind = 'zakat_changes' | 'override_added' | 'export_threshold' | 'schedule_created' | 'schedule_blocked' | 'staff_account_created' | 'misuse_alert';

export interface NotificationView {
  id: string;
  kind: NotificationKind;
  countryId: string;
  /** Ids only: never names or outcome values. */
  payload: { householdId?: string; runId?: string; distributionId?: string; recipientId?: string; count?: number; /** Who exported (export_threshold), made the account (staff_account_created) or is the subject of a misuse alert: a display name, never the id. */ actorName?: string;
    /** Whose account was made, for staff_account_created: a display name, never the id. */ staffName?: string;
    /** A program schedule: the distribution's date, why nothing was created, families left out, and the program's name in the reader's language. */
    programId?: string; date?: string; reason?: 'program_inactive' | 'location_closed' | 'no_amount'; leftOut?: number; programName?: string;
    /** A misuse alert: what was unusual, and the alert to open. */ signal?: MisuseSignal; alertId?: string };
  readAt: string | null;
  createdAt: string;
}

const UNREAD_CAP = 100;

/** The signed-in user's own in-app notices (RLS limits rows to the user and their open countries). */
@Injectable()
export class NotificationsService {
  /** Newest 50 and the unread count, capped at 100 (the bell shows "99+"). */
  async list(ctx: RequestCtx, lang: 'ar' | 'en' = 'en'): Promise<{ items: NotificationView[]; unread: number }> {
    return withTx(ctx, async (tx) => {
      const rows = await sql<{ id: string; country_id: string; kind: NotificationKind; payload: NotificationView['payload']; read_at: Date | null; created_at: Date }>`
        select id, country_id, kind, payload, read_at, created_at from staff_notifications
        order by created_at desc, id desc limit 50`.execute(tx);
      const actorIds = [...new Set(rows.rows.flatMap((r) => { const p = r.payload as StaffIds; return [p.userId, p.staffId]; }).filter((x): x is string => !!x))];
      const names = new Map<string, string>();
      if (actorIds.length) {
        const u = await sql<{ id: string; name_en: string; name_ar: string | null }>`select id, name_en, name_ar from users where id = any (${actorIds}::uuid[])`.execute(tx);
        for (const x of u.rows) names.set(x.id, lang === 'ar' && x.name_ar ? x.name_ar : x.name_en);
      }
      const programIds = [...new Set(rows.rows.map((r) => r.payload.programId).filter((x): x is string => !!x))];
      const programs = new Map<string, string>();
      if (programIds.length) {
        for (const x of (await sql<{ id: string; name_en: string; name_ar: string }>`select id, name_en, name_ar from programs where id = any (${programIds}::uuid[])`.execute(tx)).rows) programs.set(x.id, lang === 'ar' ? x.name_ar : x.name_en);
      }
      const n = await sql<{ n: string }>`select count(*)::text as n from (select 1 from staff_notifications where read_at is null limit ${UNREAD_CAP}) u`.execute(tx);
      return {
        items: rows.rows.map((r) => ({ id: r.id, countryId: r.country_id, kind: r.kind, payload: publicPayload(r.payload, names, programs), readAt: r.read_at ? r.read_at.toISOString() : null, createdAt: r.created_at.toISOString() })),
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

interface StaffIds { userId?: string; staffId?: string }

/** The staff ids a notice carries are protected data: they stay in the table. The API gives the display names instead. */
function publicPayload(p: NotificationView['payload'] & StaffIds, names: Map<string, string>, programs: Map<string, string>): NotificationView['payload'] {
  const programName = p.programId ? programs.get(p.programId) : undefined;
  const rest = { ...p, ...(programName ? { programName } : {}) };
  const actor = p.userId ? names.get(p.userId) : undefined;
  const person = p.staffId ? names.get(p.staffId) : undefined;
  delete rest.userId;
  delete rest.staffId;
  return { ...rest, ...(actor ? { actorName: actor } : {}), ...(person ? { staffName: person } : {}) };
}
