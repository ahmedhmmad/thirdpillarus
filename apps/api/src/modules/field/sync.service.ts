import { HttpException, Inject, Injectable, Logger } from '@nestjs/common';
import { sql } from 'kysely';
import {
  CollectionInputObject, fieldPolicy, HandoverApprovalsSchema, IntakeSyncItemSchema, MoneyParseError, SYNC_FLAGS, SyncItemSchema, uuidSchema,
  type CollectionInput, type IntakeFlag, type SyncResult,
} from '@bms/shared';
import { z, ZodError } from 'zod';
import { pgCode } from '../../platform/errors';
import { rolesWith } from '../../platform/permission';
import { withTx, type RequestCtx } from '../../platform/tx';
import { CollectionsService } from '../distributions/collections.service';
import { IntakeService, type ReceivedResult } from '../families/intake.service';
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
  identityChecked: z.boolean().optional(), deviceId: z.string().uuid().optional(),
}).merge(HandoverApprovalsSchema);
const ItemSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('collection'), distributionId: z.string().uuid(), collection: SyncCollectionSchema }),
  SyncItemSchema.options[1],
  SyncItemSchema.options[2],
  SyncItemSchema.options[3],
]);

interface Contents<T> { type: string; collection?: T | undefined; denial?: T | undefined; assistance?: T | undefined; intake?: T | undefined }
/** The part of an item that carries its id. */
const contentOf = <T>(i: Contents<T>): T | undefined =>
  (i.type === 'scan_denial' ? i.denial : i.type === 'assistance' ? i.assistance : i.type === 'intake' ? i.intake : i.collection);

/** What the controller checks before anything is applied: each item names its type and carries the id it is answered by. */
export const SyncEnvelopeSchema = z.object({
  batchId: z.string().uuid(),
  deviceId: z.string().uuid(),
  items: z.array(z.object({
    type: z.enum(['collection', 'scan_denial', 'hub_collection', 'assistance', 'intake']),
    assistance: z.object({ id: z.string().uuid() }).passthrough().optional(),
    collection: z.object({ id: z.string().uuid() }).passthrough().optional(),
    denial: z.object({ id: z.string().uuid() }).passthrough().optional(),
    intake: z.object({ id: z.string().uuid() }).passthrough().optional(),
  }).passthrough().refine((i) => contentOf(i) !== undefined, 'missing item id')
    .refine((i) => i.type !== 'intake' || uuidSchema.safeParse(i.countryId).success, 'missing country')).min(1).max(100),
});
export type SyncEnvelope = z.output<typeof SyncEnvelopeSchema>;
type EnvelopeItem = SyncEnvelope['items'][number];
/** The id an item is answered by. */
export const syncItemId = (i: EnvelopeItem): string => contentOf(i)!.id;

/** `revoked` also covers a phone only ordered wiped: what it still sends waits for review. */
interface DeviceFacts { ownerId: string; revoked: boolean; ownerDeactivated: boolean }
/** `ctx`: the sender's request, which also covers the distribution's country when this phone downloaded its list before losing it. */
interface DistFacts { ctx: RequestCtx; countryId: string; locked: boolean; hubRequired: boolean; pulledAt: Date | null; mayRecord: boolean; lead: boolean }
type ItemResult = SyncResult['items'][number];
type RelayItem = Extract<z.output<typeof ItemSchema>, { type: 'hub_collection' }>;
/** Who made a handover, on which phone, and what the server knows about them. */
interface Author { staffUserId: string; deviceId: string; review: boolean; source: DistFacts }

/** Two honest clocks may differ by this much (the same as the clock-gap rule of a collection ahead of the server). */
const CLOCK_SLACK_MS = 10 * 60_000;

/** The first problem of an item that cannot be read: where, and the zod issue code. Never the message, which may carry values from the item. */
function problemOf(e: ZodError): string {
  const issue = e.issues[0];
  return `${issue?.path.join('.') ?? ''}: ${issue?.code ?? 'invalid'}`.slice(0, 80);
}

