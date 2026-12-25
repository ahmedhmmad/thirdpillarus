import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { sql, type Kysely, type RawBuilder } from 'kysely';
import type { MisuseEventKind, MisuseSignal, Page, PageQuery, ReviewAlertInput } from '@bms/shared';
import type { DB } from '../../platform/db';
import { decodeCursor, toPage } from '../../platform/pagination';
import { withTx, type RequestCtx } from '../../platform/tx';

interface PersonName { nameEn: string; nameAr: string | null }

export interface AlertView {
  id: string;
  countryId: string;
  /** Who the alert is about. */
  person: PersonName;
  /** The alert is about the reader, who cannot review it. */
  aboutYou: boolean;
  signal: MisuseSignal;
  count: number;
  limit: number;
  /** The hour, day or night that was counted. */
  from: string;
  to: string;
  createdAt: string;
  reviewedAt: string | null;
  reviewedBy: PersonName | null;
  note: string | null;
}

export interface AlertDetail extends AlertView {
  events: Array<{ at: string; kind: MisuseEventKind; refCode: string | null; rows: number | null }>;
  /** There are more events than the EVENTS_SHOWN newest ones. */
  more: boolean;
  /** Openings are deleted after 90 days: false when those of this alert may be gone. */
  opensKept: boolean;
}

interface Raw {
  id: string; country_id: string; name_en: string; name_ar: string | null; about_you: boolean; signal: MisuseSignal; count: number; limit_value: number;
  window_from: Date; window_to: Date; created_at: Date; reviewed_at: Date | null; by_en: string | null; by_ar: string | null; note: string | null; opens_kept: boolean;
}

const EVENTS_SHOWN = 500;

const toView = (r: Raw): AlertView => ({
  id: r.id, countryId: r.country_id, person: { nameEn: r.name_en, nameAr: r.name_ar }, aboutYou: r.about_you, signal: r.signal, count: r.count, limit: r.limit_value,
  from: r.window_from.toISOString(), to: r.window_to.toISOString(), createdAt: r.created_at.toISOString(), reviewedAt: r.reviewed_at?.toISOString() ?? null,
  reviewedBy: r.by_en === null ? null : { nameEn: r.by_en, nameAr: r.by_ar }, note: r.note,
});

/** Misuse alerts (0116): made by the worker, read and reviewed here. Row-level security limits both to System Admins. */
@Injectable()
export class AlertsService {
  private async rows(tx: Kysely<DB>, ctx: RequestCtx, where: RawBuilder<unknown>, limit: number): Promise<Raw[]> {
    return (await sql<Raw>`
      select a.id, a.country_id, u.name_en, u.name_ar, a.user_id = ${ctx.userId}::uuid as about_you, a.signal, a.count, a.limit_value, a.window_from, a.window_to,
             a.created_at, a.reviewed_at, r.name_en as by_en, r.name_ar as by_ar, a.note, a.window_from >= now() - interval '90 days' as opens_kept
        from misuse_alerts a join users u on u.id = a.user_id left join users r on r.id = a.reviewed_by
       where ${where} order by a.created_at desc, a.id desc limit ${limit}`.execute(tx)).rows;
  }

  private async one(tx: Kysely<DB>, ctx: RequestCtx, id: string): Promise<Raw> {
    const r = (await this.rows(tx, ctx, sql`a.id = ${id}::uuid`, 1))[0];
    if (!r) throw new NotFoundException({ error: 'alert_not_found', message: 'This alert does not exist, or you cannot open its country. Go back to the list of alerts, or ask another System Admin.', params: {} });
    return r;
  }

  /** Newest first. */
  async list(ctx: RequestCtx, q: PageQuery & { cursor?: string }): Promise<Page<AlertView>> {
    const after = decodeCursor(q.cursor);
    return withTx(ctx, async (tx) => {
      const where = after ? sql`(a.created_at, a.id) < (select x.created_at, x.id from misuse_alerts x where x.id = ${after}::uuid)` : sql`true`;
      return toPage((await this.rows(tx, ctx, where, q.limit + 1)).map(toView), q);
    });
  }

  async get(ctx: RequestCtx, id: string): Promise<AlertDetail> {
    return withTx(ctx, async (tx) => {
      const alert = await this.one(tx, ctx, id);
      const e = (await sql<{ at: Date; kind: MisuseEventKind; ref_code: string | null; file_rows: number | null }>`
        select at, kind, ref_code, file_rows from app.misuse_alert_events(${id}::uuid)`.execute(tx)).rows;
      return {
        ...toView(alert),
        events: e.slice(0, EVENTS_SHOWN).map((x) => ({ at: x.at.toISOString(), kind: x.kind, refCode: x.ref_code, rows: x.file_rows })),
        more: e.length > EVENTS_SHOWN,
        opensKept: alert.opens_kept || (alert.signal !== 'opens' && alert.signal !== 'off_hours'),
      };
    });
  }

  async review(ctx: RequestCtx, id: string, body: ReviewAlertInput): Promise<AlertView> {
    return withTx(ctx, async (tx) => {
      const alert = await this.one(tx, ctx, id);
      if (alert.about_you) {
        throw new ForbiddenException({ error: 'alert_about_you', message: 'This alert is about you, so you cannot review it. Another System Admin must review it.', params: {} });
      }
      await sql`update misuse_alerts set reviewed_at = now(), reviewed_by = ${ctx.userId}::uuid, note = ${body.note ?? null} where id = ${id}::uuid and reviewed_at is null`.execute(tx);
      return toView(await this.one(tx, ctx, id));
    });
  }
}
