import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startHarness, type Session } from '../../../test/harness';
import { findUnguardedRoutes, listRoutes } from '../../platform/routes';
import { FamiliesModule } from '../families/families.module';
import { OutboxService } from './outbox.service';

type H = Awaited<ReturnType<typeof startHarness>>;
const NOW = new Date('2026-12-17T10:00:00Z'); // 12:00 in Gaza

/** Staff free-text replies inside the 24-hour window (Phase 4c, Task 7). */
describe('staff replies', () => {
  let h: H;
  let gz: string;
  let svc: OutboxService;
  let worker: Session;
  let n = 0;
  let sid = 0;
  const inGz = <T extends { set(k: string, v: string): T }>(r: T) => r.set('x-country-id', gz);
  const post = (hh: string, body: object, s: Session = worker) => inGz(h.post(`/api/households/${hh}/replies`, s, body)).set('Idempotency-Key', randomUUID());

  /** A household whose head has a number and wrote from it `agoMin` minutes before NOW on `channel`. */
  const family = async (o: { agoMin?: number; channel?: 'whatsapp' | 'sms' } = {}) => {
    const hh = (await h.admin<{ id: string }>(`insert into households (country_id, status, intake_source, preferred_language) values ($1,'active','staff','ar') returning id`, [gz]))[0]!.id;
    const head = (await h.admin<{ id: string }>(`insert into persons (country_id, household_id, role_in_household, name_en, dob, gender) values ($1,$2,'head','Head','1985-01-01','female') returning id`, [gz, hh]))[0]!.id;
    const e164 = `+97056${String(++n).padStart(7, '0')}`;
    const phone = (await h.admin<{ id: string }>(`insert into phone_numbers (e164) values ($1) returning id`, [e164]))[0]!.id;
    await h.admin(`insert into person_contacts (country_id, person_id, phone_number_id, contact_role) values ($1,$2,$3,'own')`, [gz, head, phone]);
    const inbound = (await h.admin<{ id: string }>(`insert into inbound_messages (sid, country_id, channel, from_e164, body, household_id, person_id, received_at)
      values ($1,$2,$3,$4,'When is the distribution?',$5,$6,$7) returning id::text`, [`SMrs${++sid}`, gz, o.channel ?? 'whatsapp', e164, hh, head, new Date(NOW.getTime() - (o.agoMin ?? 60) * 60_000)]))[0]!.id;
    return { hh, head, e164, phone, inbound };
  };
  const row = async (id: string) => (await h.admin<Record<string, any>>(`select * from outbox_messages where id = $1`, [id]))[0]!; // eslint-disable-line @typescript-eslint/no-explicit-any
  const jobs = async (id: string) => Number((await h.admin<{ c: string }>(`select count(*) c from pgboss.job where name = 'send-household-message' and data->>'outboxId' = $1`, [id]))[0]!.c);

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    // the instance the households routes use (the families module provides its own)
    svc = h.app.select(FamiliesModule).get(OutboxService, { strict: true });
    worker = await h.login(await h.newUser([[gz, 'case_worker']]));
  });
  afterAll(() => h?.stop());
  beforeEach(async () => {
    svc.now = () => NOW;
    await h.admin(`update messaging_config set global_paused = false where id = 1`);
    await h.admin(`update countries set settings = settings - 'quietStart' - 'quietEnd' || '{"messagingPaused": false}'::jsonb where id = $1`, [gz]);
  });

  it('the route is guarded', () => {
    const routes = listRoutes(h.app);
    expect(findUnguardedRoutes(routes)).toEqual([]);
    expect(routes.find((r) => r.path.endsWith('api/households/:id/replies'))).toMatchObject({ hasPermission: true });
  });

  it('View Only may read the thread but not answer; a Case Worker, a Country Manager and a System Admin may', async () => {
    const f = await family();
    const rows = () => h.admin(`select id from outbox_messages where household_id = $1`, [f.hh]);
    const viewer = await h.login(await h.newUser([[gz, 'view_only']]));
    await inGz(h.get(`/api/households/${f.hh}/thread`, viewer)).expect(200);
    const r = await post(f.hh, { inboundId: f.inbound, body: 'Hello' }, viewer).expect(403);
    expect(r.body).toMatchObject({ error: 'permission_denied', missingPermission: 'records_edit', params: { needsRole: 'country_manager, case_worker' } });
    expect(await rows()).toHaveLength(0);
    // an open reply takes one row per different text
    for (const role of ['case_worker', 'country_manager', 'system_admin']) {
      await post(f.hh, { inboundId: f.inbound, body: `Hello from ${role}` }, await h.login(await h.newUser([[gz, role]]))).expect(201);
    }
    expect(await rows()).toHaveLength(3);
  });

  it('someone who may edit records but not open beneficiaries may not answer', async () => {
    const f = await family();
    const u = await h.newUser([[gz, 'case_worker']]);
    await h.admin(`insert into user_permission_overrides (user_id, country_id, permission, effect) values ($1,$2,'beneficiaries','revoke')`, [u.id, gz]);
    const r = await post(f.hh, { inboundId: f.inbound, body: 'Hello' }, await h.login(u)).expect(403);
    expect(r.body).toMatchObject({ error: 'permission_denied', missingPermission: 'beneficiaries' });
    expect(await h.admin(`select id from outbox_messages where household_id = $1`, [f.hh])).toHaveLength(0);
  });

  it('within 24 hours: one free-text row to the number and channel of the reply, queued now, audited without its text', async () => {
    const f = await family({ channel: 'sms' });
    const r = await post(f.hh, { inboundId: `i:${f.inbound.padStart(19, '0')}`, body: 'Sunday at 10' }).expect(201);
    expect(r.body).toEqual({ outboxId: expect.any(String), quietHoursWarning: false, segments: 1 });
    expect(await row(r.body.outboxId)).toMatchObject({
      template: 'free_text', purpose: null, channel: 'sms', phone_number_id: f.phone, household_id: f.hh, person_id: f.head, body: 'Sunday at 10', status: 'queued', hold_reason: null, not_before: null,
    });
    expect(await jobs(r.body.outboxId)).toBe(1);
    const audit = await h.admin<{ context: Record<string, unknown> }>(`select context from audit_log where action = 'reply_sent' and context->>'outboxId' = $1`, [r.body.outboxId]);
    expect(audit).toEqual([{ context: expect.objectContaining({ outboxId: r.body.outboxId, length: 12 }) }]);
    expect(JSON.stringify(audit)).not.toContain('Sunday');
    // the thread shows it as a staff reply
    const t = await inGz(h.get(`/api/households/${f.hh}/thread`, worker)).expect(200);
    expect(t.body.items[0]).toMatchObject({ id: `o:${r.body.outboxId}`, direction: 'out', purpose: null, freeText: true });
  });

  it('the same text to the same reply twice (a double click) queues one row; another text queues another', async () => {
    const f = await family();
    const body = { inboundId: `i:${f.inbound.padStart(19, '0')}`, body: 'Sunday at 10' };
    const a = await post(f.hh, body).expect(201);
    const b = await post(f.hh, body).expect(201);
    expect(b.body.outboxId).toBe(a.body.outboxId);
    expect(await h.admin(`select id from outbox_messages where household_id = $1 and template = 'free_text'`, [f.hh])).toHaveLength(1);
    expect(await jobs(a.body.outboxId)).toBe(1);
    const c = await post(f.hh, { ...body, body: 'Sunday at 11' }).expect(201);
    expect(c.body.outboxId).not.toBe(a.body.outboxId);
  });

  it('at 24 h + 1 min: 422 reply_window_closed', async () => {
    const f = await family({ agoMin: 24 * 60 + 1 });
    const r = await post(f.hh, { inboundId: f.inbound, body: 'Hello' }).expect(422);
    expect(r.body).toMatchObject({ error: 'reply_window_closed' });
  });

  it('a number that replied STOP: 422 number_opted_out', async () => {
    const f = await family();
    await h.admin(`insert into messaging_consents (country_id, person_id, phone_number_id, status, purposes, channels, source) values ($1,$2,$3,'withdrawn','{application_updates}','{whatsapp,sms}','stop_reply')`, [gz, f.head, f.phone]);
    expect((await post(f.hh, { inboundId: f.inbound, body: 'Hello' }).expect(422)).body).toMatchObject({ error: 'number_opted_out' });
  });

  it('21:00-07:00: quietHoursWarning, and it is sent at once', async () => {
    svc.now = () => new Date('2026-12-17T20:30:00Z'); // 22:30 in Gaza
    const f = await family({ agoMin: -10 * 60 + 30 }); // wrote 30 min before 22:30
    const r = await post(f.hh, { inboundId: f.inbound, body: 'Hello' }).expect(201);
    expect(r.body.quietHoursWarning).toBe(true);
    expect(await row(r.body.outboxId)).toMatchObject({ not_before: null, hold_reason: null });
    expect(await jobs(r.body.outboxId)).toBe(1);
    // the profile tells the page it is quiet hours now
    expect((await inGz(h.get(`/api/households/${f.hh}/reach`, worker)).expect(200)).body.quietHoursNow).toBe(true);
  });

  it('700 Arabic characters on SMS are 11 segments', async () => {
    const f = await family({ channel: 'sms' });
    const r = await post(f.hh, { inboundId: f.inbound, body: 'ب'.repeat(700) }).expect(201);
    expect(r.body.segments).toBe(11);
  });

  it('a global pause holds it like any message; it is not sent until the pause lifts', async () => {
    await h.admin(`update messaging_config set global_paused = true where id = 1`);
    const f = await family();
    const r = await post(f.hh, { inboundId: f.inbound, body: 'Hello' }).expect(201);
    expect(await row(r.body.outboxId)).toMatchObject({ status: 'queued', hold_reason: 'paused' });
    expect(await jobs(r.body.outboxId)).toBe(0);
  });

  it('a reply of another household answers 404; a body over 1000 characters 422', async () => {
    const a = await family();
    const b = await family();
    await post(a.hh, { inboundId: b.inbound, body: 'Hello' }).expect(404);
    await post(a.hh, { inboundId: a.inbound, body: 'x'.repeat(1001) }).expect(422);
  });

  it('a reply that failed at send time shows why on the thread', async () => {
    const f = await family();
    const r = await post(f.hh, { inboundId: f.inbound, body: 'Hello' }).expect(201);
    await h.admin(`update outbox_messages set status = 'failed', last_error = 'reply_window_closed' where id = $1`, [r.body.outboxId]);
    const t = await inGz(h.get(`/api/households/${f.hh}/thread`, worker)).expect(200);
    expect(t.body.items.find((i: { id: string }) => i.id === `o:${r.body.outboxId}`)).toMatchObject({ status: 'failed', suppressReason: 'reply_window_closed' });
  });
});
