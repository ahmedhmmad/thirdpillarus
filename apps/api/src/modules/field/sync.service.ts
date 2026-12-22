import { HttpException, Inject, Injectable, Logger } from '@nestjs/common';
import { sql } from 'kysely';
import {
  CollectionInputObject, SyncItemSchema, type CollectionInput, type SyncResult,
} from '@bms/shared';
import { z } from 'zod';
import { pgCode } from '../../platform/errors';
import { rolesWith } from '../../platform/permission';
import { withTx, type RequestCtx } from '../../platform/tx';
import { CollectionsService } from '../distributions/collections.service';
import { AssistanceService } from '../money/assistance.service';
import type { OfflineOptions } from '../distributions/offline-policy';
import { PermissionsService } from '../identity/permissions.service';
import { FieldError } from './field.errors';
import { pulledBefore } from './feed-overlap';
import { FIELD_SETTINGS } from './field.settings';
import type { FieldSettings } from '../../config';
import { publicKeyFromSeed } from './signing';
import { verifyHubToken } from './hub-token';

/**
 * One handover as the phone sends it. Lenient on `identityChecked` (the service refuses with its own clear code, as on the web) and on
 * `deviceId` (the batch names the phone), so that one item that cannot be accepted never makes the whole batch fail validation.
 */
const SyncCollectionSchema = CollectionInputObject.extend({
  identityChecked: z.boolean().optional(), deviceId: z.string().uuid().optional(), supervisorId: z.string().uuid().optional(),
});
const ItemSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('collection'), distributionId: z.string().uuid(), collection: SyncCollectionSchema }),
  SyncItemSchema.options[1],
  SyncItemSchema.options[2],
  SyncItemSchema.options[3],
]);

/** What the controller checks before anything is applied: each item names its type and carries the id it is answered by. */
export const SyncEnvelopeSchema = z.object({
  batchId: z.string().uuid(),
  deviceId: z.string().uuid(),
  items: z.array(z.object({
    type: z.enum(['collection', 'scan_denial', 'hub_collection', 'assistance']),
    assistance: z.object({ id: z.string().uuid() }).passthrough().optional(),
    collection: z.object({ id: z.string().uuid() }).passthrough().optional(),
    denial: z.object({ id: z.string().uuid() }).passthrough().optional(),
  }).passthrough().refine((i) => (i.type === 'scan_denial' ? i.denial : i.type === 'assistance' ? i.assistance : i.collection) !== undefined, 'missing item id')).min(1).max(100),
});
export type SyncEnvelope = z.output<typeof SyncEnvelopeSchema>;

interface DeviceFacts { ownerId: string; revoked: boolean; ownerDeactivated: boolean }
interface DistFacts { countryId: string; locked: boolean; pulledAt: Date | null; mayRecord: boolean; lead: boolean; ownerMayRecord: boolean }
type ItemResult = SyncResult['items'][number];

@Injectable()
export class SyncService {
  private readonly log = new Logger(SyncService.name);

  constructor(
    @Inject(CollectionsService) private readonly collections: CollectionsService,
    @Inject(AssistanceService) private readonly assistance: AssistanceService,
    @Inject(PermissionsService) private readonly perms: PermissionsService,
    @Inject(FIELD_SETTINGS) private readonly settings: FieldSettings,
  ) {}

