import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import type { DeviceRegisterInput } from '@bms/shared';
import { DB_TOKEN, type DB } from '../../platform/db';
import { withTx, type RequestCtx } from '../../platform/tx';
import { FieldError } from './field.errors';

export interface DeviceView {
  id: string;
  userId: string;
  platform: 'android' | 'ios';
  model: string;
  osVersion: string;
  appVersion: string;
  registeredAt: string;
  lastSeenAt: string;
  revokedAt: string | null;
  revokeReason: string | null;
  wipeRequestedAt: string | null;
  wipeReason: string | null;
  wipedAt: string | null;
}

/** What the field guard needs to know about the phone sending a request. */
export interface DeviceState {
  revoked: boolean;
  wipe: boolean;
  userId: string;
}

interface Row {
  id: string; user_id: string; platform: 'android' | 'ios'; model: string; os_version: string; app_version: string;
  registered_at: Date; last_seen_at: Date; revoked_at: Date | null; revoke_reason: string | null;
  wipe_requested_at: Date | null; wipe_reason: string | null; wiped_at: Date | null;
}
const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);
const view = (r: Row): DeviceView => ({
  id: r.id, userId: r.user_id, platform: r.platform, model: r.model, osVersion: r.os_version, appVersion: r.app_version,
  registeredAt: r.registered_at.toISOString(), lastSeenAt: r.last_seen_at.toISOString(), revokedAt: iso(r.revoked_at),
  revokeReason: r.revoke_reason, wipeRequestedAt: iso(r.wipe_requested_at), wipeReason: r.wipe_reason, wipedAt: iso(r.wiped_at),
});

/** Who may manage devices: the owner (a lost or stolen phone), a System Admin, or a Country Manager of a country the user holds a role in (decided in the database, app.can_manage_device_user). */
const NEEDS_ROLE = 'Country Manager';

@Injectable()
export class DevicesService {
  constructor(@Inject(DB_TOKEN) private readonly db: Kysely<DB>) {}

  /** Registers the phone for the caller, or refreshes it. A phone registered to another user is refused, naming the owner. */
  async register(ctx: RequestCtx, input: DeviceRegisterInput): Promise<DeviceView> {
    return withTx(ctx, async (tx) => {
      const r = await sql<{ owner: string | null }>`select app.register_device(${input.deviceId}::uuid, ${input.platform}, ${input.model}, ${input.osVersion}, ${input.appVersion}) as owner`.execute(tx);
      const owner = r.rows[0]?.owner;
      if (owner) {
        throw new FieldError('device_other_user', `This phone is already registered to ${owner}. They must be signed out and the phone removed from their devices first. Ask a Country Manager or System Admin to do that.`, { ownerName: owner });
      }
      return this.one(tx, input.deviceId);
    });
  }

  /** Records that the phone called (and its app version, when it sent one) and says what it may do; null when the phone is not registered to the caller. */
  async touch(deviceId: string, userId: string, appVersion: string | null): Promise<DeviceState | null> {
    // only the caller's own phone is touched; another user's phone reads as unknown
    const r = await sql<{ user_id: string; revoked: boolean; wipe: boolean }>`select * from app.touch_device(${deviceId}::uuid, ${userId}::uuid, ${appVersion})`.execute(this.db);
    const row = r.rows[0];
    return row ? { revoked: row.revoked, wipe: row.wipe, userId: row.user_id } : null;
  }

  /** The devices of a user: their own, or those of a user the caller manages. */
  async list(ctx: RequestCtx, userId: string): Promise<DeviceView[]> {
    return withTx(ctx, async (tx) => {
      if (userId !== ctx.userId) await this.mustManage(tx, userId);
      const r = await sql<Row>`select * from devices where user_id = ${userId}::uuid order by registered_at, id`.execute(tx);
      return r.rows.map(view);
    });
  }

  async revoke(ctx: RequestCtx, id: string, reason: string): Promise<DeviceView> {
    return withTx(ctx, async (tx) => {
      await this.mustManage(tx, await this.owner(tx, id));
      await sql`select app.revoke_device(${id}::uuid, ${reason})`.execute(tx);
      return this.one(tx, id);
    });
  }

  async requestWipe(ctx: RequestCtx, id: string, reason: string): Promise<DeviceView> {
    return withTx(ctx, async (tx) => {
      await this.mustManage(tx, await this.owner(tx, id));
      await sql`select app.request_device_wipe(${id}::uuid, ${reason})`.execute(tx);
      return this.one(tx, id);
    });
  }

  /** The phone confirms it deleted its data. */
  async markWiped(ctx: RequestCtx, id: string): Promise<void> {
    await withTx(ctx, (tx) => sql`select app.mark_device_wiped(${id}::uuid)`.execute(tx));
  }

  private async owner(tx: Kysely<DB>, id: string): Promise<string> {
    const r = await sql<{ owner: string | null }>`select app.device_user(${id}::uuid) as owner`.execute(tx);
    const owner = r.rows[0]?.owner;
    if (!owner) throw new NotFoundException({ error: 'not_found', message: 'There is no device with this id.', params: {} });
    return owner;
  }

  private async mustManage(tx: Kysely<DB>, userId: string): Promise<void> {
    const r = await sql<{ ok: boolean }>`select app.can_manage_device_user(${userId}::uuid) as ok`.execute(tx);
    if (!r.rows[0]?.ok) {
      throw new FieldError('device_scope', `You cannot manage the devices of this user. Ask a ${NEEDS_ROLE} of one of their countries, or a System Admin, to do it.`, { needsRole: NEEDS_ROLE });
    }
  }

  private async one(tx: Kysely<DB>, id: string): Promise<DeviceView> {
    const r = await sql<Row>`select * from devices where id = ${id}::uuid`.execute(tx);
    return view(r.rows[0]!);
  }
}