/** The database cannot be reached or is shutting down (SQLSTATE 08, 53, 57P; or no answer from the driver). */
function databaseGone(e: unknown): boolean {
  const { code = '', message = '' } = (e ?? {}) as { code?: string; message?: string };
  return /^(08|53|57P)/.test(code) || /^(ECONN|EPIPE|ETIMEDOUT|ENOTFOUND|EAI_AGAIN)/.test(code) || /^(Connection terminated|timeout exceeded when trying to connect)/.test(message);
}

@Injectable()
export class SyncService {
  private readonly log = new Logger(SyncService.name);

  constructor(
    @Inject(CollectionsService) private readonly collections: CollectionsService,
    @Inject(AssistanceService) private readonly assistance: AssistanceService,
    @Inject(IntakeService) private readonly intakes: IntakeService,
    @Inject(PermissionsService) private readonly perms: PermissionsService,
    @Inject(FIELD_SETTINGS) private readonly settings: FieldSettings,
  ) {}

  /**
   * Applies a phone's queue. Every item is its own transaction, so one that cannot be accepted never rolls back the others. The
   * batch row is written once, on first receipt. A batch id sent again runs every item again: an item already applied answers as a
   * replay by its own UUID and creates nothing, and an item that was rejected is retried (the cause may have been fixed since).
   * `lockedOnly`: the sign-in is over and may hand in only what belongs to a locked country; the rest waits for the next sign-in.
   */
  async sync(ctx: RequestCtx, body: SyncEnvelope, lockedOnly = false): Promise<SyncResult> {
    const device = await withTx(ctx, async (tx): Promise<DeviceFacts | null> => {
      const r = (await sql<{ owner_id: string; revoked: boolean; owner_deactivated: boolean }>`
        select owner_id, app.device_blocked(${body.deviceId}::uuid) as revoked, owner_deactivated from app.field_sync_device(${body.deviceId}::uuid)`.execute(tx)).rows[0];
      return r ? { ownerId: r.owner_id, revoked: r.revoked, ownerDeactivated: r.owner_deactivated } : null;
    });
    if (!device || device.ownerId !== ctx.userId) throw new FieldError('device_not_registered', 'This phone is not registered for field work, so its saved handovers cannot be sent from here. Sign in on the phone while it is online, so it can be registered, then send again.');

    await withTx(ctx, async (tx) => {
      await sql`insert into sync_batches (id, device_id, item_count) values (${body.batchId}::uuid, ${body.deviceId}::uuid, ${body.items.length}) on conflict (id) do nothing`.execute(tx);
    });

    const dists = new Map<string, DistFacts | null>();
    const items: ItemResult[] = [];
    for (const raw of body.items) items.push(await this.item(ctx, body, device, dists, raw, lockedOnly));

    return { items };
  }