  /**
   * Applies a phone's queue. Every item is its own transaction, so one that cannot be accepted never rolls back the others. The
   * batch row is written once, on first receipt. A batch id sent again runs every item again: an item already applied answers as a
   * replay by its own UUID and creates nothing, and an item that was rejected is retried (the cause may have been fixed since).
   */
  async sync(ctx: RequestCtx, body: SyncEnvelope): Promise<SyncResult> {
    const device = await withTx(ctx, async (tx): Promise<DeviceFacts | null> => {
      const r = (await sql<{ owner_id: string; revoked: boolean; owner_deactivated: boolean }>`select * from app.field_sync_device(${body.deviceId}::uuid)`.execute(tx)).rows[0];
      return r ? { ownerId: r.owner_id, revoked: r.revoked, ownerDeactivated: r.owner_deactivated } : null;
    });
    if (!device || device.ownerId !== ctx.userId) throw new FieldError('device_not_registered', 'This phone is not registered for field work, so its saved handovers cannot be sent from here. Sign in on the phone while it is online, so it can be registered, then send again.');

    await withTx(ctx, async (tx) => {
      await sql`insert into sync_batches (id, device_id, item_count) values (${body.batchId}::uuid, ${body.deviceId}::uuid, ${body.items.length}) on conflict (id) do nothing`.execute(tx);
    });

    const dists = new Map<string, DistFacts | null>();
    const items: ItemResult[] = [];
    for (const raw of body.items) items.push(await this.item(ctx, body, device, dists, raw));

    return { items };
  }

