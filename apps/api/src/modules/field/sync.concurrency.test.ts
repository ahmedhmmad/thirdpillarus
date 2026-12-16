import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness } from '../../../test/harness';

type H = Awaited<ReturnType<typeof startHarness>>;
const VERSION = '1.0.0';

/** Parallel sends of the same handover, of the same batch, and of two phones' handovers for one family. */
describe('field sync under concurrency', () => {
  let h: H;
  let gz: string, today: string, programId: string, locationId: string;
  let n = 0;
  const deviceId = () => `00000000-0000-4000-8000-${String(++n + 0x7000).toString(16).padStart(12, '0')}`;

  const phone = async () => {
    const u = await h.newUser([[gz, 'case_worker']]);
    const device = deviceId();
    const token = await h.loginField(u, device);
    const set = (r: ReturnType<typeof h.withOrigin>) => r.set('Authorization', `Bearer ${token}`).set('X-Device-Id', device).set('X-App-Version', VERSION).set('x-country-id', gz);
    expect((await set(h.withOrigin(h.http().post('/api/field/devices'))).send({ deviceId: device, platform: 'android', model: 'Pixel', osVersion: '14', appVersion: VERSION })).status).toBe(201);
    return { u, device, post: (p: string, b: object = {}) => set(h.withOrigin(h.http().post(p))).send(b) };
  };
  type Phone = Awaited<ReturnType<typeof phone>>;

  async function family() {
    const d = (await h.admin<{ id: string }>(`insert into distributions (country_id, ref_code, program_id, title, status, date, location_id, fund_rule, funding_source, unit, currency)
      values ($1,$2,$3,'Cash','pending',$4::date,$5,'zakat_and_sadaqah','pool','household','ILS') returning id`, [gz, `SC-${randomUUID().slice(0, 8)}`, programId, today, locationId]))[0]!.id;
    await h.admin(`insert into distribution_items (distribution_id, kind, amount_minor) values ($1,'cash',10000), ($1,'food_parcel',3000)`, [d]);
    const hh = (await h.admin<{ id: string }>(`insert into households (country_id, status, family_type, intake_source, preferred_language, ref_code) values ($1,'active','single_mother','staff','ar',$2) returning id`, [gz, `HH-${randomUUID().slice(0, 8)}`]))[0]!.id;
    const head = (await h.admin<{ id: string }>(`insert into persons (country_id, household_id, role_in_household, name_en) values ($1,$2,'head','Head') returning id`, [gz, hh]))[0]!.id;
    await h.admin(`insert into distribution_recipients (country_id, distribution_id, household_id) values ($1,$2,$3)`, [gz, d, hh]);
    await h.admin(`update distributions set status = 'scheduled', recipients_total = 1 where id = $1`, [d]);
    const rec = (await h.admin<{ id: string }>(`select id from distribution_recipients where distribution_id = $1`, [d]))[0]!.id;
    return { d, rec, head };
  }
  const item = (p: Phone, f: Awaited<ReturnType<typeof family>>, id = randomUUID()) => ({
    type: 'collection', distributionId: f.d,
    collection: { id, recipientId: f.rec, method: 'manual', mode: 'offline', deviceTime: new Date().toISOString(), collectedByPersonId: f.head, identityChecked: true, receipt: 'paper', deviceId: p.device },
  });
  const send = (p: Phone, items: object[], batchId = randomUUID()) => p.post('/api/field/sync', { batchId, deviceId: p.device, items });
  const count = async (f: Awaited<ReturnType<typeof family>>) => ({
    collections: Number((await h.admin<{ c: string }>(`select count(*) c from collection_events where distribution_id = $1`, [f.d]))[0]!.c),
    accepted: Number((await h.admin<{ c: string }>(`select count(*) c from collection_events where distribution_id = $1 and not duplicate`, [f.d]))[0]!.c),
    events: Number((await h.admin<{ c: string }>(`select count(*) c from assistance_events where distribution_id = $1`, [f.d]))[0]!.c),
    collected: (await h.admin<{ n: number }>(`select recipients_collected as n from distributions where id = $1`, [f.d]))[0]!.n,
  });

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    today = (await h.admin<{ d: string }>(`select to_char((now() at time zone 'Asia/Gaza')::date, 'YYYY-MM-DD') as d`))[0]!.d;
    programId = (await h.admin<{ id: string }>(`insert into programs (code, name_ar, name_en, one_off) values ($1,'برنامج','Program',true) returning id`, [`P-${randomUUID().slice(0, 8)}`]))[0]!.id;
    await h.admin(`insert into program_countries (program_id, country_id) values ($1,$2)`, [programId, gz]);
    locationId = (await h.admin<{ id: string }>(`insert into locations (country_id, name, address, map_url) values ($1,'Hall','Main St','https://maps.google.com/?q=1,2') returning id`, [gz]))[0]!.id;
  }, 120_000);
  afterAll(() => h?.stop());

  it('the same batch sent four times at once applies once and every send is answered with the same result', async () => {
    const p = await phone();
    const f = await family();
    const i = item(p, f);
    const batch = randomUUID();
    const rs = await Promise.all([1, 2, 3, 4].map(() => send(p, [i], batch)));
    expect(rs.map((r) => r.status)).toEqual([201, 201, 201, 201]);
    expect(await count(f)).toEqual({ collections: 1, accepted: 1, events: 2, collected: 1 });
    expect(new Set(rs.map((r) => JSON.stringify(r.body))).size).toBe(1);
    expect(rs[0]!.body.items[0].status).toBe('accepted');
    expect((await h.admin<{ c: string }>(`select count(*) c from sync_batches where id = $1`, [batch]))[0]!.c).toBe('1');
  });

  it('the same handover in four different batches at once: one accepted, the rest replays, one set of events', async () => {
    const p = await phone();
    const f = await family();
    const i = item(p, f);
    const rs = await Promise.all([1, 2, 3, 4].map(() => send(p, [i])));
    const statuses = rs.map((r) => r.body.items[0].status).sort();
    expect(statuses).toEqual(['accepted', 'replay', 'replay', 'replay']);
    expect(await count(f)).toEqual({ collections: 1, accepted: 1, events: 2, collected: 1 });
  });

  it('two phones sending a handover for the same family at once: one accepted and one duplicate, nothing lost, nothing counted twice', async () => {
    const a = await phone();
    const b = await phone();
    const f = await family();
    const rs = await Promise.all([send(a, [item(a, f)]), send(b, [item(b, f)])]);
    expect(rs.map((r) => r.body.items[0].status).sort()).toEqual(['accepted', 'duplicate']);
    expect(await count(f)).toEqual({ collections: 2, accepted: 1, events: 4, collected: 1 });
    expect((await h.admin<{ c: boolean }>(`select collected_twice c from households where id = (select household_id from distribution_recipients where id = $1)`, [f.rec]))[0]!.c).toBe(true);
  });
});
