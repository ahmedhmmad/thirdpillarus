import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ChangesSchema, FieldConfigSchema } from '@bms/shared';
import { startHarness } from '../../../test/harness';

type H = Awaited<ReturnType<typeof startHarness>>;
const VERSION = '1.0.0';

/** The changes feed (revocations, removals, collections made elsewhere, wipe) and the field settings. */
describe('field changes feed and config', () => {
  let h: H;
  let gz: string, today: string, programId: string, locationId: string, issuer: string;
  let n = 0;
  const deviceId = () => `00000000-0000-4000-8000-${(++n + 0x3000).toString(16).padStart(12, '0')}`;

  const phone = async (roles: Array<[string, string]>) => {
    const u = await h.newUser(roles);
    const device = deviceId();
    const token = await h.loginField(u, device);
    const set = (r: ReturnType<typeof h.withOrigin>) => r.set('Authorization', `Bearer ${token}`).set('X-Device-Id', device).set('X-App-Version', VERSION).set('x-country-id', gz);
    expect((await set(h.withOrigin(h.http().post('/api/field/devices'))).send({ deviceId: device, platform: 'android', model: 'Pixel', osVersion: '14', appVersion: VERSION })).status).toBe(201);
    return { u, device, get: (p: string) => set(h.withOrigin(h.http().get(p))), post: (p: string, b: object = {}) => set(h.withOrigin(h.http().post(p))).send(b) };
  };
  type Phone = Awaited<ReturnType<typeof phone>>;

  /** A pending-then-scheduled household distribution with `count` listed households, each with a family card (hash = sha256('family-' || household id)). */
  async function setup(count = 2, country = gz) {
    const place = country === gz ? locationId
      : (await h.admin<{ id: string }>(`insert into locations (country_id, name, address, map_url) values ($1,'Hall','Main St','https://maps.google.com/?q=1,2') returning id`, [country]))[0]!.id;
    const d = (await h.admin<{ id: string }>(`insert into distributions (country_id, ref_code, program_id, title, status, date, location_id, fund_rule, funding_source, unit, currency)
      values ($1,$2,$3,'Cash','pending',$4::date,$5,'zakat_and_sadaqah','pool','household','ILS') returning id`, [country, `CH-${randomUUID().slice(0, 8)}`, programId, today, place]))[0]!.id;
    await h.admin(`insert into distribution_items (distribution_id, kind, amount_minor) values ($1,'cash',10000)`, [d]);
    const hh = (await h.admin<{ id: string }>(`insert into households (country_id, status, family_type, intake_source, preferred_language, ref_code)
      select $1,'active','single_mother','staff','ar', 'HH-' || $2 || '-' || g from generate_series(1, $3::int) g returning id`, [country, randomUUID().slice(0, 6), count])).map((r) => r.id);
    await h.admin(`insert into persons (country_id, household_id, role_in_household, name_en) select $1, h, 'head', 'Head' from unnest($2::uuid[]) h`, [country, hh]);
    await h.admin(`insert into distribution_recipients (country_id, distribution_id, household_id) select $1, $2, h from unnest($3::uuid[]) h`, [country, d, hh]);
    await h.admin(`update distributions set recipients_total = $2 where id = $1`, [d, count]);
    await h.admin(`insert into digital_ids (country_id, household_id, kind, token_hash, issued_by) select $1, h, 'family', sha256(('family-' || h)::text::bytea), $3 from unnest($2::uuid[]) h`, [country, hh, issuer]);
    await h.admin(`update distributions set status = 'scheduled' where id = $1`, [d]);
    const recs = (await h.admin<{ id: string; household_id: string }>(`select id, household_id from distribution_recipients where distribution_id = $1 order by household_id`, [d]));
    return { id: d, hh, recs };
  }
  const hashOf = async (household: string) => (await h.admin<{ h: string }>(`select encode(sha256(('family-' || $1::text)::bytea), 'hex') as h`, [household]))[0]!.h;
  const changes = async (p: Phone, d: string, since?: string) => p.get(`/api/field/distributions/${d}/changes${since ? `?since=${encodeURIComponent(since)}` : ''}`);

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

  it('lists a revoked family card once; a second call with the new cursor lists nothing', async () => {
    const p = await phone([[gz, 'case_worker']]);
    const d = await setup();
    const first = await changes(p, d.id);
    expect(first.status).toBe(200);
    const parsed = ChangesSchema.parse(first.body);
    expect(parsed.revokedHashes).toEqual([]);
    await h.admin(`update digital_ids set revoked_at = now(), revoked_by = $2, revoke_reason = 'lost' where household_id = $1 and kind = 'family'`, [d.hh[0], issuer]);
    const second = await changes(p, d.id, parsed.cursor);
    expect(second.body.revokedHashes).toEqual([await hashOf(d.hh[0]!)]);
    expect(JSON.stringify(second.body)).not.toMatch(/family-|token"/);
    // Within the overlap window the same item is delivered again (the phone dedups); the cursor does not move.
    const third = await changes(p, d.id, second.body.cursor);
    expect(third.body.revokedHashes).toEqual(second.body.revokedHashes);
    expect(third.body.cursor).toBe(second.body.cursor);
    // Beyond the overlap (a cursor 10 minutes newer) it is no longer listed.
    const cur = JSON.parse(Buffer.from(second.body.cursor, 'base64url').toString('utf8')) as { r: string };
    cur.r = new Date(Date.parse(cur.r) + 600_000).toISOString().replace('Z', '000Z');
    const old = await changes(p, d.id, Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(second.body.cursor, 'base64url').toString('utf8')), r: cur.r }), 'utf8').toString('base64url'));
    expect(old.body.revokedHashes).toEqual([]);
  });

  it('lists a collection made on the web with time, station and staff name', async () => {
    const p = await phone([[gz, 'case_worker']]);
    const d = await setup();
    const c0 = (await changes(p, d.id)).body.cursor;
    const staff = await h.newUser([[gz, 'case_worker']]);
    const rec = d.recs[0]!;
    const person = (await h.admin<{ id: string }>(`select id from persons where household_id = $1`, [rec.household_id]))[0]!.id;
    const station = (await h.admin<{ id: string; name: string }>(`select id, name from distribution_stations where distribution_id = $1`, [d.id]))[0]!;
    await h.admin(`insert into collection_events (id, country_id, distribution_id, recipient_id, household_id, station_id, method, mode, staff_user_id, device_time, late, collected_by_person_id)
      values ($1,$2,$3,$4,$5,$6,'manual','online',$7, now(), false, $8)`, [randomUUID(), gz, d.id, rec.id, rec.household_id, station.id, staff.id, person]);
    const r = await changes(p, d.id, c0);
    expect(r.body.collectedRecipientIds).toHaveLength(1);
    expect(r.body.collectedRecipientIds[0]).toMatchObject({ id: rec.id, stationName: station.name, staffName: expect.stringContaining('User') });
    expect(new Date(r.body.collectedRecipientIds[0].at).getTime()).toBeGreaterThan(Date.now() - 60_000);
    expect((await changes(p, d.id, r.body.cursor)).body.collectedRecipientIds.map((x: { id: string }) => x.id)).toEqual([rec.id]);
  });

  it('lists the recipient of a reversed collection, so the phone shows waiting again; a duplicate reversed does not', async () => {
    const p = await phone([[gz, 'case_worker']]);
    const d = await setup();
    const staff = await h.newUser([[gz, 'case_worker']]);
    const rec = d.recs[0]!;
    const person = (await h.admin<{ id: string }>(`select id from persons where household_id = $1`, [rec.household_id]))[0]!.id;
    const station = (await h.admin<{ id: string }>(`select id from distribution_stations where distribution_id = $1`, [d.id]))[0]!.id;
    const id = randomUUID();
    await h.admin(`insert into collection_events (id, country_id, distribution_id, recipient_id, household_id, station_id, method, mode, staff_user_id, device_time, late, collected_by_person_id)
      values ($1,$2,$3,$4,$5,$6,'manual','online',$7, now(), false, $8)`, [id, gz, d.id, rec.id, rec.household_id, station, staff.id, person]);
    const c0 = (await changes(p, d.id)).body.cursor;
    expect((await changes(p, d.id, c0)).body.reversedRecipientIds).toEqual([]);
    await h.admin(`insert into collection_reversals (country_id, collection_id, reversal_event_ids, reason, created_by) values ($1,$2,array[gen_random_uuid()],'wrong family',$3)`, [gz, id, issuer]);
    await h.admin(`update collection_events set reversed = true where id = $1`, [id]);
    const r = await changes(p, d.id, c0);
    expect(ChangesSchema.parse(r.body).reversedRecipientIds).toEqual([rec.id]);
    expect(r.body.collectedRecipientIds).toEqual([]); // a reversed collection is not "collected"
    // listed again inside the overlap window (the phone applies it idempotently)
    expect((await changes(p, d.id, r.body.cursor)).body.reversedRecipientIds).toEqual([rec.id]);
  });

  it('lists a reversal only while the family has no standing collection, whichever of its collections was reversed last', async () => {
    const p = await phone([[gz, 'case_worker']]);
    const d = await setup();
    const staff = await h.newUser([[gz, 'case_worker']]);
    const rec = d.recs[0]!;
    const person = (await h.admin<{ id: string }>(`select id from persons where household_id = $1`, [rec.household_id]))[0]!.id;
    const station = (await h.admin<{ id: string }>(`select id from distribution_stations where distribution_id = $1`, [d.id]))[0]!.id;
    const collect = async (duplicate = false) => {
      const id = randomUUID();
      await h.admin(`insert into collection_events (id, country_id, distribution_id, recipient_id, household_id, station_id, method, mode, staff_user_id, device_time, late, collected_by_person_id, duplicate, override_reason)
        values ($1,$2,$3,$4,$5,$6,'manual','online',$7, now(), false, $8, $9::boolean, case when $9::boolean then 'offline_conflict' end)`, [id, gz, d.id, rec.id, rec.household_id, station, staff.id, person, duplicate]);
      return id;
    };
    const reverse = async (id: string) => {
      await h.admin(`insert into collection_reversals (country_id, collection_id, reversal_event_ids, reason, created_by) values ($1,$2,array[gen_random_uuid()],'wrong family',$3)`, [gz, id, issuer]);
      await h.admin(`update collection_events set reversed = true where id = $1`, [id]);
    };
    const c0 = (await changes(p, d.id)).body.cursor as string;
    const reversals = async () => ChangesSchema.parse((await changes(p, d.id, c0)).body).reversals;
    const reversed = async () => {
      const b = (await changes(p, d.id, c0)).body;
      expect(b.reversals.map((x: { id: string }) => x.id)).toEqual(b.reversedRecipientIds);
      return b.reversedRecipientIds as string[];
    };

    const first = await collect();
    const second = await collect(true);
    await reverse(first);
    expect(await reversed()).toEqual([]); // the second collection still stands
    await reverse(second);
    expect(await reversed()).toEqual([rec.id]); // nothing stands any more, though the last one reversed was a duplicate
    const before = await reversals();
    expect(await reversals()).toEqual(before); // the same reversal read again is recognisable as the same
    const corrected = await collect();
    expect(await reversed()).toEqual([]); // the phone must not undo the corrected collection when an old reversal is read again
    await reverse(corrected);
    expect(await reversed()).toEqual([rec.id]);
    // the family is listed once, by its newest reversal: a phone that applied the earlier one sees that this is another
    const newest = (await h.admin<{ id: string; at: Date }>(`select id, created_at as at from collection_reversals where collection_id = $1`, [corrected]))[0]!;
    expect(await reversals()).toEqual([{ id: rec.id, reversalId: newest.id, at: newest.at.toISOString() }]);
    expect(before![0]!.reversalId).not.toBe(newest.id);
  });

  it('refuses a cursor it did not make with invalid_cursor and a clear message', async () => {
    const p = await phone([[gz, 'case_worker']]);
    const d = await setup();
    const r = await changes(p, d.id, 'not-a-cursor');
    expect(r.status).toBe(400);
    expect(r.body).toMatchObject({ error: 'invalid_cursor' });
  });

  it('lists a recipient removed from the list', async () => {
    const p = await phone([[gz, 'case_worker']]);
    const d = await setup();
    const c0 = (await changes(p, d.id)).body.cursor;
    await h.admin(`update distribution_recipients set status = 'removed' where id = $1`, [d.recs[1]!.id]);
    const r = await changes(p, d.id, c0);
    expect(r.body.removedRecipientIds).toEqual([d.recs[1]!.id]);
    expect((await changes(p, d.id, r.body.cursor)).body.removedRecipientIds).toEqual([d.recs[1]!.id]);
  });

  it('still delivers a revocation that commits after a later one was read (late commit)', async () => {
    const p = await phone([[gz, 'case_worker']]);
    const d = await setup();
    const c0 = (await changes(p, d.id)).body.cursor;
    const a = new pg.Client({ connectionString: h.db.url });
    await a.connect();
    try {
      // A starts first (stamp t1) and stays open; B starts later (stamp t2 > t1) and commits; the feed reads B only.
      await a.query('begin');
      await a.query(`update digital_ids set revoked_at = now(), revoked_by = $2, revoke_reason = 'lost' where household_id = $1 and kind = 'family'`, [d.hh[0], issuer]);
      await h.admin(`update digital_ids set revoked_at = now(), revoked_by = $2, revoke_reason = 'lost' where household_id = $1 and kind = 'family'`, [d.hh[1], issuer]);
      const mid = await changes(p, d.id, c0);
      expect(mid.body.revokedHashes).toEqual([await hashOf(d.hh[1]!)]);
      await a.query('commit');
      const next = await changes(p, d.id, mid.body.cursor);
      expect([...next.body.revokedHashes].sort()).toEqual([await hashOf(d.hh[0]!), await hashOf(d.hh[1]!)].sort());
    } finally {
      await a.query('rollback').catch(() => undefined);
      await a.end();
    }
  });

  it('gives the status, and wipe "distribution" for a closed one', async () => {
    const p = await phone([[gz, 'case_worker']]);
    const d = await setup();
    const open = await changes(p, d.id);
    expect(open.body.distribution).toMatchObject({ status: 'scheduled' });
    expect(open.body.wipe).toBeUndefined();
    await h.admin(`update distributions set status = 'cancelled' where id = $1`, [d.id]);
    const r = await changes(p, d.id, open.body.cursor);
    expect(r.body).toMatchObject({ distribution: { status: 'cancelled' }, wipe: 'distribution', wipeReason: 'closed' });
  });

  it('gives the title, date and place as they are now, so a phone follows an edit made after its download', async () => {
    const p = await phone([[gz, 'case_worker']]);
    const d = await setup();
    const first = await changes(p, d.id);
    const [l] = await h.admin<{ id: string }>(`insert into locations (country_id, name, address, map_url) values ($1,'School','Sea St','https://maps.google.com/?q=1,2') returning id`, [gz]);
    await h.admin(`update distributions set title = 'Moved', location_id = $2 where id = $1`, [d.id, l!.id]);
    const [{ d: date }] = (await h.admin<{ d: string }>(`select to_char(date, 'YYYY-MM-DD') as d from distributions where id = $1`, [d.id])) as [{ d: string }];
    const r = await changes(p, d.id, first.body.cursor);
    expect(r.body.distribution).toMatchObject({ status: 'scheduled', title: 'Moved', date, location: { name: 'School', address: 'Sea St' } });
  });

  it('gives the name families may see, never the private name of the program', async () => {
    const p = await phone([[gz, 'case_worker']]);
    const d = await setup();
    const [x] = await h.admin<{ id: string }>(`insert into programs (code, name_ar, name_en, public_name_ar, public_name_en, one_off) values ($1,'مساعدة لمرضى السرطان','Cash – Cancer Patients','مساعدة عامة','General Assistance',true) returning id`, [`P-${randomUUID().slice(0, 8)}`]);
    await h.admin(`insert into program_countries (program_id, country_id) values ($1,$2)`, [x!.id, gz]);
    await h.admin(`update distributions set program_id = $2, title = 'Cash – Cancer Patients – January' where id = $1`, [d.id, x!.id]);
    expect((await changes(p, d.id)).body.distribution.title).toBe('General Assistance – January');
  });

  it('gives wipe "distribution" when the country is locked down', async () => {
    const admin = await phone([[gz, 'system_admin'], [gz, 'country_manager']]);
    const d = await setup();
    await h.admin(`update countries set locked_at = now() where id = $1`, [gz]);
    try {
      const r = await changes(admin, d.id);
      expect(r.status).toBe(200);
      expect(r.body.wipe).toBe('distribution');
    } finally {
      await h.admin(`update countries set locked_at = null where id = $1`, [gz]);
    }
  });

  it('a closed distribution in a locked country says lockdown, which wins over closed', async () => {
    const admin = await phone([[gz, 'system_admin'], [gz, 'country_manager']]);
    const d = await setup();
    await h.admin(`update distributions set status = 'closed' where id = $1`, [d.id]);
    await h.admin(`update countries set locked_at = now() where id = $1`, [gz]);
    try {
      const r = await changes(admin, d.id);
      expect(r.body).toMatchObject({ wipe: 'distribution', wipeReason: 'lockdown' });
    } finally {
      await h.admin(`update countries set locked_at = null where id = $1`, [gz]);
    }
  });

  it('refuses a phone with a wipe order: 410 device_wipe', async () => {
    const p = await phone([[gz, 'case_worker']]);
    const d = await setup();
    await h.admin(`update devices set wipe_requested_at = now(), wipe_requested_by = $2, wipe_reason = 'lost' where id = $1`, [p.device, issuer]);
    const r = await changes(p, d.id);
    expect(r.status).toBe(410);
    expect(r.body.error).toBe('device_wipe');
  });

  it('is 404 for a distribution of another country or none, and records the last pull of a downloaded package', async () => {
    const p = await phone([[gz, 'case_worker']]);
    expect((await changes(p, randomUUID())).status).toBe(404);
    const d = await setup();
    const pkg = await p.post(`/api/field/distributions/${d.id}/package`);
    expect(pkg.status).toBe(201);
    await changes(p, d.id);
    const row = (await h.admin<{ last_pulled_at: Date | null }>(`select last_pulled_at from field_packages where id = $1`, [pkg.body.packageId]))[0]!;
    expect(row.last_pulled_at).not.toBeNull();
  });

  describe('a locked country, on a phone that downloaded a list there', () => {
    const lockdown = { revokedHashes: [], removedRecipientIds: [], reversedRecipientIds: [], collectedRecipientIds: [], hub: null, wipe: 'distribution', wipeReason: 'lockdown' };
    let wb: string, lock: (on: boolean) => Promise<void>;
    beforeAll(async () => {
      wb = h.country('WB');
      const admin = await h.login(await h.newUser([[gz, 'system_admin']]));
      lock = async (on) => { await h.post(`/api/countries/${gz}/${on ? 'lock' : 'unlock'}`, admin, on ? { reason: 'drill' } : {}).expect(201); };
    });
    const locked = async (run: () => Promise<void>) => {
      await lock(true);
      try { await run(); } finally { await lock(false); }
    };
    const inCountry = (p: Phone, d: string, country: string, since?: string) =>
      p.get(`/api/field/distributions/${d}/changes${since ? `?since=${encodeURIComponent(since)}` : ''}`).set('x-country-id', country);
    const download = async (p: Phone, d: string, country = gz) => {
      const r = await p.post(`/api/field/distributions/${d}/package`).set('x-country-id', country);
      expect(r.status).toBe(201);
      return r.body.packageId as string;
    };
    const lastPull = async (id: string) => (await h.admin<{ t: Date | null }>(`select last_pulled_at as t from field_packages where id = $1`, [id]))[0]!.t;

    it('someone who also works elsewhere is told to delete that list, whatever the cursor; their other country goes on', async () => {
      const p = await phone([[gz, 'case_worker'], [wb, 'case_worker']]);
      const [d, other] = [await setup(), await setup(2, wb)];
      const pkg = await download(p, d.id);
      await download(p, other.id, wb);
      const cursor = (await changes(p, d.id)).body.cursor as string;
      const pulled = await lastPull(pkg);
      await locked(async () => {
        const r = await changes(p, d.id, cursor);
        expect(r.status).toBe(200);
        expect(r.body).toEqual({ cursor, ...lockdown });
        ChangesSchema.parse(r.body);
        const first = await inCountry(p, d.id, gz.toUpperCase());
        expect(first.body).toEqual({ cursor: expect.any(String), ...lockdown });
        expect((await changes(p, d.id, 'not-a-cursor')).body).toEqual({ cursor: 'not-a-cursor', ...lockdown });
        expect(await lastPull(pkg)).toEqual(pulled); // it was not a pull
        const open = await inCountry(p, other.id, wb);
        expect(open.body.distribution).toMatchObject({ status: 'scheduled' });
        expect(open.body.wipe).toBeUndefined();
      });
      expect((await changes(p, d.id, cursor)).body).toMatchObject({ distribution: { status: 'scheduled' } });
      expect((await changes(p, d.id)).body.wipe).toBeUndefined();
      await download(p, d.id);
    });

    it('a list never downloaded there, or none at all, is the same 404; so is a list downloaded in another country', async () => {
      const p = await phone([[gz, 'case_worker'], [wb, 'case_worker']]);
      const [d, other] = [await setup(), await setup(2, wb)];
      await download(p, other.id, wb);
      await locked(async () => {
        const never = await changes(p, d.id);
        const none = await changes(p, randomUUID());
        const elsewhere = await changes(p, other.id);
        expect(never.status).toBe(404);
        for (const r of [none, elsewhere]) expect([r.status, r.body]).toEqual([404, never.body]);
      });
    });

    it('someone else\'s download is not theirs, and without a role there the country is refused as before', async () => {
      const [p, q] = [await phone([[gz, 'case_worker'], [wb, 'case_worker']]), await phone([[gz, 'case_worker'], [wb, 'case_worker']])];
      const outsider = await phone([[wb, 'case_worker']]);
      const d = await setup();
      await download(p, d.id);
      await locked(async () => {
        expect((await changes(q, d.id)).status).toBe(404);
        const r = await changes(outsider, d.id);
        expect([r.status, r.body.error]).toEqual([403, 'country_not_allowed']);
      });
    });

    it('an outdated app hears it too; in an open country it must still update first', async () => {
      const p = await phone([[gz, 'case_worker'], [wb, 'case_worker']]);
      const [d, other] = [await setup(), await setup(2, wb)];
      await download(p, d.id);
      await download(p, other.id, wb);
      await locked(async () => {
        process.env.FIELD_APP_MIN_VERSION = '1.2.0';
        try {
          expect((await changes(p, d.id)).body).toMatchObject(lockdown);
          expect((await p.get(`/api/field/distributions/${d.id}/changes`).set('X-App-Version', 'unreadable')).body).toMatchObject(lockdown);
          expect((await inCountry(p, other.id, wb)).status).toBe(426);
        } finally {
          delete process.env.FIELD_APP_MIN_VERSION;
        }
      });
    });
  });

  it('answers the field config', async () => {
    const p = await phone([[gz, 'case_worker']]);
    const r = await p.get('/api/field/config');
    expect(r.status).toBe(200);
    expect(FieldConfigSchema.parse(r.body)).toMatchObject({ onlineTimeoutMs: 3000, packageMaxAgeHours: 24, changesIntervalSeconds: 60 });
  });
});