  private async item(ctx: RequestCtx, batch: SyncEnvelope, device: DeviceFacts, dists: Map<string, DistFacts | null>, raw: unknown): Promise<ItemResult> {
    const envelope = raw as SyncEnvelope['items'][number];
    const id = (envelope.type === 'assistance' ? envelope.assistance : envelope.type === 'scan_denial' ? envelope.denial : envelope.collection)!.id;
    const parsed = ItemSchema.safeParse(raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      // a short code (the zod issue code), never the raw message: it is shown to staff and must not carry values from the item
      return { id, status: 'rejected', error: 'sync_item_invalid', params: { problem: `${issue?.path.join('.') ?? ''}: ${issue?.code ?? 'invalid'}`.slice(0, 80) } };
    }
    const item = parsed.data;
    try {
      const d = await this.facts(ctx, dists, batch.deviceId, item.distributionId);
      if (!d) {
        return { id, status: 'rejected', error: 'distribution_not_found', params: {} };
      }
      if (!d.mayRecord) return { id, status: 'rejected', error: 'permission_denied', params: { missingPermission: 'distributions', needsRole: rolesWith('distributions') } };
      if (item.type === 'collection' && item.collection.deviceId && item.collection.deviceId !== batch.deviceId) {
        return { id, status: 'rejected', error: 'device_not_registered', params: {} };
      }
      if (item.type === 'scan_denial') return await this.denial(ctx, device, d, item.distributionId, item.denial);
      if (item.type === 'assistance') {
        if (!await this.perms.can(ctx.userId, d.countryId, 'assistance_log')) {
          return { id, status: 'rejected', error: 'permission_denied', params: { missingPermission: 'assistance_log', needsRole: rolesWith('assistance_log') } };
        }
        const result = await this.assistance.log(ctx, d.countryId, item.assistance.event, {
          id, deviceId: batch.deviceId, distributionId: item.distributionId, recipientId: item.assistance.recipientId,
          review: device.revoked || device.ownerDeactivated || d.locked,
        });
        return { id, status: result.replayed ? 'replay' : 'accepted',
          ...(result.flags.includes('needs_review') ? { flags: ['needs_review' as const] } : {}) };
      }

      const input = item.collection as CollectionInput;
      let staffUserId = device.ownerId;
      let deviceId = batch.deviceId;
      let review = device.revoked || device.ownerDeactivated || d.locked;
      let source = d;
      if (item.type === 'hub_collection') {
        const { staffId, packageId, token } = item.relay;
        const origin = input.deviceId;
        const denied: ItemResult = { id, status: 'rejected', error: 'permission_denied', params: { missingPermission: 'distributions', needsRole: rolesWith('distributions') } };
        if (!origin || input.mode !== 'offline' || ctx.userId !== device.ownerId || !d.lead ||
            !verifyHubToken(token, { countryId: d.countryId, distributionId: item.distributionId,
              userId: staffId, deviceId: origin, packageId }, Date.now(), publicKeyFromSeed(this.settings.signingKey))) return denied;
        // Keep the existing device-management boundary. A token alone never
        // gives another staff member permission to submit a colleague's work.
        const author = await withTx(ctx, async (tx) => (await sql<{ revoked: boolean; owner_deactivated: boolean; pulled: Date }>`
          select a.revoked, a.owner_deactivated, coalesce(p.last_pulled_at, p.generated_at) as pulled
          from app.field_sync_device(${origin}::uuid) a
          join field_packages p on p.user_id = a.owner_id
          join field_hubs h on h.distribution_id = p.distribution_id and h.country_id = p.country_id
            and h.user_id = ${ctx.userId}::uuid and h.device_id = ${batch.deviceId}::uuid
          where a.owner_id = ${staffId}::uuid and p.id = ${packageId}::uuid and p.device_id = ${origin}::uuid
            and p.country_id = ${d.countryId}::uuid and p.distribution_id = ${item.distributionId}::uuid
            and exists (select 1 from distribution_staff s where s.distribution_id = p.distribution_id and s.user_id = ${ctx.userId}::uuid)
            and exists (select 1 from distribution_staff s where s.distribution_id = p.distribution_id and s.user_id = a.owner_id)
        `.execute(tx)).rows[0]);
        if (!author || !await this.perms.can(staffId, d.countryId, 'distributions')) return denied;
        staffUserId = staffId;
        deviceId = origin;
        review ||= author.revoked || author.owner_deactivated;
        source = { ...d, pulledAt: author.pulled, lead: await this.perms.can(staffId, d.countryId, 'approve_overrides') };
      }
      review ||= await this.revokedAfterPull(ctx, source, item.distributionId, input);
      const supervisorId = item.collection.supervisorId;
      const offline: OfflineOptions = { staffUserId, deviceId, batchId: batch.batchId, review,
        ...(supervisorId ? { supervisorId } : {}) };
      const r = await this.collections.record(ctx, d.countryId, item.distributionId, input, { lead: source.lead }, offline);
      const flags: Array<'needs_review' | 'clock_gap'> = [];
      if (r.needsReview) flags.push('needs_review');
      if (r.collection.clockGap) flags.push('clock_gap');
      return { id, status: r.replay ? 'replay' : r.collection.duplicate ? 'duplicate' : 'accepted', ...(flags.length ? { flags } : {}) };
    } catch (e) {
      if (e instanceof HttpException) {
        const body = e.getResponse() as { error?: string; params?: Record<string, unknown> };
        return { id, status: 'rejected', error: body.error ?? 'rejected', params: body.params ?? {} };
      }
      // Data the database refuses (a reference that does not exist) belongs to this item alone; anything else (a lost connection,
      // a deadlock) fails the request, which is safe to send again because every item is idempotent.
      const code = pgCode(e) ?? '';
      if (code.startsWith('22') || code.startsWith('23')) {
        this.log.warn(`sync item ${id} refused by the database (${code})`);
        return { id, status: 'rejected', error: 'sync_item_invalid', params: { problem: 'a record it points to does not exist' } };
      }
      throw e;
    }
  }

  /** What the sender may do in the distribution's country, and what the phone last knew. Null when the distribution is not in the sender's countries. */
  private async facts(ctx: RequestCtx, cache: Map<string, DistFacts | null>, deviceId: string, distributionId: string): Promise<DistFacts | null> {
    if (cache.has(distributionId)) return cache.get(distributionId)!;
    const row = await withTx(ctx, async (tx) => (await sql<{ country_id: string; locked: boolean; pulled: Date | null }>`
      select d.country_id, c.locked_at is not null as locked,
             (select coalesce(p.last_pulled_at, p.generated_at) from field_packages p
               where p.distribution_id = d.id and p.device_id = ${deviceId}::uuid order by p.generated_at desc limit 1) as pulled
      from distributions d join countries c on c.id = d.country_id where d.id = ${distributionId}::uuid`.execute(tx)).rows[0]);
    const facts: DistFacts | null = row
      ? {
        countryId: row.country_id, locked: row.locked, pulledAt: row.pulled,
        mayRecord: await this.perms.can(ctx.userId, row.country_id, 'distributions'),
        lead: await this.perms.can(ctx.userId, row.country_id, 'approve_overrides'),
      }
      : null;
    cache.set(distributionId, facts);
    return facts;
  }