  private async item(sender: RequestCtx, batch: SyncEnvelope, device: DeviceFacts, dists: Map<string, DistFacts | null>, raw: unknown, lockedOnly: boolean): Promise<ItemResult> {
    const envelope = raw as EnvelopeItem;
    const id = syncItemId(envelope);
    if (envelope.type === 'intake') {
      try {
        return await this.intake(sender, batch.deviceId, device, envelope, lockedOnly);
      } catch (e) {
        // Answers the server cannot accept will not pass the next time either: the worker has to correct them.
        if (e instanceof ZodError) return { id, status: 'rejected', error: 'intake_answers_invalid', params: { problem: problemOf(e) } };
        if (e instanceof MoneyParseError) return { id, status: 'rejected', error: 'intake_answers_invalid', params: { problem: 'units: money_parse' } };
        return this.failed(id, envelope.type, e);
      }
    }
    const parsed = ItemSchema.safeParse(raw);
    if (!parsed.success) return { id, status: 'rejected', error: 'sync_item_invalid', params: { problem: problemOf(parsed.error) } };
    const item = parsed.data;
    try {
      const d = await this.facts(sender, dists, batch.deviceId, item.distributionId);
      // Before "not found": this sign-in cannot see the lists of open countries, and a refusal would end the waiting.
      if (lockedOnly && !d?.locked) return { id, status: 'retry', error: 'queue_signin_denied', params: {} };
      if (!d) {
        return { id, status: 'rejected', error: 'distribution_not_found', params: {} };
      }
      const ctx = d.ctx;
      // a relay stands on the registration of the hub and on its author's credential, so a host who lost the permission still hands it in, for review
      if (!d.mayRecord && item.type !== 'hub_collection') return { id, status: 'rejected', error: 'permission_denied', params: { missingPermission: 'distributions', needsRole: rolesWith('distributions') } };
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
          ...(item.assistance.deviceTime ? { deviceTime: item.assistance.deviceTime } : {}),
          review: [
            ...(device.revoked ? ['device_revoked' as const] : []), ...(device.ownerDeactivated ? ['staff_deactivated' as const] : []),
            ...(d.locked ? ['country_locked' as const] : []),
          ],
        });
        const flags = SYNC_FLAGS.filter((f) => (f === 'clock_gap' ? result.clockGap : result.flags.includes(f)));
        return { id, status: result.replayed ? 'replay' : 'accepted', ...(flags.length ? { flags } : {}) };
      }

      const input = item.collection as CollectionInput;
      const author = item.type === 'hub_collection'
        ? await this.relayed(ctx, batch.deviceId, d, item)
        : { staffUserId: device.ownerId, deviceId: batch.deviceId, review: false, source: d };
      const { staffUserId, deviceId, source } = author;
      let review = author.review || device.revoked || device.ownerDeactivated || d.locked;
      review ||= await this.revokedAfterPull(ctx, source, item.distributionId, input);
      // An approval counts while the supervisor still is one for this distribution and is enrolled on the phone; otherwise someone looks at it.
      const approves = (supervisor: string) => withTx(ctx, async (tx) =>
        (await sql<{ ok: boolean }>`select app.field_pin_approves(${item.distributionId}::uuid, ${deviceId}::uuid, ${supervisor}::uuid) as ok`.execute(tx)).rows[0]!.ok);
      const { supervisorId, hubBypassBy } = item.collection;
      if (supervisorId) review ||= !await approves(supervisorId);
      let bypass: Pick<OfflineOptions, 'recorded'> = {};
      if (hubBypassBy && d.hubRequired) {
        const verified = await approves(hubBypassBy);
        review ||= !verified;
        bypass = { recorded: async (tx) => {
          await sql`select app.audit_business('field_hub_bypass', 'Handover saved without the hub, approved by a supervisor',
            jsonb_build_object('countryId', ${d.countryId}::uuid, 'distributionId', ${item.distributionId}::uuid, 'collectionId', ${id}::uuid,
              'deviceId', ${deviceId}::uuid, 'supervisorId', ${hubBypassBy}::uuid, 'verified', ${verified}::boolean))`.execute(tx);
        } };
      }
      const offline: OfflineOptions = { staffUserId, deviceId, batchId: batch.batchId, review, downloaded: source.pulledAt !== null, ...(supervisorId ? { supervisorId } : {}), ...bypass };
      const r = await this.collections.record(ctx, d.countryId, item.distributionId, input, { lead: source.lead }, offline);
      const flags: Array<'needs_review' | 'clock_gap'> = [];
      if (r.needsReview) flags.push('needs_review');
      if (r.collection.clockGap) flags.push('clock_gap');
      return { id, status: r.replay ? 'replay' : r.collection.duplicate ? 'duplicate' : 'accepted', ...(flags.length ? { flags } : {}) };
    } catch (e) {
      return this.failed(id, item.type, e);
    }
  }

  /** What to answer for an item that threw: a refusal, or `retry` for a fault that is not the item's. */
  private failed(id: string, type: string, e: unknown): ItemResult {
    if (e instanceof HttpException) {
      const body = e.getResponse() as { error?: string; params?: Record<string, unknown> };
      return { id, status: 'rejected', error: body.error ?? 'rejected', params: body.params ?? {} };
    }
    // Data the database refuses (a reference that does not exist) will not pass the next time either.
    const code = pgCode(e) ?? '';
    if (code.startsWith('22') || code.startsWith('23')) {
      this.log.warn(`sync item ${id} refused by the database (${code})`);
      return { id, status: 'rejected', error: 'sync_item_invalid', params: { problem: 'a record it points to does not exist' } };
    }
    // Without a database no item can be answered: the request fails, and is safe to send again because every item is idempotent.
    if (databaseGone(e)) throw e;
    // Anything else (a deadlock, a fault of the server) stays with this item, so it never holds back the rest of the batch. Nothing of
    // it was saved. Only its id, its type and the kind of error are logged: a message may carry the data of a person.
    this.log.error(`sync item ${id} (${type}) failed: ${e instanceof Error ? e.name : 'unknown'} ${code}`.trim());
    return { id, status: 'retry', error: 'sync_item_failed', params: {} };
  }

  /**
   * A family registered on the phone. It belongs to a country, and the form this phone downloaded for this person proves that the country
   * is theirs, also after they lost it or it was locked. What the server already has is answered before anything can refuse it: a worker
   * told to correct a registration that was saved would change answers nobody ever reads.
   */
  private async intake(sender: RequestCtx, deviceId: string, device: DeviceFacts, raw: EnvelopeItem, lockedOnly: boolean): Promise<ItemResult> {
    const id = syncItemId(raw);
    const countryId = (raw.countryId as string).toLowerCase();
    const c = await withTx(sender, async (tx) => (await sql<{ locked: boolean; first_issued_at: Date | null }>`
      select c.locked_at is not null as locked, (select k.first_issued_at from app.field_intake_country(c.id, ${deviceId}::uuid) k)
      from countries c where c.id = ${countryId}::uuid`.execute(tx)).rows[0]);
    if (lockedOnly && !c?.locked) return { id, status: 'retry', error: 'queue_signin_denied', params: {} };
    if (!c?.first_issued_at) return { id, status: 'rejected', error: 'intake_kit_unknown', params: {} };

    const ctx: RequestCtx = {
      ...sender, countryIds: [...new Set([...sender.countryIds, countryId])],
      // only the permission guard of a route fills it, and this route names no permission
      medicalCountryIds: await this.perms.can(sender.userId, countryId, 'medical') ? [countryId] : [],
    };
    const answer = (r: ReceivedResult): ItemResult => {
      const own: IntakeFlag[] = ['clock_gap', 'medical_not_saved'];
      const flags = SYNC_FLAGS.filter((f) => (f === 'needs_review' ? r.flags.some((x) => !own.includes(x)) : r.flags.some((x) => x === f)));
      return { id, status: r.replay ? 'replay' : 'accepted', ...(flags.length ? { flags } : {}) };
    };
    const earlier = await this.intakes.received(ctx, id);
    if (earlier) return answer(earlier);
    if (!await this.perms.can(ctx.userId, countryId, 'intake')) {
      return { id, status: 'rejected', error: 'permission_denied', params: { missingPermission: 'intake', needsRole: rolesWith('intake') } };
    }
    const parsed = IntakeSyncItemSchema.safeParse(raw);
    if (!parsed.success) return { id, status: 'rejected', error: 'sync_item_invalid', params: { problem: problemOf(parsed.error) } };

    // Nobody signed before this phone had the form, or later than now: a clock that says so is wrong, and the nearest possible moment counts.
    const { intake } = parsed.data;
    const [said, first, now] = [Date.parse(intake.signedAt), c.first_issued_at.getTime(), Date.now()];
    const signed = said > now + CLOCK_SLACK_MS ? now : said < first - CLOCK_SLACK_MS ? first : said;
    return answer(await this.intakes.receive(ctx, countryId, {
      ...intake, deviceId, signedAt: new Date(signed),
      flags: [
        ...(device.revoked ? ['device_revoked' as const] : []), ...(device.ownerDeactivated ? ['staff_deactivated' as const] : []),
        ...(c.locked ? ['country_locked' as const] : []), ...(signed !== said ? ['clock_gap' as const] : []),
      ],
    }));
  }

  /**
   * The author of a handover that this phone accepted while it was the hub. The credential in the item was signed by this server when
   * that person downloaded the list: it proves who they were, on which phone, and that they were on the staff. Whatever changed since
   * (its time or the registration of the hub ended, the person left) sends the handover to review, because the aid was already given.
   */
  private async relayed(ctx: RequestCtx, hubDevice: string, d: DistFacts, item: RelayItem): Promise<Author> {
    const { staffId, packageId, token } = item.relay;
    const { deviceId, deviceTime, mode } = item.collection;
    if (!deviceId || mode !== 'offline') throw new FieldError('sync_item_invalid', 'Only a handover made offline, with the phone that made it, can be sent by a hub.', { problem: 'collection.mode: not_offline' });
    const scope = { countryId: d.countryId, distributionId: item.distributionId, userId: staffId, deviceId, packageId };
    const valid = verifyHubToken(token, scope, publicKeyFromSeed(this.settings.signingKey));
    if (!valid) throw new FieldError('relay_not_verified', 'The server could not verify who made this handover, so it was not taken from the hub. It is also saved on the phone that made it: ask that staff member to connect their phone to the internet and send it.');
    const author = await withTx(ctx, async (tx) => (await sql<{ replaced: boolean; revoked: boolean; deactivated: boolean; assigned: boolean; pulled_at: Date | null }>`
      select replaced, app.device_blocked(${deviceId}::uuid) as revoked, deactivated, assigned, pulled_at from app.field_relay_author(${item.distributionId}::uuid, ${hubDevice}::uuid, ${staffId}::uuid, ${deviceId}::uuid, ${packageId}::uuid)`.execute(tx)).rows[0]);
    if (!author) throw new FieldError('hub_not_registered', 'This phone was never registered as the hub of this distribution, so it cannot send the handovers of other staff. Ask them to connect their own phones to the internet and send them.');
    const at = Date.parse(deviceTime);
    const inTime = at >= valid.issued - CLOCK_SLACK_MS && at < valid.expires && at <= Date.now() + CLOCK_SLACK_MS;
    return {
      staffUserId: staffId, deviceId,
      review: !inTime || !d.mayRecord || author.replaced || author.revoked || author.deactivated || !author.assigned || !await this.perms.can(staffId, d.countryId, 'distributions'),
      // on the staff when the list was downloaded, which is what a held-zakat distribution asks of whoever records
      source: { ...d, pulledAt: author.pulled_at, lead: true },
    };
  }

  /**
   * What the sender may do in the distribution's country, and what the phone last knew. Null when the distribution is not in the
   * sender's countries and this phone never downloaded it for them.
   */
  private async facts(sender: RequestCtx, cache: Map<string, DistFacts | null>, deviceId: string, distributionId: string): Promise<DistFacts | null> {
    if (cache.has(distributionId)) return cache.get(distributionId)!;
    const downloaded = await withTx(sender, async (tx) => (await sql<{ country: string | null }>`select app.field_download_country(${distributionId}::uuid, ${deviceId}::uuid) as country`.execute(tx)).rows[0]!.country);
    const ctx = downloaded && !sender.countryIds.includes(downloaded) ? { ...sender, countryIds: [...sender.countryIds, downloaded] } : sender;
    const row = await withTx(ctx, async (tx) => (await sql<{ country_id: string; code: string; settings: Record<string, unknown>; locked: boolean; pulled: Date | null }>`
      select d.country_id, c.code, c.settings, c.locked_at is not null as locked,
             (select coalesce(p.last_pulled_at, p.generated_at) from field_packages p
               where p.distribution_id = d.id and p.device_id = ${deviceId}::uuid order by p.generated_at desc limit 1) as pulled
      from distributions d join countries c on c.id = d.country_id where d.id = ${distributionId}::uuid`.execute(tx)).rows[0]);
    const facts: DistFacts | null = row
      ? {
        ctx, countryId: row.country_id, locked: row.locked, hubRequired: fieldPolicy(row.code, row.settings).hubRequired, pulledAt: row.pulled,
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
