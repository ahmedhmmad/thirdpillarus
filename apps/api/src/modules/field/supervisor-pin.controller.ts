import { Body, Controller, Get, Header, Headers, HttpCode, NotFoundException, Param, Post, Req, UseGuards } from '@nestjs/common';
import { hex64Schema, uuidSchema } from '@bms/shared';
import { randomBytes, randomInt, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { sql, type Kysely } from 'kysely';
import { z } from 'zod';
import type { DB } from '../../platform/db';
import { pgCode } from '../../platform/errors';
import { Permission } from '../../platform/permission';
import { withTx, type RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { FieldClientGuard, type FieldRequest } from './field-client.guard';
import { FieldError } from './field.errors';
import { field } from './field.openapi';

const derive = promisify(scrypt);
const id = new ZodPipe(uuidSchema);
const issue = z.object({ replace: z.boolean().optional() }).strict();
const enrollment = z.object({ supervisorId: uuidSchema, pin: z.string().regex(/^[0-9]{6}$/) });
const release = z.object({ fingerprint: hex64Schema }).strict();
const takeover = enrollment.extend({
  fingerprint: hex64Schema,
  /** The hub this phone believes it replaces. Without it the current one is meant, whichever it is. */
  previous: hex64Schema.optional(),
  /** The hub phone is dead, lost or out of reach, and why nobody can release it there. */
  lost: z.object({ reason: z.string().trim().min(3).max(500) }).strict().optional(),
}).strict();
type Phone = FieldRequest & { ctx: RequestCtx };

/** Wrong tries of one PIN: on one phone, and over all phones of the distribution (the checks of 0100). */
const TRIES_PER_PHONE = 5;
const TRIES_IN_ALL = 15;

const REFUSALS = {
  pin_denied: 'The PIN is not right for this supervisor and distribution, so nothing was approved. Ask the supervisor to enter it again. Five wrong tries lock it on this phone.',
  pin_locked: 'Five wrong tries locked this supervisor\'s PIN on this phone. The supervisor can replace their PIN while online, or another assigned supervisor can approve instead.',
  pin_locked_everywhere: 'This supervisor\'s PIN was entered wrongly 15 times, so it is locked on every phone for this distribution. The supervisor must replace it while online, or another assigned supervisor can approve instead.',
  pin_missing: 'This supervisor has no PIN enrolled on this phone for this distribution. The supervisor issues their PIN and enrolls it on this phone while online.',
  hub_registration_denied: 'This phone cannot be the hub. The hub is the registered Android phone of a Country Manager who is on the staff list of this distribution.',
  hub_in_use: 'Another phone is still the hub of this distribution. Ask its host to release it there. If that phone is lost or broken, say so and give the reason; an enrolled supervisor then approves the transfer with their PIN.',
  hub_changed: 'The hub of this distribution is not the one named in this phone\'s list. Download the list again, check which phone is the hub, then try again.',
  hub_certificate_used: 'This phone was already the hub of this distribution and gave it up, so it cannot be the hub again. Another Country Manager on the staff list can take over with their Android phone.',
} as const;
type Refusal = keyof typeof REFUSALS;
const refuse = (code: Refusal) => new FieldError(code, REFUSALS[code]);

/** A PIN and a hub belong to one phone, so the session must have been opened on the phone that asks: a header alone proves nothing. */
function phoneOf(req: Phone): string {
  const device = req.device!.id;
  if (!req.bearer || req.sessionDeviceId !== device) throw new FieldError('device_not_registered', 'This sign-in was made on another phone. Sign in on this phone while it is online, then try again.');
  return device;
}

const caller = { 403: 'device_not_registered, device_revoked, permission_denied; field_not_assigned, supervisor_not_allowed', 404: 'distribution_not_found', 410: 'device_wipe', 426: 'app_update_required' };

@Controller('api/field/distributions/:distributionId/supervisor-pin')
@UseGuards(FieldClientGuard)
export class SupervisorPinController {
  /** Refuses with the true cause: the distribution is unknown or over, the caller is not on its staff, or this person may not approve there. */
  private async assertSupervisor(ctx: RequestCtx, country: string, dist: string, supervisor: string): Promise<void> {
    const d = await withTx(ctx, async (tx) => (await sql<{ open: boolean; assigned: boolean; supervisor: boolean }>`
      select d.status in ('pending','scheduled') and coalesce(d.late_until, d.date) >= (now() at time zone c.time_zone)::date as open,
             exists (select 1 from distribution_staff a where a.distribution_id = d.id and a.user_id = ${ctx.userId}::uuid) as assigned,
             app.field_supervisor(d.id, ${supervisor}::uuid) as supervisor
      from distributions d join countries c on c.id = d.country_id
      where d.id = ${dist}::uuid and d.country_id = ${country}::uuid`.execute(tx)).rows[0]);
    if (!d) throw new NotFoundException({ error: 'distribution_not_found', message: 'This distribution does not exist in this country. Reload the list; it may belong to another country.' });
    if (!d.open) throw new FieldError('field_distribution_over', 'This distribution is closed, cancelled or past its last day, so its hub and supervisor PINs can no longer be changed. Ask a Country Manager to reopen it or give it a later last day.');
    if (!d.assigned) throw new FieldError('field_not_assigned', 'You are not on the staff list of this distribution, so you cannot set up its hub or a supervisor PIN. Ask a Country Manager to add you.');
    if (!d.supervisor) throw new FieldError('supervisor_not_allowed', 'This person cannot approve at this distribution: a supervisor is on its staff list, has an open account, and holds the distributions and approve_overrides permissions. Choose another supervisor, or ask a Country Manager to check the staff list.');
  }

  /**
   * Checks a PIN typed on a phone and counts a wrong one, for this phone and over all phones. The row of the PIN is locked first, so
   * tries made at the same moment are judged one after the other and cannot pass the limits. A refusal is returned, not thrown: the
   * caller's transaction must commit the count.
   */
  private async tryPin(tx: Kysely<DB>, country: string, dist: string, device: string, t: { supervisorId: string; pin: string }, enroll: boolean): Promise<Refusal | 'ok' | 'enrolled'> {
    const key = sql`distribution_id = ${dist}::uuid and supervisor_id = ${t.supervisorId}::uuid and country_id = ${country}::uuid`;
    const issued = (await sql<{ salt: Buffer; verifier: Buffer; failures: number }>`select salt, verifier, failures from field_supervisor_pins where ${key} for update`.execute(tx)).rows[0];
    if (!issued) return 'pin_missing';
    if (enroll) {
      await sql`insert into field_pin_enrollments (country_id, distribution_id, supervisor_id, device_id)
        values (${country}::uuid, ${dist}::uuid, ${t.supervisorId}::uuid, ${device}::uuid) on conflict do nothing`.execute(tx);
    }
    const phone = (await sql<{ failures: number; enrolled: boolean }>`select failures, enrolled_at is not null as enrolled from field_pin_enrollments
      where ${key} and device_id = ${device}::uuid for update`.execute(tx)).rows[0];
    if (!phone || (!enroll && !phone.enrolled)) return 'pin_missing';
    if (issued.failures >= TRIES_IN_ALL) return 'pin_locked_everywhere';
    if (phone.failures >= TRIES_PER_PHONE) return 'pin_locked';
    if (!timingSafeEqual(await derive(t.pin, issued.salt, 32) as Buffer, issued.verifier)) {
      await sql`update field_supervisor_pins set failures = failures + 1 where ${key}`.execute(tx);
      await sql`update field_pin_enrollments set failures = failures + 1 where ${key} and device_id = ${device}::uuid`.execute(tx);
      return issued.failures + 1 >= TRIES_IN_ALL ? 'pin_locked_everywhere' : phone.failures + 1 >= TRIES_PER_PHONE ? 'pin_locked' : 'pin_denied';
    }
    await sql`update field_pin_enrollments set failures = 0, enrolled_at = coalesce(enrolled_at, now()) where ${key} and device_id = ${device}::uuid`.execute(tx);
    return phone.enrolled ? 'ok' : 'enrolled';
  }

  @Get() @Permission('distributions', 'country') @Header('Cache-Control', 'no-store')
  @field({ implemented: true, ok: z.object({ items: z.array(z.object({ id: uuidSchema, name: z.string() })) }), refusals: { 403: 'device_not_registered, device_revoked', 410: 'device_wipe', 426: 'app_update_required' } })
  async list(@Param('distributionId', id) dist: string, @Headers('x-country-id') c: string, @Req() req: Phone) {
    const items = await withTx(req.ctx, async (tx) => (await sql<{ id: string; name: string }>`
      select u.id, u.name_en as name from field_supervisor_pins p join users u on u.id = p.supervisor_id
      where p.distribution_id = ${dist}::uuid and p.country_id = ${c.toLowerCase()}::uuid and app.field_supervisor(p.distribution_id, p.supervisor_id)
      order by u.name_en, u.id`.execute(tx)).rows);
    return { items };
  }

  /** Makes the caller's own PIN and shows it once. `replace` makes a new one, after which every phone must enroll it. */
  @Post() @Permission('approve_overrides', 'country') @Header('Cache-Control', 'no-store')
  @field({ implemented: true, status: 201, body: issue, ok: z.object({ pin: z.string() }), refusals: { ...caller, 409: 'pin_issued, field_distribution_over' } })
  async issue(@Param('distributionId', id) dist: string, @Headers('x-country-id') c: string, @Req() req: Phone,
    @Body(new ZodPipe(issue.optional())) body: z.output<typeof issue> | undefined) {
    const country = c.toLowerCase();
    phoneOf(req);
    await this.assertSupervisor(req.ctx, country, dist, req.ctx.userId);
    const pin = String(randomInt(1_000_000)).padStart(6, '0');
    const salt = randomBytes(32);
    const verifier = await derive(pin, salt, 32) as Buffer;
    await withTx(req.ctx, async (tx) => {
      const replaced = body?.replace === true
        && (await sql<{ ok: boolean }>`select app.replace_field_pin(${dist}::uuid, ${salt}, ${verifier}) as ok`.execute(tx)).rows[0]!.ok;
      if (!replaced) {
        const made = await sql`insert into field_supervisor_pins (country_id, distribution_id, supervisor_id, salt, verifier)
          values (${country}::uuid, ${dist}::uuid, ${req.ctx.userId}::uuid, ${salt}, ${verifier}) on conflict do nothing returning distribution_id`.execute(tx);
        if (!made.rows.length) throw new FieldError('pin_issued', 'You already have a PIN for this distribution, and it cannot be shown again. Use it, or replace it if you do not know it: every phone must then enroll the new PIN.');
      }
      await sql`select app.audit_business(${replaced ? 'field_pin_replaced' : 'field_pin_issued'}, ${replaced ? 'Supervisor replaced their distribution PIN' : 'Distribution supervisor PIN issued'},
        jsonb_build_object('countryId', ${country}::uuid, 'distributionId', ${dist}::uuid, 'supervisorId', ${req.ctx.userId}::uuid))`.execute(tx);
    });
    return { pin };
  }

  /** The host hands its hub back. Sent again after a lost answer it changes nothing. */
  @Post('release') @HttpCode(200) @Permission('approve_overrides', 'country')
  @field({ implemented: true, body: release, ok: z.object({ ok: z.literal(true) }), refusals: { ...caller, 409: 'hub_changed, field_distribution_over' } })
  async releaseHub(@Param('distributionId', id) dist: string, @Headers('x-country-id') c: string, @Req() req: Phone,
    @Body(new ZodPipe(release)) body: z.output<typeof release>): Promise<{ ok: true }> {
    const country = c.toLowerCase();
    const device = phoneOf(req);
    await this.assertSupervisor(req.ctx, country, dist, req.ctx.userId);
    await withTx(req.ctx, async (tx) => {
      const hub = (await sql<{ id: string }>`select id from field_hubs where distribution_id = ${dist}::uuid and country_id = ${country}::uuid
        and device_id = ${device}::uuid and user_id = ${req.ctx.userId}::uuid and fingerprint = ${body.fingerprint}`.execute(tx)).rows[0];
      if (!hub) throw refuse('hub_changed');
      const released = await sql`update field_hubs set released_at = now() where id = ${hub.id}::uuid and released_at is null and replaced_at is null returning id`.execute(tx);
      if (!released.rows.length) return;
      await sql`select app.audit_business('field_hub_release', 'Distribution hub released',
        jsonb_build_object('countryId', ${country}::uuid, 'distributionId', ${dist}::uuid, 'deviceId', ${device}::uuid))`.execute(tx);
    });
    return { ok: true };
  }

  /**
   * This phone becomes the hub instead of the current one, approved by the PIN of a supervisor enrolled on this phone (who may be the
   * caller). A hub that is still in use needs `lost` with its reason; one that stopped or can no longer host does not. The old
   * registration stays as history, so what the old phone still holds is accepted later.
   */
  @Post('takeover') @HttpCode(200) @Permission('approve_overrides', 'country') @Header('Cache-Control', 'no-store')
  @field({
    implemented: true, body: takeover, ok: z.object({ ok: z.literal(true) }),
    refusals: { ...caller, 403: `${caller[403]}, hub_registration_denied, pin_denied`, 409: 'hub_in_use, hub_changed, hub_certificate_used, pin_missing, field_distribution_over', 423: 'pin_locked, pin_locked_everywhere' },
  })
  async replaceHub(@Param('distributionId', id) dist: string, @Headers('x-country-id') c: string, @Req() req: Phone,
    @Body(new ZodPipe(takeover)) body: z.output<typeof takeover>): Promise<{ ok: true }> {
    const country = c.toLowerCase();
    const device = phoneOf(req);
    const { previous, fingerprint, lost, supervisorId } = body;
    await this.assertSupervisor(req.ctx, country, dist, req.ctx.userId);
    await this.assertSupervisor(req.ctx, country, dist, supervisorId);
    const refusal = await withTx(req.ctx, async (tx): Promise<Refusal | null> => {
      const hub = (await sql<{ id: string; device_id: string; fingerprint: string; replaceable: boolean }>`
        select h.id, h.device_id, h.fingerprint, app.field_hub_replaceable(h.distribution_id) as replaceable from field_hubs h
        where h.distribution_id = ${dist}::uuid and h.country_id = ${country}::uuid and h.replaced_at is null for update`.execute(tx)).rows[0];
      if (hub && hub.device_id === device && hub.fingerprint === fingerprint && !hub.replaceable) return null; // done before, its answer was lost
      if (!hub || (previous !== undefined && hub.fingerprint !== previous)) return 'hub_changed';
      if (!hub.replaceable && !lost) return 'hub_in_use';
      const android = (await sql`select 1 from devices where id = ${device}::uuid and user_id = ${req.ctx.userId}::uuid and platform = 'android'`.execute(tx)).rows.length > 0;
      if (!android) return 'hub_registration_denied';
      const pin = await this.tryPin(tx, country, dist, device, body, false);
      if (pin !== 'ok' && pin !== 'enrolled') return pin;
      await sql`update field_hubs set replaced_at = now(), replaced_by_supervisor = ${supervisorId}::uuid, replaced_reason = ${lost?.reason ?? null} where id = ${hub.id}::uuid`.execute(tx);
      try {
        await sql`insert into field_hubs (distribution_id, country_id, device_id, fingerprint)
          values (${dist}::uuid, ${country}::uuid, ${device}::uuid, ${fingerprint})`.execute(tx);
      } catch (e) {
        if (pgCode(e) === '23505') throw refuse('hub_certificate_used');
        throw e;
      }
      await sql`select app.audit_business('field_hub_takeover', ${lost?.reason ?? 'Supervisor approved distribution hub transfer'},
        jsonb_build_object('countryId', ${country}::uuid, 'distributionId', ${dist}::uuid, 'supervisorId', ${supervisorId}::uuid,
          'previousDeviceId', ${hub.device_id}::uuid, 'deviceId', ${device}::uuid, 'lost', ${lost !== undefined}::boolean))`.execute(tx);
      return null;
    });
    if (refusal) throw refuse(refusal);
    return { ok: true };
  }

  /** A phone enrolls a supervisor's PIN. With the right PIN it always succeeds, also again on the same phone (its answer may have been lost). */
  @Post('enroll') @HttpCode(200) @Permission('distributions', 'country') @Header('Cache-Control', 'no-store')
  @field({
    implemented: true, body: enrollment, ok: z.object({ supervisorId: uuidSchema }),
    refusals: { ...caller, 403: `${caller[403]}, pin_denied`, 409: 'pin_missing, field_distribution_over', 423: 'pin_locked, pin_locked_everywhere' },
  })
  async enroll(@Param('distributionId', id) dist: string, @Headers('x-country-id') c: string, @Req() req: Phone,
    @Body(new ZodPipe(enrollment)) body: z.output<typeof enrollment>) {
    const country = c.toLowerCase();
    const device = phoneOf(req);
    const { supervisorId } = body;
    await this.assertSupervisor(req.ctx, country, dist, supervisorId);
    const outcome = await withTx(req.ctx, async (tx) => {
      const r = await this.tryPin(tx, country, dist, device, body, true);
      if (r === 'enrolled') {
        await sql`select app.audit_business('field_pin_enrolled', 'Distribution supervisor authorized this phone',
          jsonb_build_object('countryId', ${country}::uuid, 'distributionId', ${dist}::uuid, 'supervisorId', ${supervisorId}::uuid, 'deviceId', ${device}::uuid))`.execute(tx);
      }
      return r;
    });
    if (outcome !== 'ok' && outcome !== 'enrolled') throw refuse(outcome);
    return { supervisorId };
  }
}
