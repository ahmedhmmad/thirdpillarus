import { Body, Controller, Get, Header, Headers, HttpCode, Inject, Param, Post, Req, UseGuards } from '@nestjs/common';
import { uuidSchema } from '@bms/shared';
import { randomBytes, randomInt, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { sql } from 'kysely';
import { z } from 'zod';
import { Permission } from '../../platform/permission';
import { withTx, type RequestCtx } from '../../platform/tx';
import { ZodPipe } from '../../platform/zod.pipe';
import { PermissionsService } from '../identity/permissions.service';
import { FieldClientGuard, type FieldRequest } from './field-client.guard';
import { FieldError } from './field.errors';

const derive = promisify(scrypt);
const id = new ZodPipe(uuidSchema);
const enrollment = z.object({ supervisorId: uuidSchema, pin: z.string().regex(/^[0-9]{6}$/) });
const fingerprint = z.string().regex(/^[0-9a-f]{64}$/);
const release = z.object({ fingerprint }).strict();
const takeover = enrollment.extend({ previous: fingerprint, fingerprint }).strict();
type Phone = FieldRequest & { ctx: RequestCtx };
const denied = () => new FieldError('pin_denied', 'Check the distribution assignment and ask the supervisor to verify the PIN.');

@Controller('api/field/distributions/:distributionId/supervisor-pin')
@UseGuards(FieldClientGuard)
export class SupervisorPinController {
  constructor(@Inject(PermissionsService) private readonly perms: PermissionsService) {}

  private async assigned(ctx: RequestCtx, country: string, dist: string, supervisor: string) {
    const assigned = await withTx(ctx, async (tx) => (await sql`
      select 1 from distributions d join countries c on c.id = d.country_id
      join distribution_staff s on s.distribution_id = d.id and s.user_id = ${supervisor}::uuid
      join users u on u.id = s.user_id and u.deactivated_at is null
      where d.id = ${dist}::uuid and d.country_id = ${country}::uuid and d.status in ('pending','scheduled')
        and coalesce(d.late_until, d.date) >= (now() at time zone c.time_zone)::date
        and exists (select 1 from distribution_staff a where a.distribution_id = d.id and a.user_id = ${ctx.userId}::uuid)
    `.execute(tx)).rows.length);
    if (!assigned || !await this.perms.can(supervisor, country, 'approve_overrides')) throw denied();
  }

  @Get() @Permission('distributions', 'country') @Header('Cache-Control', 'no-store')
  async list(@Param('distributionId', id) dist: string, @Headers('x-country-id') c: string, @Req() req: Phone) {
    const country = c.toLowerCase();
    const rows = await withTx(req.ctx, async (tx) => (await sql<{ id: string; name: string }>`
      select u.id, u.name_en as name from field_supervisor_pins p
      join users u on u.id = p.supervisor_id and u.deactivated_at is null
      join distribution_staff s on s.distribution_id = p.distribution_id and s.user_id = u.id
      where p.distribution_id = ${dist}::uuid and p.country_id = ${country}::uuid
      order by u.name_en,u.id`.execute(tx)).rows);
    const items = [];
    for (const row of rows) if (await this.perms.can(row.id, country, 'approve_overrides')) items.push(row);
    return { items };
  }

  @Post() @Permission('approve_overrides', 'country') @Header('Cache-Control', 'no-store')
  async issue(@Param('distributionId', id) dist: string, @Headers('x-country-id') c: string, @Req() req: Phone) {
    const country = c.toLowerCase();
    await this.assigned(req.ctx, country, dist, req.ctx.userId);
    const pin = String(randomInt(1_000_000)).padStart(6, '0');
    const salt = randomBytes(32);
    const verifier = await derive(pin, salt, 32) as Buffer;
    await withTx(req.ctx, async (tx) => {
      const result = await sql`insert into field_supervisor_pins(country_id,distribution_id,supervisor_id,salt,verifier)
        values (${country}::uuid,${dist}::uuid,${req.ctx.userId}::uuid,${salt},${verifier}) on conflict do nothing returning distribution_id`.execute(tx);
      if (!result.rows.length) throw new FieldError('pin_issued', 'This supervisor already has a PIN for the distribution.');
      await sql`select app.audit_business('field_pin_issued','Distribution supervisor PIN issued',jsonb_build_object('distributionId',${dist}::uuid))`.execute(tx);
    });
    return { pin };
  }

  @Post('release') @HttpCode(200) @Permission('approve_overrides', 'country')
  async releaseHub(@Param('distributionId', id) dist: string, @Headers('x-country-id') c: string, @Req() req: Phone,
    @Body(new ZodPipe(release)) body: z.output<typeof release>) {
    const country = c.toLowerCase();
    const device = req.device!.id;
    if (!req.bearer || req.sessionDeviceId !== device) throw denied();
    await this.assigned(req.ctx, country, dist, req.ctx.userId);
    await withTx(req.ctx, async tx => {
      const changed = await sql`update field_hubs set released_at = coalesce(released_at, now())
        where distribution_id = ${dist}::uuid and country_id = ${country}::uuid and device_id = ${device}::uuid
          and user_id = ${req.ctx.userId}::uuid and fingerprint = ${body.fingerprint}
        returning distribution_id`.execute(tx);
      if (!changed.rows.length) throw denied();
      await sql`select app.audit_business('field_hub_release','Distribution hub released',
        jsonb_build_object('distributionId',${dist}::uuid,'deviceId',${device}::uuid))`.execute(tx);
    });
    return { ok: true };
  }

  @Post('takeover') @HttpCode(200) @Permission('approve_overrides', 'country') @Header('Cache-Control','no-store')
  async replaceHub(@Param('distributionId', id) dist: string, @Headers('x-country-id') c: string, @Req() req: Phone,
    @Body(new ZodPipe(takeover)) body: z.output<typeof takeover>) {
    const country = c.toLowerCase();
    const device = req.device!.id;
    const { previous, fingerprint: next, supervisorId, pin } = body;
    if (!req.bearer || req.sessionDeviceId !== device || previous === next) throw denied();
    await this.assigned(req.ctx, country, dist, supervisorId);
    const outcome = await withTx(req.ctx, async tx => {
      const host = (await sql<{device_id: string}>`select device_id from field_hubs
        where distribution_id = ${dist}::uuid and country_id = ${country}::uuid and fingerprint = ${previous}
          and released_at is not null and device_id <> ${device}::uuid
          and exists (select 1 from devices where id = ${device}::uuid and user_id = ${req.ctx.userId}::uuid
            and platform = 'android' and revoked_at is null and wipe_requested_at is null)
        for update`.execute(tx)).rows[0];
      if (!host) return 'denied';
      const row = (await sql<{failures: number; salt: Buffer; verifier: Buffer}>`
        select e.failures, p.salt, p.verifier from field_pin_enrollments e
        join field_supervisor_pins p using (distribution_id, supervisor_id)
        where e.distribution_id = ${dist}::uuid and p.country_id = ${country}::uuid
          and e.supervisor_id = ${supervisorId}::uuid and e.device_id = ${device}::uuid and e.enrolled_at is not null
        for update of e`.execute(tx)).rows[0];
      if (!row) return 'denied';
      if (row.failures >= 5) return 'locked';
      const valid = timingSafeEqual(await derive(pin, row.salt, 32) as Buffer, row.verifier);
      await sql`update field_pin_enrollments set failures = ${valid ? 0 : row.failures + 1}
        where distribution_id = ${dist}::uuid and device_id = ${device}::uuid and supervisor_id = ${supervisorId}::uuid`.execute(tx);
      if (!valid) return row.failures === 4 ? 'locked' : 'denied';
      await sql`update field_hubs set user_id = ${req.ctx.userId}::uuid, device_id = ${device}::uuid,
        fingerprint = ${next}, registered_at = now(), released_at = null where distribution_id = ${dist}::uuid`.execute(tx);
      await sql`select app.audit_business('field_hub_takeover','Supervisor approved distribution hub transfer',
        jsonb_build_object('distributionId',${dist}::uuid,'supervisorId',${supervisorId}::uuid,
          'previousDeviceId',${host.device_id}::uuid,'deviceId',${device}::uuid))`.execute(tx);
      return 'ok';
    });
    if (outcome === 'locked') throw new FieldError('pin_locked', 'Five attempts failed on this phone.');
    if (outcome !== 'ok') throw denied();
    return { ok: true };
  }

  @Post('enroll') @HttpCode(200) @Permission('distributions','country') @Header('Cache-Control','no-store')
  async enroll(@Param('distributionId', id) dist: string, @Headers('x-country-id') c: string, @Req() req: Phone,
    @Body(new ZodPipe(enrollment)) body: z.output<typeof enrollment>) {
    const country = c.toLowerCase();
    const device = req.device!.id;
    const { supervisorId, pin } = body;
    await this.assigned(req.ctx, country, dist, supervisorId);
    // Return a result before throwing so the failure count commits on a wrong PIN.
    const outcome = await withTx(req.ctx, async (tx) => {
      const key = sql`distribution_id = ${dist}::uuid and supervisor_id = ${supervisorId}::uuid`;
      const verifier = (await sql<{salt: Buffer; verifier: Buffer}>`select salt, verifier from field_supervisor_pins
        where ${key} and country_id = ${country}::uuid`.execute(tx)).rows[0];
      if (!verifier) return 'denied';
      await sql`insert into field_pin_enrollments(distribution_id,supervisor_id,device_id)
        values (${dist}::uuid,${supervisorId}::uuid,${device}::uuid) on conflict do nothing`.execute(tx);
      const row = (await sql<{ failures: number; enrolled_at: Date | null }>`select failures,enrolled_at from field_pin_enrollments
        where ${key} and device_id = ${device}::uuid for update`.execute(tx)).rows[0];
      if (!row || row.failures >= 5) return 'locked';
      if (row.enrolled_at) return 'enrolled';
      if (!timingSafeEqual(await derive(pin, verifier.salt, 32) as Buffer, verifier.verifier)) {
        await sql`update field_pin_enrollments set failures = failures + 1 where ${key} and device_id = ${device}::uuid`.execute(tx);
        return row.failures === 4 ? 'locked' : 'denied';
      }
      await sql`update field_pin_enrollments set enrolled_at = now() where ${key} and device_id = ${device}::uuid`.execute(tx);
      await sql`select app.audit_business('field_pin_enrolled','Distribution supervisor authorized this phone',
        jsonb_build_object('distributionId',${dist}::uuid,'supervisorId',${supervisorId}::uuid,'deviceId',${device}::uuid))`.execute(tx);
      return 'ok';
    });
    if (outcome === 'locked') throw new FieldError('pin_locked', 'Five attempts failed on this phone.');
    if (outcome === 'enrolled') throw new FieldError('pin_issued', 'Already enrolled.');
    if (outcome !== 'ok') throw denied();
    return { supervisorId };
  }
}
