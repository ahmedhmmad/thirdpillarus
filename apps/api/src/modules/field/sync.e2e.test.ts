import 'reflect-metadata';
import { createHash, randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { SyncResultSchema } from '@bms/shared';
import { FIELD_CLIENT, startHarness } from '../../../test/harness';

type H = Awaited<ReturnType<typeof startHarness>>;
const VERSION = '1.0.0';

/** The sync of a phone's queue: offline handovers and scan denials (Phase 3c, Task 6). */
describe('field sync', () => {
  let h: H;
  let gz: string, today: string, programId: string, locationId: string, issuer: string;
  let n = 0;
  const deviceId = () => `00000000-0000-4000-8000-${(++n + 0x6000).toString(16).padStart(12, '0')}`;

  const phone = async (roles: Array<[string, string]>) => {
    const u = await h.newUser(roles);
    const device = deviceId();
    const token = await h.loginField(u, device);
    const set = (r: ReturnType<typeof h.withOrigin>) => r.set('Authorization', `Bearer ${token}`).set('X-Device-Id', device).set('X-App-Version', VERSION).set('x-country-id', gz);
    expect((await set(h.withOrigin(h.http().post('/api/field/devices'))).send({ deviceId: device, platform: 'android', model: 'Pixel', osVersion: '14', appVersion: VERSION })).status).toBe(201);
    return { u, device, get: (p: string) => set(h.withOrigin(h.http().get(p))), post: (p: string, b: object = {}) => set(h.withOrigin(h.http().post(p))).send(b) };
  };
  type Phone = Awaited<ReturnType<typeof phone>>;

  /** A scheduled household distribution dated today with `count` listed families, each with a head, a family card and one cash item. */
  async function setup(opts: { schedule?: boolean; count?: number; funding?: 'pool' | 'held_trust'; fundRule?: string; items?: Array<[string, number]>; country?: string } = {}) {
    const count = opts.count ?? 2;
    const country = opts.country ?? gz;
    const place = country === gz ? locationId
      : (await h.admin<{ id: string }>(`insert into locations (country_id, name, address, map_url) values ($1,'Hall','Main St','https://maps.google.com/?q=1,2') returning id`, [country]))[0]!.id;
    const d = (await h.admin<{ id: string }>(`insert into distributions (country_id, ref_code, program_id, title, status, date, location_id, fund_rule, funding_source, unit, currency)
      values ($1,$2,$3,'Cash','pending',$4::date,$5,$6,$7,'household','ILS') returning id`,
    [country, `SY-${randomUUID().slice(0, 8)}`, programId, today, place, opts.fundRule ?? 'zakat_and_sadaqah', opts.funding ?? 'pool']))[0]!.id;
    for (const [kind, amount] of opts.items ?? [['cash', 10000]]) {
      await h.admin(`insert into distribution_items (distribution_id, kind, amount_minor) values ($1,$2,$3)`, [d, kind, amount]);
    }
    const hh = (await h.admin<{ id: string }>(`insert into households (country_id, status, family_type, intake_source, preferred_language, ref_code)
      select $1,'active','single_mother','staff','ar', 'HH-' || $2 || '-' || g from generate_series(1, $3::int) g returning id`, [country, randomUUID().slice(0, 6), count])).map((r) => r.id);
    await h.admin(`insert into persons (country_id, household_id, role_in_household, name_en) select $1, h, 'head', 'Head' from unnest($2::uuid[]) h`, [country, hh]);
    await h.admin(`insert into distribution_recipients (country_id, distribution_id, household_id) select $1, $2, h from unnest($3::uuid[]) h`, [country, d, hh]);
    await h.admin(`update distributions set recipients_total = $2 where id = $1`, [d, count]);
    await h.admin(`insert into digital_ids (country_id, household_id, kind, token_hash, issued_by) select $1, h, 'family', sha256(('family-' || h)::text::bytea), $3 from unnest($2::uuid[]) h`, [country, hh, issuer]);
    if (opts.schedule !== false) await h.admin(`update distributions set status = 'scheduled' where id = $1`, [d]);
    const recs = (await h.admin<{ id: string; household_id: string; station_id: string; head: string }>(
      `select r.id, r.household_id, r.station_id, (select p.id from persons p where p.household_id = r.household_id) as head
       from distribution_recipients r where r.distribution_id = $1 order by r.household_id`, [d]));
    return { id: d, recs };
  }
  type Dist = Awaited<ReturnType<typeof setup>>;
  const hashOf = async (household: string) => (await h.admin<{ h: string }>(`select encode(sha256(('family-' || $1::text)::bytea), 'hex') as h`, [household]))[0]!.h;

  /** A handover item as the phone writes it. */
  const handover = async (p: Phone, d: Dist, i: number, over: Record<string, unknown> = {}) => ({
    type: 'collection' as const,
    distributionId: d.id,
    collection: {
      id: randomUUID(), recipientId: d.recs[i]!.id, method: 'scan', mode: 'offline', deviceTime: new Date().toISOString(), collectedByPersonId: d.recs[i]!.head,
      identityChecked: true, receipt: 'signature', tokenHash: await hashOf(d.recs[i]!.household_id), deviceId: p.device, ...over,
    },
  });
  const send = (p: Phone, items: object[], batchId = randomUUID(), device = p.device) => p.post('/api/field/sync', { batchId, deviceId: device, items });
  const rows = (id: string) => h.admin<Record<string, any>>(`select * from collection_events where id = $1`, [id]); // eslint-disable-line @typescript-eslint/no-explicit-any
  const events = (collectionId: string) => h.admin<Record<string, any>>(`select * from assistance_events where collection_id = $1 order by created_at`, [collectionId]); // eslint-disable-line @typescript-eslint/no-explicit-any
  const pulled = (p: Phone, d: Dist, lastPulledAt: string, country = gz) =>
    h.admin(`insert into field_packages (distribution_id, country_id, device_id, user_id, chunk_count, last_pulled_at) values ($1,$2,$3,$4,0,$5::timestamptz)`, [d.id, country, p.device, p.u.id, lastPulledAt]);

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    issuer = (await h.newUser([[gz, 'country_manager']])).id;
    today = (await h.admin<{ d: string }>(`select to_char((now() at time zone 'Asia/Gaza')::date, 'YYYY-MM-DD') as d`))[0]!.d;
    programId = (await h.admin<{ id: string }>(`insert into programs (code, name_ar, name_en, one_off) values ($1,'برنامج','Program',true) returning id`, [`P-${randomUUID().slice(0, 8)}`]))[0]!.id;
    await h.admin(`insert into program_countries (program_id, country_id) values ($1,$2)`, [programId, gz]);
    locationId = (await h.admin<{ id: string }>(`insert into locations (country_id, name, address, map_url) values ($1,'Hall','Main St','https://maps.google.com/?q=1,2') returning id`, [gz]))[0]!.id;
  }, 120_000);
  afterAll(() => h?.stop());

  it.each([false, true])('audits the enrolled supervisor once and flags missing approvals (relay=%s)', async (relay) => {
    const worker = await phone([[gz, 'case_worker']]);
    const lead = await phone([[gz, 'country_manager']]);
    const d = await setup({schedule:false});
    await h.admin('insert into distribution_staff (distribution_id,user_id) values ($1,$2),($1,$3)',[d.id,worker.u.id,lead.u.id]);
    const station = (await h.admin<{id:string}>("insert into distribution_stations(distribution_id,name,position) values ($1,'Second',2) returning id",[d.id]))[0]!.id;
    await h.admin("update distributions set status = 'scheduled' where id=$1",[d.id]);
    const base = `/api/field/distributions/${d.id}/supervisor-pin`;
    const issued = await lead.post(base,{});
    expect(issued.status).toBe(201);
    expect((await worker.post(base+'/enroll',{supervisorId:lead.u.id,pin:issued.body.pin})).status).toBe(200);
    const other = {stationId:station,otherStationReason:'Assigned station closed'};
    const approved = await handover(worker,d,0,{...other,supervisorId:lead.u.id});
    if (relay) {
      const path = `/api/field/distributions/${d.id}/package`;
      expect((await lead.post(path,{hubFingerprint:randomUUID().replaceAll('-','').repeat(2)})).status).toBe(201);
      const pack = await worker.post(path,{});
      expect(pack.status).toBe(201);
      const relayed = { ...approved, type:'hub_collection', relay:{
        staffId:worker.u.id, packageId:pack.body.packageId, token:pack.body.hubToken,
      }};
      expect((await send(lead,[relayed])).body.items[0].status).toBe('accepted');
    } else {
      expect((await send(worker,[approved])).body.items[0].status).toBe('accepted');
    }
    expect((await send(worker,[approved])).body.items[0].status).toBe('replay');
    const audits = await h.admin("select context->>'supervisorId' as supervisor from audit_log where action='field_pin_used' and context->>'collectionId'=$1",[approved.collection.id]);
    expect(audits).toEqual([{supervisor:lead.u.id}]);
    const missing = await handover(worker,d,1,other);
    expect((await send(worker,[missing])).body.items[0].flags).toContain('needs_review');
  });

  it('verifies a relayed staff package and credits the original staff member exactly once', async () => {
    const worker = await phone([[gz, 'case_worker']]);
    const hub = await phone([[gz, 'country_manager']]);
    const d = await setup();
    await h.admin('insert into distribution_staff (distribution_id, user_id) values ($1,$2),($1,$3)', [d.id, worker.u.id, hub.u.id]);
    const pack = await worker.post(`/api/field/distributions/${d.id}/package`, {});
    expect(pack.status).toBe(201);
    const item = await handover(worker, d, 0);
    const relay = { staffId: worker.u.id, packageId: pack.body.packageId, token: pack.body.hubToken };
    const bad = await send(hub, [{ ...item, type: 'hub_collection', relay: { ...relay, packageId: randomUUID() } }]);
    expect(bad.body.items[0].status).toBe('rejected');
    const unregistered = await send(hub, [{ ...item, type: 'hub_collection', relay }]);
    expect(unregistered.body.items[0].status).toBe('rejected');
    expect((await hub.post(`/api/field/distributions/${d.id}/package`, { hubFingerprint: 'c'.repeat(64) })).status).toBe(201);
    expect(await rows(item.collection.id)).toHaveLength(0);
    const ok = await send(hub, [{ ...item, type: 'hub_collection', relay }]);
    expect(ok.body.items[0].status).toBe('accepted');
    expect((await send(worker, [item])).body.items[0].status).toBe('replay');
    expect(await rows(item.collection.id)).toMatchObject([{ staff_user_id: worker.u.id, device_id: worker.device }]);
    expect(await events(item.collection.id)).toHaveLength(1);
  });

  it('sending the same batch three times creates one collection and one set of events', async () => {
    const p = await phone([[gz, 'case_worker']]);
    const d = await setup({ items: [['cash', 10000], ['food_parcel', 3000]] });
    const item = await handover(p, d, 0);
    const batch = randomUUID();
    const first = await send(p, [item], batch);
    expect(first.status).toBe(201);
    expect(SyncResultSchema.parse(first.body).items).toEqual([{ id: item.collection.id, status: 'accepted' }]);
    // a batch sent again runs its items again: the handover answers as a replay by its own id and creates nothing
    const again = await send(p, [item], batch);
    const third = await send(p, [item], batch);
    expect(again.body.items).toEqual([{ id: item.collection.id, status: 'replay' }]);
    expect(third.body.items).toEqual([{ id: item.collection.id, status: 'replay' }]);
    // a second batch id with the same handover is the same handover: a replay
    const other = await send(p, [item]);
    expect(other.body.items).toEqual([{ id: item.collection.id, status: 'replay' }]);
    expect(await rows(item.collection.id)).toHaveLength(1);
    expect(await events(item.collection.id)).toHaveLength(2);
    expect((await h.admin<{ c: string }>(`select count(*) c from sync_batches where device_id = $1`, [p.device]))[0]!.c).toBe('2'); // the batch row is written once
    expect((await h.admin<{ n: number }>(`select recipients_collected as n from distributions where id = $1`, [d.id]))[0]!.n).toBe(1);
    expect(await rows(item.collection.id)).toMatchObject([{ mode: 'offline', receipt: 'signature', staff_user_id: p.u.id, device_id: p.device, clock_gap: false }]);
  });

  it('two phones offline for the same family: one accepted, one duplicate, and the collected-twice review lists the pair', async () => {
    const a = await phone([[gz, 'case_worker']]);
    const b = await phone([[gz, 'case_worker']]);
    const d = await setup();
    const first = await handover(a, d, 0);
    const second = await handover(b, d, 0);
    expect((await send(a, [first])).body.items[0]).toMatchObject({ id: first.collection.id, status: 'accepted' });
    const r = await send(b, [second]);
    expect(r.body.items).toEqual([{ id: second.collection.id, status: 'duplicate' }]);
    // the second handover is saved, flagged and counted once
    expect(await rows(second.collection.id)).toMatchObject([{ duplicate: true, mode: 'offline', staff_user_id: b.u.id }]);
    const ev = await events(second.collection.id);
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ flag_duplicate: true });
    expect((await h.admin<{ n: number }>(`select recipients_collected as n from distributions where id = $1`, [d.id]))[0]!.n).toBe(1);
    // replaying the duplicate keeps it a replay
    expect((await send(b, [second])).body.items[0].status).toBe('replay');
    const lead = await h.login(await h.newUser([[gz, 'country_manager']]));
    const list = await h.get('/api/distribution-review?kind=duplicate', lead).set('x-country-id', gz);
    expect(list.status).toBe(200);
    expect(list.body.items.map((x: { id: string }) => x.id)).toContain(second.collection.id);
    const pair = await h.get(`/api/distribution-review/duplicates/${second.collection.id}`, lead).set('x-country-id', gz);
    expect(pair.status).toBe(200);
    expect(pair.body.first.id).toBe(first.collection.id);
    expect(pair.body.second).toMatchObject({ id: second.collection.id, mode: 'offline', receipt: 'signature', clockGap: false });
  });

  it('a handover first written online, then sent again in a batch, is a replay and creates nothing new', async () => {
    const p = await phone([[gz, 'case_worker']]);
    const d = await setup();
    const id = randomUUID();
    const online = await p.post(`/api/distributions/${d.id}/collections`, {
      id, recipientId: d.recs[0]!.id, method: 'scan', mode: 'online', deviceTime: new Date().toISOString(), collectedByPersonId: d.recs[0]!.head, identityChecked: true,
    });
    expect(online.status).toBe(201);
    const item = await handover(p, d, 0, { id });
    const r = await send(p, [item]);
    expect(r.body.items).toEqual([{ id, status: 'replay' }]);
    expect(await rows(id)).toHaveLength(1);
    expect(await events(id)).toHaveLength(1);
    expect((await h.admin<{ c: string }>(`select count(*) c from collection_events where recipient_id = $1`, [d.recs[0]!.id]))[0]!.c).toBe('1');
    const lead = await h.login(await h.newUser([[gz, 'country_manager']]));
    const list = await h.get('/api/distribution-review?kind=duplicate', lead).set('x-country-id', gz);
    expect(list.body.items.filter((x: { distributionId: string }) => x.distributionId === d.id)).toEqual([]);
  });

  it('a device time a year behind gives clock_gap, and the event is ordered by the time the server received it', async () => {
    const p = await phone([[gz, 'case_worker']]);
    const d = await setup();
    const year = new Date(Date.now() - 365 * 86400_000).toISOString();
    const item = await handover(p, d, 0, { deviceTime: year });
    const r = await send(p, [item]);
    expect(r.body.items).toEqual([{ id: item.collection.id, status: 'accepted', flags: ['clock_gap'] }]);
    const [row] = await rows(item.collection.id);
    expect(row!.clock_gap).toBe(true);
    expect(Math.abs(row!.received_at.getTime() - Date.now())).toBeLessThan(60_000);
    expect(row!.device_time.toISOString()).toBe(year);
    // the stored handover is not flagged for review by the gap alone, and the event is dated by the distribution
    expect((await events(item.collection.id))[0]).toMatchObject({ flag_needs_review: false });
    // a clock ahead by an hour is a gap too; one a minute ahead is not
    const ahead = await handover(p, d, 1, { deviceTime: new Date(Date.now() + 3600_000).toISOString() });
    expect((await send(p, [ahead])).body.items[0].flags).toEqual(['clock_gap']);
    const near = await setup();
    const fine = await handover(p, near, 0, { deviceTime: new Date(Date.now() + 60_000).toISOString() });
    expect((await send(p, [fine])).body.items[0]).toEqual({ id: fine.collection.id, status: 'accepted' });
  });

  describe('needs_review', () => {
    it('a card revoked after the phone last pulled; not one the phone had already seen (the feed overlap counts as unseen)', async () => {
      const p = await phone([[gz, 'case_worker']]);
      const d = await setup({ count: 3 });
      await pulled(p, d, new Date(Date.now() - 10 * 60_000).toISOString());
      const revoke = (i: number, minutesAgo: number) => h.admin(`update digital_ids set revoked_at = now() - make_interval(secs => $3), revoked_by = $2, revoke_reason = 'lost' where household_id = $1 and kind = 'family'`,
        [d.recs[i]!.household_id, issuer, minutesAgo * 60]);
      await revoke(0, 1); // after the last pull
      await revoke(1, 11); // before the pull, but inside the 120 s overlap: the phone may not have it
      await revoke(2, 13); // before the pull by more than the overlap: the phone had it
      const items = await Promise.all([0, 1, 2].map((i) => handover(p, d, i)));
      const r = await send(p, items);
      expect(r.body.items.map((x: { flags?: string[] }) => x.flags ?? [])).toEqual([['needs_review'], ['needs_review'], []]);
      expect((await events(items[0]!.collection.id))[0]).toMatchObject({ flag_needs_review: true });
      expect((await events(items[2]!.collection.id))[0]).toMatchObject({ flag_needs_review: false });
    });

    it('a reissued card: the old hash after the reissue, a hash of another family, and a hash the server never saw', async () => {
      const p = await phone([[gz, 'case_worker']]);
      const d = await setup({ count: 3 });
      await pulled(p, d, new Date(Date.now() - 10 * 60_000).toISOString());
      // reissue: the old card is revoked ('reissued') and a new one made, whose hash the phone does not have
      await h.admin(`update digital_ids set revoked_at = now(), revoked_by = $2, revoke_reason = 'reissued' where household_id = $1 and kind = 'family'`, [d.recs[0]!.household_id, issuer]);
      await h.admin(`insert into digital_ids (country_id, household_id, kind, token_hash, issued_by) values ($1,$2,'family', sha256('new-card'::bytea), $3)`, [gz, d.recs[0]!.household_id, issuer]);
      const old = await handover(p, d, 0);
      const wrong = await handover(p, d, 1, { tokenHash: await hashOf(d.recs[2]!.household_id) });
      const unknown = await handover(p, d, 2, { tokenHash: 'f'.repeat(64) });
      const r = await send(p, [old, wrong, unknown]);
      // every one is recorded (the aid was handed over) and every one waits for a Country Manager
      expect(r.body.items.map((x: { status: string; flags?: string[] }) => [x.status, x.flags])).toEqual([['accepted', ['needs_review']], ['accepted', ['needs_review']], ['accepted', ['needs_review']]]);
      // the new card is the family's: a handover that carries its hash is not flagged
      const d2 = await setup();
      await h.admin(`update digital_ids set revoked_at = now() - interval '1 hour', revoked_by = $2, revoke_reason = 'reissued' where household_id = $1 and kind = 'family'`, [d2.recs[0]!.household_id, issuer]);
      await h.admin(`insert into digital_ids (country_id, household_id, kind, token_hash, issued_by) values ($1,$2,'family', sha256('card-2'::bytea), $3)`, [gz, d2.recs[0]!.household_id, issuer]);
      const fresh = await handover(p, d2, 0, { tokenHash: (await h.admin<{ h: string }>(`select encode(sha256('card-2'::bytea), 'hex') as h`))[0]!.h });
      expect((await send(p, [fresh])).body.items[0]).toEqual({ id: fresh.collection.id, status: 'accepted' });
    });

    it('a phone eligibility id that differs from the server\'s', async () => {
      const p = await phone([[gz, 'case_worker']]);
      const d = await setup();
      const phoneId = randomUUID();
      const item = await handover(p, d, 0, { eligibilityId: phoneId });
      expect((await send(p, [item])).body.items).toEqual([{ id: item.collection.id, status: 'accepted', flags: ['needs_review'] }]);
      expect(await rows(item.collection.id)).toMatchObject([{ phone_eligibility_id: phoneId }]);
      // the server's own determination decides the fund, so the same id as the server's is not flagged
      const person = d.recs[1]!.head;
      const a = (await h.admin<{ id: string }>(`insert into zakat_assessments (country_id, person_id, answers, outcome, reasons, change_reason_kind) values ($1,$2,'{}'::jsonb,'eligible','{x}','intake') returning id`, [gz, person]))[0]!.id;
      const el = (await h.admin<{ id: string }>(`insert into zakat_eligibility_determinations (country_id, person_id, status, valid_from, valid_to, assessment_id)
        values ($1,$2,'eligible', now() - interval '1 year', null, $3) returning id`, [gz, person, a]))[0]!;
      const same = await handover(p, d, 1, { eligibilityId: el.id });
      expect((await send(p, [same])).body.items).toEqual([{ id: same.collection.id, status: 'accepted' }]);
      expect((await events(same.collection.id))[0]).toMatchObject({ fund: 'zakat', eligibility_id: el.id });
    });

    it('a zakat-only distribution for a family the server finds ineligible is saved and flagged, not lost', async () => {
      const p = await phone([[gz, 'case_worker']]);
      const d = await setup({ fundRule: 'zakat_only' });
      const item = await handover(p, d, 0);
      expect((await send(p, [item])).body.items).toEqual([{ id: item.collection.id, status: 'accepted', flags: ['needs_review'] }]);
      expect((await events(item.collection.id))[0]).toMatchObject({ fund: 'zakat', eligibility_id: null, flag_needs_review: true });
    });

    it('a revoked device: the handover is accepted and flagged', async () => {
      const p = await phone([[gz, 'case_worker']]);
      const d = await setup();
      await h.admin(`update devices set revoked_at = now(), revoked_by = $2, revoke_reason = 'lost' where id = $1`, [p.device, issuer]);
      const item = await handover(p, d, 0);
      const r = await send(p, [item]);
      expect(r.status).toBe(201);
      expect(r.body.items).toEqual([{ id: item.collection.id, status: 'accepted', flags: ['needs_review'] }]);
    });

    it('a revoked device with a clock a year behind shows in the flag queue with its clock gap', async () => {
      const p = await phone([[gz, 'case_worker']]);
      const d = await setup();
      await h.admin(`update devices set revoked_at = now(), revoked_by = $2, revoke_reason = 'lost' where id = $1`, [p.device, issuer]);
      const item = await handover(p, d, 0, { deviceTime: new Date(Date.now() - 365 * 86400_000).toISOString() });
      expect((await send(p, [item])).body.items[0].flags).toEqual(['needs_review', 'clock_gap']);
      const lead = await h.login(await h.newUser([[gz, 'country_manager']]));
      const queue = await h.get('/api/money/flagged?flag=needs_review&limit=200', lead).set('x-country-id', gz);
      const eventId = (await events(item.collection.id))[0]!.id;
      const row = queue.body.items.find((x: { id: string }) => x.id === eventId);
      expect(row.flags).toContain('needs_review');
      expect(row.clockGap).toBe(true);
    });

    it('a country locked down since: the person who also works elsewhere still hands in what the phone holds, with its files', async () => {
      const wb = h.country('WB');
      const p = await phone([[gz, 'case_worker'], [wb, 'case_worker']]);
      const d = await setup();
      const file = { kind: 'signature', sha256: 'a'.repeat(64), size: 10 };
      const item = await handover(p, d, 0, { files: [file] });
      const stranger = await handover(p, await setup(), 0); // a list this phone never downloaded
      await pulled(p, d, new Date().toISOString());
      const presign = () => p.post('/api/field/files/presign', { collectionId: item.collection.id, ...file, contentType: 'image/png' });
      await h.admin(`update countries set locked_at = now() where id = $1`, [gz]);
      try {
        const signedIn = await h.loginField(p.u, p.device); // after the lock, as when the phone comes back online
        const post = (path: string, b: object) => h.withOrigin(h.http().post(path)).set('Authorization', `Bearer ${signedIn}`).set('X-Device-Id', p.device).set('X-App-Version', VERSION).send(b);
        const r = await post('/api/field/sync', { batchId: randomUUID(), deviceId: p.device, items: [item, stranger] });
        expect(r.body.items).toEqual([
          { id: item.collection.id, status: 'accepted', flags: ['needs_review'] },
          { id: stranger.collection.id, status: 'rejected', error: 'distribution_not_found', params: {} },
        ]);
        expect((await post('/api/field/files/presign', { collectionId: item.collection.id, ...file, contentType: 'image/png' })).status).toBe(201);
      } finally {
        await h.admin(`update countries set locked_at = null where id = $1`, [gz]);
      }
      expect((await presign()).status).toBe(201);
    });

    it('a sign-in that is over: what it holds of the locked country is taken for review with its file, and the rest waits for a new sign-in', async () => {
      const wb = h.country('WB');
      const admin = await h.login(await h.newUser([[wb, 'system_admin']]));
      const p = await phone([[gz, 'case_worker'], [wb, 'case_worker']]);
      const [d, open] = [await setup(), await setup({ country: wb })];
      const file = { kind: 'signature', sha256: '84d89877f0d4041efb6bf91a16f0248f2fd573e6af05c19f96bedb9f882f7882', size: 10 }; // of '0123456789'
      const item = await handover(p, d, 0, { files: [file] });
      const [waits, sent] = [await handover(p, open, 0), await handover(p, open, 1, { files: [file] })];
      const stranger = await handover(p, await setup(), 0); // a list this phone never downloaded
      await pulled(p, d, new Date().toISOString());
      await pulled(p, open, new Date().toISOString(), wb);
      expect((await send(p, [sent])).body.items[0].status).toBe('accepted');
      const presign = (id: string) => p.post('/api/field/files/presign', { collectionId: id, ...file, contentType: 'image/png' });
      await h.admin(`update sessions set created_at = created_at - interval '3 days' where device_id = $1`, [p.device]);
      expect((await send(p, [item])).status).toBe(401); // over, and nothing is locked
      await h.post(`/api/countries/${gz}/lock`, admin, { reason: 'drill' }).expect(201);
      try {
        const r = await send(p, [item, waits, stranger]);
        expect(r.status).toBe(201);
        const later = { status: 'retry', error: 'queue_signin_denied', params: {} };
        expect(r.body.items).toEqual([
          { id: item.collection.id, status: 'accepted', flags: ['needs_review'] }, { id: waits.collection.id, ...later }, { id: stranger.collection.id, ...later },
        ]);
        for (const x of [waits, stranger]) expect(await rows(x.collection.id)).toHaveLength(0);
        expect((await presign(item.collection.id)).status).toBe(201);
        h.files.put(`collections/${gz}/${d.id}/${item.collection.id}/signature`, Buffer.from('0123456789'), 'image/png');
        expect((await p.post('/api/field/files/complete', { collectionId: item.collection.id, kind: 'signature' })).status).toBe(200);
        const other = await presign(sent.collection.id);
        expect([other.status, other.body.error]).toEqual([403, 'queue_signin_denied']);
        expect((await presign(randomUUID())).body.error).toBe('file_not_expected');
      } finally {
        await h.post(`/api/countries/${gz}/unlock`, admin, {}).expect(201);
      }
      const signedIn = await h.loginField(p.u, p.device);
      const again = await h.withOrigin(h.http().post('/api/field/sync')).set('Authorization', `Bearer ${signedIn}`).set('X-Device-Id', p.device).set('X-App-Version', VERSION)
        .send({ batchId: randomUUID(), deviceId: p.device, items: [waits] });
      expect(again.body.items[0]).toMatchObject({ id: waits.collection.id, status: 'accepted' });
    });

    it('a deactivated System Admin whose role is held in another country', async () => {
      const p = await phone([[h.country('EG'), 'system_admin']]);
      await h.admin(`insert into user_permission_overrides (user_id, country_id, permission, effect) values ($1,$2,'distributions','grant')`, [p.u.id, gz]);
      const d = await setup();
      const item = await handover(p, d, 0);
      await pulled(p, d, new Date().toISOString());
      await h.admin('update users set deactivated_at = now() where id = $1', [p.u.id]);
      const only = await h.withOrigin(h.http().post('/api/auth/queue-exchange')).send({ idToken: await h.sign({ sub: p.u.sub }, FIELD_CLIENT), deviceId: p.device, itemIds: [item.collection.id] });
      const r = await h.withOrigin(h.http().post('/api/field/sync')).set('Authorization', `Bearer ${only.body.token}`).set('X-Device-Id', p.device).set('X-App-Version', VERSION)
        .send({ batchId: randomUUID(), deviceId: p.device, items: [item] });
      expect(r.body.items).toEqual([{ id: item.collection.id, status: 'accepted', flags: ['needs_review'] }]);
    });

    it('someone whose role in the country was taken away is told that, not that the distribution does not exist', async () => {
      const p = await phone([[gz, 'case_worker']]);
      const d = await setup();
      const item = await handover(p, d, 0);
      await pulled(p, d, new Date().toISOString());
      await h.admin('delete from user_country_roles where user_id = $1', [p.u.id]);
      const signedIn = await h.loginField(p.u, p.device);
      const r = await h.withOrigin(h.http().post('/api/field/sync')).set('Authorization', `Bearer ${signedIn}`).set('X-Device-Id', p.device).set('X-App-Version', VERSION)
        .send({ batchId: randomUUID(), deviceId: p.device, items: [item] });
      expect(r.body.items[0]).toMatchObject({ status: 'rejected', error: 'permission_denied', params: { missingPermission: 'distributions' } });
      expect(await rows(item.collection.id)).toHaveLength(0);
    });

    it('a manager cannot use ordinary sync for a deactivated staff member', async () => {
      const p = await phone([[gz, 'case_worker']]);
      const d = await setup();
      await h.admin(`update users set deactivated_at = now() where id = $1`, [p.u.id]);
      const manager = await phone([[gz, 'country_manager']]);
      const item = await handover(p, d, 0);
      const r = await send(manager, [item], randomUUID(), p.device);
      expect(r.status).toBe(403);
      expect(await rows(item.collection.id)).toHaveLength(0);
    });

    it('a handover after the collection window closed is saved and flagged', async () => {
      const p = await phone([[gz, 'case_worker']]);
      const d = await setup();
      await h.admin(`update distributions set date = (date - 5), late_until = (date - 3) where id = $1`, [d.id]);
      const item = await handover(p, d, 0);
      expect((await send(p, [item])).body.items).toEqual([{ id: item.collection.id, status: 'accepted', flags: ['needs_review'] }]);
      expect(await rows(item.collection.id)).toMatchObject([{ late: true }]);
    });
  });

  it('holds offline trust events until separate manager and Finance decisions and never posts a rejected or repeated spend', async () => {
    const p = await phone([[gz, 'case_worker']]);
    const d = await setup({ funding: 'held_trust', fundRule: 'zakat_only' });
    const person = d.recs[0]!.head;
    await h.admin('insert into distribution_staff (distribution_id,user_id) values ($1,$2)', [d.id,p.u.id]);
    const manager = await h.login(await h.newUser([[gz,'country_manager']]));
    const finance = await h.login(await h.newUser([[gz,'finance']]));
    const assessment = (await h.admin<{id:string}>("insert into zakat_assessments (country_id,person_id,answers,outcome,reasons,change_reason_kind) values ($1,$2,'{}','eligible','{x}','intake') returning id",[gz,person]))[0]!;
    await h.admin("insert into zakat_eligibility_determinations (country_id,person_id,status,valid_from,assessment_id) values ($1,$2,'eligible','2020-01-01',$3)",[gz,person,assessment.id]);
    await h.admin("insert into wakalah_authorizations (country_id,person_id,signed_by_person_id,on_behalf_of_minor,scopes,wording_version,consent_method,staff_user_id,valid_from) values ($1,$2,$2,false,'{orphan}','v1','signature',gen_random_uuid(),'2020-01-01')",[gz,person]);
    await h.admin("insert into rates (rate_date,currency,usd_per_unit,source,status) values ($1,'ILS',0.27,'manual','confirmed')",[today]);
    const receipt = await h.post('/api/ledger/receipts',finance,{personId:person,money:{amount:'200.00',currency:'ILS'},donorRef:'D-123',receivedOn:today,scope:'orphan'})
      .set('x-country-id',gz).set('Idempotency-Key',randomUUID());
    expect(receipt.body.error).toBeUndefined();
    const balance = async () => (await h.admin<{b:string}>("select balance_minor::text as b from ledger_accounts where kind='held' and person_id=$1",[person]))[0]!.b;
    const item = await handover(p,d,0);
    const first = await send(p,[item]);
    expect(first.body.items).toEqual([{id:item.collection.id,status:'accepted',flags:['needs_review']}]);
    expect((await send(p,[item])).body.items[0].status).toBe('replay');
    const id = (await events(item.collection.id))[0]!.id;
    const decide = (event: string, who: typeof manager, decision: string) =>
      h.post('/api/assistance-events/' + event + '/held-review',who,{decision,reason:'Original records checked'})
        .set('x-country-id',gz).set('Idempotency-Key',randomUUID());
    expect(await balance()).toBe('20000');
    const pending = async () => (await h.get('/api/money/flagged?flag=needs_review&limit=200',finance)
      .set('x-country-id',gz).expect(200)).body.items.find((row:{id:string})=>row.id===id);
    expect(await pending()).toMatchObject({heldState:'held'});
    await decide(id,finance,'post').expect(409);
    await decide(id,manager,'approve').expect(201);
    expect(await balance()).toBe('20000');
    expect(await pending()).toMatchObject({heldState:'approved',approvedByMe:false});
    await decide(id,manager,'post').expect(403);
    await decide(id,finance,'post').expect(201);
    await decide(id,finance,'post').expect(409);
    expect(await balance()).toBe('10000');
    expect((await events(item.collection.id))[0]!.flag_needs_review).toBe(false);
    const duplicate = await handover(p,d,0);
    expect((await send(p,[duplicate])).body.items[0].status).toBe('duplicate');
    const second = (await events(duplicate.collection.id))[0]!.id;
    expect((await decide(second,manager,'approve').expect(409)).body.error).toBe('held_duplicate_open');
    expect((await decide(second,finance,'reject').expect(409)).body.error).toBe('held_duplicate_open');
    await decide(second,finance,'post').expect(409);
    expect(await balance()).toBe('10000');
    expect(await h.admin("select id from ledger_journals where event_id=$1",[second])).toHaveLength(0);
  });

  it('unassigned staff cannot submit an offline trust handover', async () => {
    const p = await phone([[gz, 'case_worker']]);
    const d = await setup({ funding: 'held_trust', fundRule: 'zakat_only' });
    const item = await handover(p, d, 0);
    const r = await send(p, [item]);
    expect(r.status).toBe(201);
    expect(r.body.items).toEqual([{ id: item.collection.id, status: 'rejected', error: 'staff_not_assigned', params: expect.any(Object) }]);
    expect(await rows(item.collection.id)).toHaveLength(0);
  });

  it('a held-trust item is refused whatever its mode: an online-mode item leaves no event and no journal', async () => {
    const p = await phone([[gz, 'case_worker']]);
    const d = await setup({ funding: 'held_trust', fundRule: 'zakat_only' });
    const online = await handover(p, d, 0, { mode: 'online' });
    expect((await send(p, [online])).body.items).toEqual([{ id: online.collection.id, status: 'rejected', error: 'held_trust_online_only', params: {} }]);
    expect(await rows(online.collection.id)).toHaveLength(0);
    expect(await events(online.collection.id)).toHaveLength(0);
    expect((await h.admin<{ c: string }>(`select count(*) c from ledger_journals j join assistance_events e on e.id = j.event_id where e.distribution_id = $1`, [d.id]))[0]!.c).toBe('0');
    expect((await h.admin<{ n: number }>(`select recipients_collected as n from distributions where id = $1`, [d.id]))[0]!.n).toBe(0);
  });

  it('a resent batch id runs every item again: accepted items answer as replays and a rejected one is retried', async () => {
    const p = await phone([[gz, 'case_worker']]);
    const waiting = await setup();
    await h.admin(`update persons set household_id = $2 where id = $1`, [waiting.recs[0]!.head, waiting.recs[1]!.household_id]); // recorded in another family by mistake
    const ready = await setup();
    const a = await handover(p, waiting, 0);
    const b = await handover(p, ready, 0);
    const batch = randomUUID();
    const first = await send(p, [a, b], batch);
    expect(first.body.items).toEqual([{ id: a.collection.id, status: 'rejected', error: 'collector_not_in_household', params: {} }, { id: b.collection.id, status: 'accepted' }]);
    await h.admin(`update persons set household_id = $2 where id = $1`, [waiting.recs[0]!.head, waiting.recs[0]!.household_id]);
    const second = await send(p, [a, b], batch);
    expect(second.body.items).toEqual([{ id: a.collection.id, status: 'accepted' }, { id: b.collection.id, status: 'replay' }]);
    expect(await rows(a.collection.id)).toHaveLength(1);
    expect(await rows(b.collection.id)).toHaveLength(1);
    expect((await h.admin<{ c: string }>(`select count(*) c from sync_batches where id = $1`, [batch]))[0]!.c).toBe('1');
  });

  it('a cash handover without a receipt is saved for review; a distribution with no cash needs none', async () => {
    const p = await phone([[gz, 'case_worker']]);
    const d = await setup();
    const item = await handover(p, d, 0, { receipt: undefined });
    expect((await send(p, [item])).body.items).toEqual([{ id: item.collection.id, status: 'accepted', flags: ['needs_review'] }]);
    expect(await rows(item.collection.id)).toMatchObject([{ receipt: null }]);
    expect(await events(item.collection.id)).toMatchObject([{ flag_needs_review: true, review_reasons: ['receipt_missing'] }]);
    const food = await setup({ items: [['food_parcel', 3000]] });
    const ok = await handover(p, food, 0, { receipt: undefined });
    expect((await send(p, [ok])).body.items).toEqual([{ id: ok.collection.id, status: 'accepted' }]);
  });

  it('limits a deactivated owner to declared queue items on their original phone and audits the session', async () => {
    const owner = await phone([[gz, 'case_worker']]);
    const other = await phone([[gz, 'case_worker']]);
    const item = await handover(owner, await setup(), 0);
    const id = item.collection.id;
    const idToken = await h.sign({ sub: owner.u.sub }, FIELD_CLIENT);
    const exchange = (device = owner.device) => h.withOrigin(h.http().post('/api/auth/queue-exchange'))
      .send({ idToken, deviceId: device, itemIds: [id] });
    await h.admin('update users set deactivated_at = now() where id = $1', [owner.u.id]);
    expect((await exchange(other.device)).status).toBe(403);
    const result = await exchange();
    expect(result.status).toBe(201);
    expect(Object.keys(result.body).sort()).toEqual(['token', 'userId']);
    const auth = (req: ReturnType<typeof h.withOrigin>) => req.set('Authorization', 'Bearer ' + result.body.token)
      .set('X-Device-Id', owner.device).set('X-App-Version', VERSION);
    for (const path of ['/api/me', '/api/field/distributions', '/api/field/config']) {
      expect((await auth(h.withOrigin(h.http().get(path)))).status).toBe(403);
    }
    const upload = (value: object) => auth(h.withOrigin(h.http().post('/api/field/sync')))
      .send({ batchId: randomUUID(), deviceId: owner.device, items: [value] });
    expect((await upload({ ...item, collection: { ...item.collection, id: randomUUID() } })).status).toBe(403);
    const sent = await upload(item);
    expect(sent.body.items).toEqual([{ id, status: 'accepted', flags: ['needs_review'] }]);
    expect((await events(id))[0]).toMatchObject({ created_by: owner.u.id, flag_needs_review: true });
    await auth(h.withOrigin(h.http().post('/api/auth/logout'))).send({});
    expect((await upload(item)).status).toBe(401);
    expect(await h.admin("select 1 from audit_log where action='field_queue_opened' and user_id=$1 and context->>'deviceId'=$2", [owner.u.id, owner.device])).toHaveLength(1);
    await h.admin("update devices set revoked_at=now(), revoked_by=$2, revoke_reason='lost' where id=$1", [owner.device, issuer]);
    expect((await exchange()).status).toBe(403);
  });

  it('offline assistance replays once, refuses changed amounts and keeps distribution entitlement separate', async () => {
    const p = await phone([[gz, 'case_worker']]);
    const d = await setup();
    const person = d.recs[0]!.head;
    const event = {
      personId: person, collectedByPersonId: person, programId, type: 'education', method: 'cash',
      eventDate: today, money: { amount: '12.50', currency: 'ILS' }, fund: 'sadaqah', fundingSource: 'pool',
    };
    const id = randomUUID();
    const item = { type: 'assistance', distributionId: d.id, assistance: { id, recipientId: d.recs[0]!.id, event } };
    expect((await send(p, [item])).body.items).toEqual([{ id, status: 'accepted' }]);
    expect((await send(p, [item])).body.items).toEqual([{ id, status: 'replay' }]);
    const changed = { ...event, money: { ...event.money, amount: '12.51' } };
    expect((await send(p, [{ ...item, assistance: { ...item.assistance, event: changed } }])).body.items[0].status).toBe('rejected');
    expect((await send(p, [{ ...item, assistance: { ...item.assistance, id: randomUUID(), recipientId: d.recs[1]!.id } }])).body.items[0].status).toBe('rejected');
    expect(await h.admin('select id, source, amount_minor::text as amount, collection_id from assistance_events where person_id=$1', [person]))
      .toEqual([{ id, source: 'device', amount: '1250', collection_id: null }]);
    expect(await h.admin('select status from distribution_recipients where id=$1', [d.recs[0]!.id])).toEqual([{ status: 'waiting' }]);
  });

  describe('who may send', () => {
    it('someone who is neither the staff member nor allowed to manage them learns nothing about the phone, not even its owner\'s name', async () => {
      const owner = await phone([[gz, 'case_worker']]);
      const other = await phone([[gz, 'case_worker']]);
      const d = await setup();
      const item = await handover(owner, d, 0);
      const r = await send(other, [item], randomUUID(), owner.device);
      expect(r.status).toBe(403);
      expect(r.body.error).toBe('device_not_registered');
      expect(JSON.stringify(r.body)).not.toMatch(/User \d+/);
      expect(await rows(item.collection.id)).toHaveLength(0);
      const manager = await phone([[gz, 'country_manager']]);
      const denied = await send(manager, [item], randomUUID(), owner.device);
      expect(denied.status).toBe(403);
      expect(denied.body.error).toBe('device_not_registered');
      expect(await rows(item.collection.id)).toHaveLength(0);
      const mismatched = await send(manager, [item]);
      expect(mismatched.body.items[0].status).toBe('rejected');
      expect(await rows(item.collection.id)).toHaveLength(0);
    });

    it('a manager cannot discover the device owner through sync', async () => {
      const owner = await phone([[gz, 'view_only']]);
      const manager = await phone([[gz, 'country_manager']]);
      const d = await setup();
      const item = await handover(owner, d, 0);
      const r = await send(manager, [item], randomUUID(), owner.device);
      expect(r.status).toBe(403);
      expect(r.body.error).toBe('device_not_registered');
      expect(r.body.params?.ownerName).toBeUndefined();
      expect(await rows(item.collection.id)).toHaveLength(0);
    });

    it('a Country Manager of another country may not', async () => {
      const owner = await phone([[gz, 'case_worker']]);
      const eg = h.country('EG');
      const foreign = await h.newUser([[eg, 'country_manager'], [gz, 'case_worker']]);
      const fdev = deviceId();
      const token = await h.loginField(foreign, fdev);
      const d = await setup();
      const item = await handover(owner, d, 0);
      const set = (r: ReturnType<typeof h.withOrigin>) => r.set('Authorization', `Bearer ${token}`).set('X-Device-Id', fdev).set('X-App-Version', VERSION);
      await set(h.withOrigin(h.http().post('/api/field/devices'))).send({ deviceId: fdev, platform: 'android', model: 'Pixel', osVersion: '14', appVersion: VERSION });
      const r = await set(h.withOrigin(h.http().post('/api/field/sync'))).send({ batchId: randomUUID(), deviceId: owner.device, items: [item] });
      expect(r.status).toBe(403);
      expect(r.body.error).toBe('device_not_registered');
    });

    it('a session for a second phone cannot submit the first phone queue even for the same user', async () => {
      const owner = await phone([[gz, 'case_worker']]);
      const token = await h.loginField(owner.u, deviceId());
      const item = await handover(owner, await setup(), 0);
      const r = await h.withOrigin(h.http().post('/api/field/sync'))
        .set('Authorization', 'Bearer ' + token).set('X-Device-Id', owner.device).set('X-App-Version', VERSION)
        .send({ batchId: randomUUID(), deviceId: owner.device, items: [item] });
      expect(r.status).toBe(403);
      expect(await rows(item.collection.id)).toHaveLength(0);
    });

    it('an unknown phone is refused for the whole batch', async () => {
      const p = await phone([[gz, 'case_worker']]);
      const d = await setup();
      const r = await send(p, [await handover(p, d, 0)], randomUUID(), deviceId());
      expect(r.status).toBe(403);
      expect(r.body.error).toBe('device_not_registered');
    });
  });

  it('one invalid item in a batch of five leaves the other four accepted', async () => {
    const p = await phone([[gz, 'case_worker']]);
    const d = await setup({ count: 5 });
    const items = await Promise.all([0, 1, 2, 3, 4].map((i) => handover(p, d, i)));
    (items[2]!.collection as Record<string, unknown>).collectedByPersonId = randomUUID(); // not a member of the household
    const r = await send(p, items);
    expect(r.body.items.map((x: { status: string }) => x.status)).toEqual(['accepted', 'accepted', 'rejected', 'accepted', 'accepted']);
    expect(r.body.items[2]).toMatchObject({ error: 'collector_not_in_household' });
    expect((await h.admin<{ c: string }>(`select count(*) c from collection_events where distribution_id = $1`, [d.id]))[0]!.c).toBe('4');
    // the result is the one stored for the batch: sent again it is the same
  });

  // Rule 20: aid already given is never refused because of the state the distribution is in when the phone reaches the server.
  it.each([
    ['closed', 'distribution_closed', 'pool'], ['cancelled', 'distribution_cancelled', 'pool'], ['pending', 'not_scheduled', 'pool'],
    ['closed', 'distribution_closed', 'held_trust'],
  ] as const)('a handover that reaches a %s distribution is saved for review, saying %s (%s)', async (status, reason, funding) => {
    const p = await phone([[gz, 'case_worker']]);
    const d = await setup({ schedule: false, funding, ...(funding === 'held_trust' ? { fundRule: 'zakat_only' } : {}) });
    await h.admin(`insert into distribution_staff (distribution_id, user_id) values ($1,$2)`, [d.id, p.u.id]);
    if (status !== 'pending') await h.admin(`update distributions set status = 'scheduled' where id = $1`, [d.id]);
    const item = await handover(p, d, 0);
    if (status !== 'pending') await h.admin(`update distributions set status = $2 where id = $1`, [d.id, status]);
    expect((await send(p, [item])).body.items).toEqual([{ id: item.collection.id, status: 'accepted', flags: ['needs_review'] }]);
    expect(await rows(item.collection.id)).toHaveLength(1);
    const saved = await events(item.collection.id);
    expect(saved).toMatchObject([{ flag_needs_review: true }]);
    expect(saved[0]!.review_reasons).toContain(reason);
    expect(await h.admin(`select status, recipients_collected from distributions where id = $1`, [d.id])).toEqual([{ status, recipients_collected: 1 }]);
    expect((await send(p, [item])).body.items[0].status).toBe('replay');
    // a likely repeat keeps its own mark there too
    const again = await handover(p, d, 0);
    expect((await send(p, [again])).body.items[0]).toMatchObject({ status: 'duplicate', flags: ['needs_review'] });
  });

  it('a handover to a family whose head died since is saved for review for that person', async () => {
    const p = await phone([[gz, 'case_worker']]);
    const d = await setup();
    const item = await handover(p, d, 0);
    await h.admin(`update persons set deceased = true where id = $1`, [d.recs[0]!.head]);
    expect((await send(p, [item])).body.items).toEqual([{ id: item.collection.id, status: 'accepted', flags: ['needs_review'] }]);
    const saved = await events(item.collection.id);
    expect(saved).toMatchObject([{ person_id: d.recs[0]!.head, flag_needs_review: true }]);
    expect(saved[0]!.review_reasons).toContain('no_head');
  });

  it('a held-zakat handover by someone taken off the staff after the download is saved for review', async () => {
    const p = await phone([[gz, 'case_worker']]);
    const d = await setup({ schedule: false, funding: 'held_trust', fundRule: 'zakat_only' });
    await h.admin(`insert into distribution_staff (distribution_id, user_id) values ($1,$2)`, [d.id, p.u.id]);
    await h.admin(`update distributions set status = 'scheduled' where id = $1`, [d.id]);
    expect((await p.post(`/api/field/distributions/${d.id}/package`, {})).status).toBe(201);
    const item = await handover(p, d, 0);
    await h.admin(`delete from distribution_staff where distribution_id = $1 and user_id = $2`, [d.id, p.u.id]);
    expect((await send(p, [item])).body.items).toEqual([{ id: item.collection.id, status: 'accepted', flags: ['needs_review'] }]);
    expect((await events(item.collection.id))[0]!.review_reasons).toContain('staff_not_assigned');
  });

  it('an item that always fails unexpectedly answers retry on its own; the others are saved and answered', async () => {
    const p = await phone([[gz, 'case_worker']]);
    const d = await setup({ count: 3 });
    const items = await Promise.all([0, 1, 2].map((i) => handover(p, d, i)));
    const bad = items[1]!.collection.id;
    await h.admin(`create function public.test_poison() returns trigger language plpgsql as $$ begin raise exception 'Private Name' using errcode = 'XX000'; end $$`);
    await h.admin(`create trigger test_poison before insert on collection_events for each row when (new.id = '${bad}') execute function public.test_poison()`);
    const logged = (['error', 'warn', 'log'] as const).map((m) => vi.spyOn(Logger.prototype, m));
    try {
      const batch = randomUUID();
      const r = await send(p, items, batch);
      expect(r.status).toBe(201);
      expect(SyncResultSchema.parse(r.body).items).toEqual([
        { id: items[0]!.collection.id, status: 'accepted' }, { id: bad, status: 'retry', error: 'sync_item_failed', params: {} }, { id: items[2]!.collection.id, status: 'accepted' },
      ]);
      expect(await rows(bad)).toHaveLength(0);
      const lines = JSON.stringify(logged.flatMap((s) => s.mock.calls));
      expect(lines).toContain(bad);
      expect(lines).toContain('XX000');
      expect(lines).not.toContain('Private Name');
      expect((await send(p, items, batch)).body.items.map((x: { status: string }) => x.status)).toEqual(['replay', 'retry', 'replay']);
    } finally {
      logged.forEach((s) => s.mockRestore());
      await h.admin(`drop trigger test_poison on collection_events`);
      await h.admin(`drop function public.test_poison()`);
    }
    expect((await send(p, items)).body.items.map((x: { status: string }) => x.status)).toEqual(['replay', 'accepted', 'replay']);
  });

  it('a distribution of another country is not found', async () => {
    const p = await phone([[gz, 'case_worker']]);
    const d = await setup();
    const item = await handover(p, d, 0);
    const r = await send(p, [{ ...item, distributionId: randomUUID() }]);
    expect(r.body.items[0]).toMatchObject({ status: 'rejected', error: 'distribution_not_found' });
  });

  describe('scan denials', () => {
    it('a denial sent twice gives one scan_log row, and the repeat is a replay', async () => {
      const p = await phone([[gz, 'case_worker']]);
      const d = await setup();
      const id = randomUUID();
      const denial = {
        type: 'scan_denial' as const, distributionId: d.id,
        denial: { id, tokenHash: await hashOf(d.recs[0]!.household_id), stationId: d.recs[0]!.station_id, result: 'not_on_list', reason: 'outside the area', deviceTime: new Date().toISOString() },
      };
      expect((await send(p, [denial])).body.items).toEqual([{ id, status: 'accepted' }]);
      expect((await send(p, [denial])).body.items).toEqual([{ id, status: 'replay' }]);
      const log = await h.admin<Record<string, any>>(`select * from scan_log where id = $1`, [id]); // eslint-disable-line @typescript-eslint/no-explicit-any
      expect(log).toHaveLength(1);
      expect(log[0]).toMatchObject({ result: 'not_on_list', household_id: d.recs[0]!.household_id, staff_user_id: p.u.id, reason: 'outside the area', distribution_id: d.id });
      expect(log[0]!.token_hash.toString('hex')).toBe(await hashOf(d.recs[0]!.household_id));
    });

    it('is refused for someone else\'s queue, like a handover', async () => {
      const owner = await phone([[gz, 'case_worker']]);
      const other = await phone([[gz, 'case_worker']]);
      const d = await setup();
      const id = randomUUID();
      const r = await send(other, [{ type: 'scan_denial', distributionId: d.id, denial: { id, stationId: d.recs[0]!.station_id, result: 'unknown_token', deviceTime: new Date().toISOString() } }], randomUUID(), owner.device);
      expect(r.status).toBe(403);
      expect(r.body.error).toBe('device_not_registered');
      expect(await h.admin(`select 1 from scan_log where id = $1`, [id])).toHaveLength(0);
    });
  });

  it('keeps the guard of the field routes: a revoked phone reaches the sync, an unregistered one does not', async () => {
    const p = await phone([[gz, 'case_worker']]);
    const r = await h.withOrigin(h.http().post('/api/field/sync')).set('Authorization', 'Bearer nope').send({});
    expect(r.status).toBe(401);
    const d = await setup();
    await h.admin(`update devices set wipe_requested_at = now(), wipe_requested_by = $2, wipe_reason = 'x' where id = $1`, [p.device, issuer]);
    const item = await handover(p, d, 0);
    const sent = await send(p, [item]);
    expect(sent.status).toBe(201);
    expect(sent.body.items).toEqual([{ id: item.collection.id, status: 'accepted', flags: ['needs_review'] }]);
  });

  describe('from a phone that was ordered to stop, with the sign-in the order ended', () => {
    /** Through the API: only that ends the phone's sign-ins. */
    const order = async (p: Phone, what: 'revoke' | 'wipe') => {
      const lead = await h.login(await h.newUser([[gz, 'system_admin']]));
      expect((await h.post(`/api/devices/${p.device}/${what}`, lead, { reason: 'lost' })).status).toBe(200);
    };

    it.each(['wipe', 'revoke'] as const)('an ordered phone hands in its queue with the old token (%s)', async (what) => {
      const p = await phone([[gz, 'case_worker']]);
      const d = await setup();
      const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
      const file = { kind: 'signature', sha256: createHash('sha256').update(png).digest('hex'), size: png.length };
      const item = await handover(p, d, 0, { files: [file] });
      const id = item.collection.id;
      await order(p, what);
      expect((await send(p, [item])).body.items).toEqual([{ id, status: 'accepted', flags: ['needs_review'] }]);
      expect((await p.post('/api/field/files/presign', { collectionId: id, ...file, contentType: 'image/png' })).status).toBe(201);
      h.files.put(`collections/${gz}/${d.id}/${id}/signature`, png, 'image/png');
      expect((await p.post('/api/field/files/complete', { collectionId: id, kind: 'signature' })).status).toBe(200);
      expect((await h.admin<{ uploaded_at: Date | null }>(`select uploaded_at from collection_files where collection_id = $1`, [id]))[0]!.uploaded_at).not.toBeNull();
    });

    it.each([
      ['had expired', `update sessions set created_at = created_at - interval '3 days', last_seen_at = last_seen_at - interval '3 days' where user_id = $1`],
      ['belonged to a person since deactivated', `update users set deactivated_at = now() where id = $1`],
    ])('also when that sign-in %s', async (_, change) => {
      const p = await phone([[gz, 'case_worker']]);
      const item = await handover(p, await setup(), 0);
      await order(p, 'wipe');
      await h.admin(change, [p.u.id]);
      expect((await send(p, [item])).body.items).toEqual([{ id: item.collection.id, status: 'accepted', flags: ['needs_review'] }]);
      expect((await p.post('/api/field/devices/wiped')).status).toBe(200);
    });

    it('a refusal to an ended sign-in carries no details', async () => {
      const p = await phone([[gz, 'case_worker']]);
      const item = await handover(p, await setup(), 0);
      await h.admin(`insert into user_permission_overrides (user_id, country_id, permission, effect) values ($1,$2,'distributions','revoke')`, [p.u.id, gz]);
      const refused = { id: item.collection.id, status: 'rejected', error: 'permission_denied' };
      const live = (await send(p, [item])).body.items[0];
      expect(live).toMatchObject(refused);
      expect(Object.keys(live.params)).not.toHaveLength(0);
      await order(p, 'wipe');
      expect((await send(p, [item])).body.items).toEqual([{ ...refused, params: {} }]);
    });
  });

  describe('aid recorded offline', () => {
    /** One aid record as the phone's form writes it: sadaqah cash from the pool for the head of listed family `i`. */
    const aid = (d: Dist, i = 0, over: Record<string, unknown> = {}, item: Record<string, unknown> = {}) => ({
      type: 'assistance' as const, distributionId: d.id,
      assistance: {
        id: randomUUID(), recipientId: d.recs[i]!.id, deviceTime: new Date().toISOString(),
        event: {
          personId: d.recs[i]!.head, collectedByPersonId: d.recs[i]!.head, programId, type: 'monthly_cash', method: 'cash',
          money: { amount: '50.00', currency: 'USD' }, fund: 'sadaqah', fundingSource: 'pool', eventDate: today, ...over,
        },
        ...item,
      },
    });
    const saved = async (id: string) =>
      (await h.admin<Record<string, any>>(`select *, to_char(event_date, 'YYYY-MM-DD') as day from assistance_events where id = $1`, [id]))[0]; // eslint-disable-line @typescript-eslint/no-explicit-any
    const result = async (p: Phone, item: { assistance: { id: string } }) => {
      const r = await send(p, [item]);
      expect(r.status).toBe(201);
      expect(SyncResultSchema.safeParse(r.body).success).toBe(true);
      return r.body.items[0];
    };
    const queued = async (id: string) => {
      const lead = await h.login(await h.newUser([[gz, 'country_manager']]));
      const list = await h.get('/api/money/flagged?limit=200', lead).set('x-country-id', gz).expect(200);
      return list.body.items.find((x: { id: string }) => x.id === id);
    };

    it('aid that passes every check is accepted without a flag, with the time and phone it was given on', async () => {
      const p = await phone([[gz, 'case_worker']]);
      const item = aid(await setup());
      expect(await result(p, item)).toEqual({ id: item.assistance.id, status: 'accepted' });
      const e = (await saved(item.assistance.id))!;
      expect(e).toMatchObject({ source: 'device', field_device_id: p.device, created_by: p.u.id, flag_needs_review: false, flag_duplicate: false, review_reasons: [], day: today });
      expect((e.field_device_time as Date).toISOString()).toBe(item.assistance.deviceTime);
      expect(await result(p, item)).toEqual({ id: item.assistance.id, status: 'replay' });
      expect(await queued(item.assistance.id)).toBeUndefined();
    });

    it('zakat for a person who is not eligible is saved and waits for review with the code; a replay keeps its flags', async () => {
      const p = await phone([[gz, 'case_worker']]);
      const item = aid(await setup(), 0, { fund: 'zakat' });
      expect(await result(p, item)).toEqual({ id: item.assistance.id, status: 'accepted', flags: ['needs_review'] });
      expect(await saved(item.assistance.id)).toMatchObject({ fund: 'zakat', eligibility_id: null, flag_needs_review: true, review_reasons: ['not_eligible'] });
      expect(await result(p, item)).toEqual({ id: item.assistance.id, status: 'replay', flags: ['needs_review'] });
      expect(await queued(item.assistance.id)).toMatchObject({ reviewReasons: ['not_eligible'], recordedBy: { id: p.u.id }, clockGap: false });
      // it cannot stay zakat: clearing the flag is refused, a reversal takes it out of the list
      const lead = await h.login(await h.newUser([[gz, 'country_manager']]));
      const as = (path: string, body: object) => h.post(path, lead, body).set('x-country-id', gz).set('Idempotency-Key', randomUUID());
      const no = await as(`/api/assistance-events/${item.assistance.id}/resolve`, { flag: 'needs_review', reason: 'reviewed the file' }).expect(422);
      expect(no.body.error).toBe('zakat_needs_eligibility');
      const req = await as('/api/reversals', { target: 'event', targetId: item.assistance.id, reason: 'not eligible for zakat' }).expect(201);
      expect(req.body.needs).toEqual(['country_manager']);
      await as(`/api/reversals/${req.body.id}/decision`, { decision: 'approve' }).expect(201);
      expect(await queued(item.assistance.id)).toBeUndefined();
    });

    it('every failed check is kept: a family not enrolled, a date ahead of today', async () => {
      const p = await phone([[gz, 'case_worker']]);
      const d = await setup();
      const [prog] = await h.admin<{ id: string }>(`insert into programs (code, name_ar, name_en, one_off) values ($1,'برنامج','Program',false) returning id`, [`P-${randomUUID().slice(0, 8)}`]);
      await h.admin(`insert into program_countries (program_id, country_id) values ($1,$2)`, [prog!.id, gz]);
      await h.admin(`update distributions set program_id = $2 where id = $1`, [d.id, prog!.id]);
      const tomorrow = new Date(Date.parse(today) + 86_400_000).toISOString().slice(0, 10);
      const item = aid(d, 0, { programId: prog!.id, eventDate: tomorrow });
      expect(await result(p, item)).toMatchObject({ status: 'accepted', flags: ['needs_review'] });
      const e = (await saved(item.assistance.id))!;
      expect([...e.review_reasons as string[]].sort()).toEqual(['future_date', 'not_enrolled']);
      expect(e.day).toBe(tomorrow);
    });

    it('a likely repeat is saved with the duplicate flag and a fixed reason, or the reason the staff member wrote', async () => {
      const p = await phone([[gz, 'case_worker']]);
      const d = await setup();
      const first = aid(d);
      const second = aid(d);
      const third = aid(d, 0, { duplicateReason: 'a second month was due' });
      expect(await result(p, first)).toMatchObject({ status: 'accepted' });
      expect(await result(p, second)).toEqual({ id: second.assistance.id, status: 'accepted', flags: ['duplicate'] });
      expect(await result(p, third)).toEqual({ id: third.assistance.id, status: 'accepted', flags: ['duplicate'] });
      expect(await saved(second.assistance.id)).toMatchObject({ flag_duplicate: true, duplicate_reason: 'offline_conflict', flag_needs_review: false });
      expect(await saved(third.assistance.id)).toMatchObject({ duplicate_reason: 'a second month was due' });
      expect(await result(p, second)).toEqual({ id: second.assistance.id, status: 'replay', flags: ['duplicate'] });
    });

    it.each([['behind', -80 * 3_600_000, true], ['ahead', 20 * 60_000, true], ['a day old', -24 * 3_600_000, false]] as Array<[string, number, boolean]>)(
      'a phone clock %s: the same limits as a handover', async (_name, offset, gap) => {
        const p = await phone([[gz, 'case_worker']]);
        const item = aid(await setup(), 0, {}, { deviceTime: new Date(Date.now() + offset).toISOString() });
        const flags = gap ? { flags: ['needs_review', 'clock_gap'] } : {};
        expect(await result(p, item)).toEqual({ id: item.assistance.id, status: 'accepted', ...flags });
        expect((await saved(item.assistance.id))!.review_reasons).toEqual(gap ? ['clock_gap'] : []);
        expect(await result(p, item)).toEqual({ id: item.assistance.id, status: 'replay', ...flags });
        if (gap) expect(await queued(item.assistance.id)).toMatchObject({ clockGap: true });
      });

    it('a phone that sends no time still gets its aid saved', async () => {
      const p = await phone([[gz, 'case_worker']]);
      const item = aid(await setup(), 0, {}, { deviceTime: undefined });
      expect(await result(p, item)).toEqual({ id: item.assistance.id, status: 'accepted' });
      expect(await saved(item.assistance.id)).toMatchObject({ field_device_time: null });
    });

    it('aid for a person who died since the list was made is saved for review', async () => {
      const p = await phone([[gz, 'case_worker']]);
      const d = await setup();
      await h.admin(`update persons set deceased = true where id = $1`, [d.recs[0]!.head]);
      const item = aid(d);
      expect(await result(p, item)).toMatchObject({ status: 'accepted', flags: ['needs_review'] });
      expect((await saved(item.assistance.id))!.review_reasons).toContain('person_deceased');
    });

    it('aid from a phone that was revoked since is saved for review', async () => {
      const p = await phone([[gz, 'case_worker']]);
      const item = aid(await setup());
      await h.admin(`update devices set revoked_at = now(), revoked_by = $2, revoke_reason = 'lost' where id = $1`, [p.device, issuer]);
      expect(await result(p, item)).toMatchObject({ status: 'accepted', flags: ['needs_review'] });
      expect((await saved(item.assistance.id))!.review_reasons).toEqual(['device_revoked']);
    });

    it('aid from a phone that was only ordered wiped is saved for review too', async () => {
      const p = await phone([[gz, 'case_worker']]);
      const item = aid(await setup());
      await h.admin(`update devices set wipe_requested_at = now(), wipe_requested_by = $2, wipe_reason = 'lost' where id = $1`, [p.device, issuer]);
      expect(await result(p, item)).toMatchObject({ status: 'accepted', flags: ['needs_review'] });
      expect((await saved(item.assistance.id))!.review_reasons).toEqual(['device_revoked']);
    });

    it('is refused only for a person or program that is not on that list, and for an id already used with other content', async () => {
      const p = await phone([[gz, 'case_worker']]);
      const d = await setup();
      const other = await setup();
      const stranger = aid(d, 0, { personId: other.recs[0]!.head });
      const unknown = aid(d, 0, { personId: randomUUID() });
      const program = (await h.admin<{ id: string }>(`insert into programs (code, name_ar, name_en, one_off) values ($1,'ب','Other',true) returning id`, [`P-${randomUUID().slice(0, 8)}`]))[0]!.id;
      await h.admin(`insert into program_countries (program_id, country_id) values ($1,$2)`, [program, gz]);
      for (const item of [stranger, unknown, aid(d, 0, { programId: program })]) {
        expect(await result(p, item)).toEqual({ id: item.assistance.id, status: 'rejected', error: 'assistance_not_on_list', params: {} });
        expect(await saved(item.assistance.id)).toBeUndefined();
      }
      const item = aid(d);
      expect(await result(p, item)).toMatchObject({ status: 'accepted' });
      const changed = { ...item, assistance: { ...item.assistance, event: { ...item.assistance.event, money: { amount: '60.00', currency: 'USD' } } } };
      expect(await result(p, changed)).toEqual({ id: item.assistance.id, status: 'rejected', error: 'field_assistance_conflict', params: {} });
      expect(await saved(item.assistance.id)).toMatchObject({ amount_minor: '5000' });
      const held = aid(d, 1, { fund: 'zakat', fundingSource: 'held_trust' });
      expect(await result(p, held)).toMatchObject({ status: 'rejected', error: 'held_trust_online_only' });
    });

    it('an item of the kind "other aid" can be handed over offline', async () => {
      const p = await phone([[gz, 'case_worker']]);
      const d = await setup({ items: [['other_aid', 3000]] });
      const item = await handover(p, d, 0);
      expect((await send(p, [item])).body.items).toEqual([{ id: item.collection.id, status: 'accepted' }]);
      expect(await events(item.collection.id)).toMatchObject([{ type: 'other', type_other: 'other aid', method: 'in_kind' }]);
    });

    it('a handover saved for review tells the reviewer which check failed', async () => {
      const p = await phone([[gz, 'case_worker']]);
      const d = await setup({ fundRule: 'zakat_only' });
      const item = await handover(p, d, 0);
      expect((await send(p, [item])).body.items[0]).toMatchObject({ status: 'accepted', flags: ['needs_review'] });
      const [e] = await events(item.collection.id);
      expect(e!.review_reasons).toEqual(['not_eligible']);
      expect(await queued(e!.id)).toMatchObject({ reviewReasons: ['not_eligible'], recordedBy: { id: p.u.id } });
    });
  });
});