  /**
   * Call 16: a card (or distribution token) revoked before the server received the handover, and not surely known to the phone when it
   * last pulled the changes feed. The feed re-reads an overlap window, so "known" means revoked before `pulledBefore(last pull)`, never
   * before the raw pull time. A hash the server does not know, or one that belongs to another family or distribution, waits for review
   * too: a reissued card has a new hash the phone's package never held, and a handover carrying the old one is saved and reviewed
   * (the family is identified by the recipient, not by the token, so nothing is lost).
   */
  private async revokedAfterPull(ctx: RequestCtx, d: DistFacts, distributionId: string, input: CollectionInput): Promise<boolean> {
    if (input.tokenHash === undefined) return false;
    const t = await withTx(ctx, async (tx) => (await sql<{ household_id: string; kind: string; distribution_id: string | null; revoked_at: Date | null; recipient_household: string | null }>`
      select i.household_id, i.kind, i.distribution_id, i.revoked_at,
             (select r.household_id from distribution_recipients r where r.id = ${input.recipientId}::uuid and r.distribution_id = ${distributionId}::uuid) as recipient_household
      from digital_ids i where i.token_hash = decode(${input.tokenHash}, 'hex') and i.country_id = ${d.countryId}::uuid`.execute(tx)).rows[0]);
    if (!t) return true;
    if (t.recipient_household !== null && t.household_id !== t.recipient_household) return true;
    if (t.kind === 'distribution' && t.distribution_id !== distributionId) return true;
    if (t.revoked_at === null) return false;
    const since = d.pulledAt === null ? new Date(0) : pulledBefore(d.pulledAt);
    return t.revoked_at.getTime() >= since.getTime();
  }

  /** A denial at the table, written to scan_log under the phone's own id: sent again it changes nothing. */
  private denial(ctx: RequestCtx, device: DeviceFacts, d: DistFacts, distributionId: string, n: { id: string; tokenHash?: string | undefined; householdId?: string | undefined; stationId: string; result: string; reason?: string | undefined }): Promise<ItemResult> {
    return withTx(ctx, async (tx): Promise<ItemResult> => {
      // the station must be one of this distribution's: a denial cannot be logged against another distribution's station
      const station = await sql`select 1 from distribution_stations where id = ${n.stationId}::uuid and distribution_id = ${distributionId}::uuid`.execute(tx);
      if (station.rows.length === 0) return { id: n.id, status: 'rejected', error: 'sync_item_invalid', params: { problem: 'stationId: not_in_distribution' } };
      const hash = n.tokenHash ?? null;
      const ins = await sql<{ id: string }>`
        insert into scan_log (id, country_id, distribution_id, household_id, result, token_hash, station_id, staff_user_id, reason)
        values (${n.id}::uuid, ${d.countryId}::uuid, ${distributionId}::uuid,
                coalesce((select i.household_id from digital_ids i where i.token_hash = decode(${hash}, 'hex') and i.country_id = ${d.countryId}::uuid),
                         (select h.id from households h where h.id = ${n.householdId ?? null}::uuid and h.country_id = ${d.countryId}::uuid)),
                ${n.result}, decode(${hash}, 'hex'), ${n.stationId}::uuid, ${device.ownerId}::uuid, ${n.reason ?? null})
        on conflict (id) do nothing returning id`.execute(tx);
      return { id: n.id, status: ins.rows.length ? 'accepted' : 'replay' };
    });
  }
}
