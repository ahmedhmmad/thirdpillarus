import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ChangesSchema, PackageChunkSchema, type PackageChunk } from '@bms/shared';
import { startHarness } from '../../../test/harness';
import { TEST_FIELD_SIGNING_KEY } from '../../config';
import { issueHubToken } from './hub-token';

type H = Awaited<ReturnType<typeof startHarness>>;
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const VERSION = '1.0.0';
const HOUR = 3_600_000;

/** The hub phone, its takeover, the supervisor PIN, and what the server does with handovers a hub relays or a supervisor approved. */
describe('field hub, supervisor PIN and relayed handovers', () => {
  let h: H;
  let gz: string, eg: string, today: string, programId: string, locationId: string, issuer: string;
  let n = 0;
  const pin = () => (++n).toString(16).padStart(64, '0');

  const phone = async (roles: Array<[string, string]>, platform = 'android') => registered(await h.newUser(roles), platform);
  /** A phone of a user (they may have several). */
  const registered = async (u: { id: string; email: string; sub: string }, platform = 'android') => {
    const device = randomUUID();
    const token = await h.loginField(u, device);
    const set = (r: ReturnType<typeof h.withOrigin>) => r.set('Authorization', `Bearer ${token}`).set('X-Device-Id', device).set('X-App-Version', VERSION).set('x-country-id', gz);
    expect((await set(h.withOrigin(h.http().post('/api/field/devices'))).send({ deviceId: device, platform, model: 'Pixel', osVersion: '14', appVersion: VERSION })).status).toBe(201);
    return { u, device, token, get: (p: string) => set(h.withOrigin(h.http().get(p))), post: (p: string, b: object = {}) => set(h.withOrigin(h.http().post(p))).send(b) };
  };
  type Phone = Awaited<ReturnType<typeof phone>>;
  const lead = () => phone([[gz, 'country_manager']]);
  const worker = () => phone([[gz, 'case_worker']]);

  /** A scheduled Gaza distribution of today, open until tomorrow, with these phones' owners on its staff. */
  async function setup(staff: Phone[], o: { count?: number; heldTrust?: boolean; country?: string } = {}) {
    const country = o.country ?? gz;
    const id = (await h.admin<Row>(`insert into distributions (country_id, ref_code, program_id, title, status, date, late_until, location_id, fund_rule, funding_source, unit, currency)
      values ($1,$2,$3,'Cash','pending',$4::date,$4::date + 1,$5,$6,$7,'household','ILS') returning id`,
    [country, `HU-${randomUUID().slice(0, 8)}`, programId, today, locationId, o.heldTrust ? 'zakat_only' : 'zakat_and_sadaqah', o.heldTrust ? 'held_trust' : 'pool']))[0]!.id as string;
    await h.admin(`insert into distribution_items (distribution_id, kind, amount_minor) values ($1,'cash',10000)`, [id]);
    await h.admin(`insert into distribution_stations (distribution_id, name, position) values ($1,'Second',2)`, [id]);
    const hh = (await h.admin<Row>(`insert into households (country_id, status, family_type, intake_source, preferred_language, ref_code)
      select $1,'active','single_mother','staff','ar', 'HH-' || $2 || '-' || g from generate_series(1, $3::int) g returning id`, [country, randomUUID().slice(0, 6), o.count ?? 3])).map((r) => r.id as string);
    await h.admin(`insert into persons (country_id, household_id, role_in_household, name_en) select $1, h, 'head', 'Head' from unnest($2::uuid[]) h`, [country, hh]);
    await h.admin(`insert into distribution_recipients (country_id, distribution_id, household_id) select $1, $2, h from unnest($3::uuid[]) h`, [country, id, hh]);
    await h.admin(`insert into digital_ids (country_id, household_id, kind, token_hash, issued_by) select $1, h, 'family', sha256(('family-' || h)::text::bytea), $3 from unnest($2::uuid[]) h`, [country, hh, issuer]);
    await h.admin(`update distributions set status = 'scheduled' where id = $1`, [id]);
    for (const p of staff) await h.admin(`insert into distribution_staff (distribution_id, user_id) values ($1,$2) on conflict do nothing`, [id, p.u.id]);
    const recs = await h.admin<Row>(`select r.id, encode(sha256(('family-' || r.household_id::text)::bytea), 'hex') as hash, (select p.id from persons p where p.household_id = r.household_id) as head
      from distribution_recipients r where r.distribution_id = $1 order by r.household_id`, [id]);
    const station = (await h.admin<Row>(`select id from distribution_stations where distribution_id = $1 and name = 'Second'`, [id]))[0]!.id as string;
    const base = `/api/field/distributions/${id}`;
    return { id, recs, station, package: `${base}/package`, changes: `${base}/changes`, pin: `${base}/supervisor-pin`, release: `${base}/supervisor-pin/release`, takeover: `${base}/supervisor-pin/takeover`, enroll: `${base}/supervisor-pin/enroll` };
  }
  type Dist = Awaited<ReturnType<typeof setup>>;
  const unassign = (d: Dist, p: Phone) => h.admin('delete from distribution_staff where distribution_id = $1 and user_id = $2', [d.id, p.u.id]);
  const demote = (p: Phone, permission = 'approve_overrides') => h.admin(`insert into user_permission_overrides (user_id, country_id, permission, effect) values ($1,$2,$3,'revoke')`, [p.u.id, gz, permission]);
  const revoke = (p: Phone) => h.admin(`update devices set revoked_at = now(), revoked_by = $2, revoke_reason = 'lost' where id = $1`, [p.device, issuer]);

  /** Downloads the list and reads its first part. */
  const download = async (p: Phone, d: Dist, hubFingerprint?: string) => {
    const r = await p.post(d.package, { ...(hubFingerprint ? { hubFingerprint } : {}) });
    expect(r.body.error).toBeUndefined();
    const chunk = await p.get(`/api/field/packages/${r.body.packageId}/chunks/0`);
    return { manifest: r.body as { packageId: string; hubToken: string; generatedAt: string }, first: PackageChunkSchema.parse(JSON.parse(chunk.text)) as PackageChunk };
  };
  const changes = async (p: Phone, d: Dist) => ChangesSchema.parse((await p.get(d.changes)).body);
  /** The supervisor issues a PIN and enrolls it on these phones. */
  const enrolled = async (supervisor: Phone, d: Dist, ...phones: Phone[]) => {
    const issued = await supervisor.post(d.pin);
    expect(issued.status).toBe(201);
    const credential = { supervisorId: supervisor.u.id, pin: issued.body.pin as string };
    for (const p of phones) expect((await p.post(d.enroll, credential)).status).toBe(200);
    return credential;
  };
  const wrongPin = (c: { pin: string }) => ({ ...c, pin: c.pin === '000000' ? '000001' : '000000' });
  const audits = (action: string, d: Dist) => h.admin<Row>(`select user_id, reason, context from audit_log where action = $1 and context ->> 'distributionId' = $2 order by id`, [action, d.id]);
  const error = (r: { status: number; body: { error?: string } }) => [r.status, r.body.error];

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    eg = h.country('EG');
    issuer = (await h.newUser([[gz, 'country_manager']])).id;
    today = (await h.admin<Row>(`select to_char((now() at time zone 'Asia/Gaza')::date, 'YYYY-MM-DD') as d`))[0]!.d;
    programId = (await h.admin<Row>(`insert into programs (code, name_ar, name_en, one_off) values ($1,'برنامج','Program',true) returning id`, [`P-${randomUUID().slice(0, 8)}`]))[0]!.id;
    await h.admin(`insert into program_countries (program_id, country_id) values ($1,$2)`, [programId, gz]);
    locationId = (await h.admin<Row>(`insert into locations (country_id, name, address, map_url) values ($1,'Hall','Main St','https://maps.google.com/?q=1,2') returning id`, [gz]))[0]!.id;
  }, 120_000);
  afterAll(() => h?.stop());

  describe('the hub in the list and in the changes', () => {
    it('is named to the staff while it can be used, and the list says why there is none', async () => {
      const [host, scanner, outsider] = [await lead(), await worker(), await worker()];
      const d = await setup([host, scanner]);
      expect((await download(scanner, d)).first).toMatchObject({ hubState: 'none' });
      expect((await changes(scanner, d)).hub).toBeNull();
      const hub = { deviceId: host.device, fingerprint: pin() };
      expect((await download(host, d, hub.fingerprint)).first).toMatchObject({ hub, hubState: 'ready' });
      expect((await download(scanner, d)).first).toMatchObject({ hub, hubState: 'ready' });
      expect((await changes(scanner, d)).hub).toEqual(hub);
      const other = (await download(outsider, d)).first;
      expect([other.hub, other.hubState, (await changes(outsider, d)).hub]).toEqual([undefined, 'not_assigned', null]);
      expect((await host.post(d.release, { fingerprint: hub.fingerprint })).status).toBe(200);
      const after = (await download(scanner, d)).first;
      expect([after.hub, after.hubState, (await changes(scanner, d)).hub]).toEqual([undefined, 'none', null]);
    });

    it('the changes name the record of each collection, so a phone knows its own', async () => {
      const scanner = await worker();
      const d = await setup([scanner]);
      const item = handover(scanner, d, 0);
      expect((await send(scanner, item)).status).toBe('accepted');
      expect((await changes(scanner, d)).collectedRecipientIds).toMatchObject([{ id: d.recs[0]!.id, collectionId: item.collection.id }]);
    });
  });

  describe('taking over the hub', () => {
    it.each<[string, (d: Dist, host: Phone) => Promise<unknown>]>([
      ['released', (d, host) => h.admin('update field_hubs set released_at = now() where device_id = $1', [host.device])],
      ['on a revoked phone', (_d, host) => revoke(host)],
      ['of a person taken off the staff list', (d, host) => unassign(d, host)],
      ['of a closed account', (_d, host) => h.admin('update users set deactivated_at = now() where id = $1', [host.u.id])],
      ['of a person who may no longer approve', (_d, host) => demote(host)],
    ])('a hub %s is no longer offered and is replaced with a PIN alone, by a lead who approves it themselves', async (_name, stop) => {
      const [host, backup, scanner] = [await lead(), await lead(), await worker()];
      const d = await setup([host, backup, scanner]);
      await download(host, d, pin());
      const credential = await enrolled(backup, d, backup);
      await stop(d, host);
      const list = (await download(scanner, d)).first;
      expect([list.hub, list.hubState, (await changes(scanner, d)).hub]).toEqual([undefined, 'none', null]);
      // starting a hub without the approval is refused with what to do
      expect(error(await backup.post(d.package, { hubFingerprint: pin() }))).toEqual([409, 'hub_takeover_needed']);
      const next = pin();
      expect(error(await backup.post(d.takeover, { ...credential, fingerprint: next }))).toEqual([200, undefined]);
      const hub = { deviceId: backup.device, fingerprint: next };
      expect((await download(scanner, d)).first).toMatchObject({ hub, hubState: 'ready' });
      expect((await changes(scanner, d)).hub).toEqual(hub);
    });

    it('a hub that is dead or lost is replaced with a PIN and a written reason, and the history and the audit log keep both', async () => {
      const [host, backup, scanner] = [await lead(), await lead(), await worker()];
      const d = await setup([host, backup, scanner]);
      const [old, next] = [pin(), pin()];
      await download(host, d, old);
      const credential = await enrolled(host, d, backup);
      const body = { ...credential, previous: old, fingerprint: next };
      expect(error(await backup.post(d.takeover, body))).toEqual([409, 'hub_in_use']);
      for (const reason of ['', '  x ', 'x'.repeat(501)]) expect((await backup.post(d.takeover, { ...body, lost: { reason } })).status).toBe(422);
      const lost = { reason: '  The hub phone fell into water  ' };
      expect(error(await scanner.post(d.takeover, { ...body, lost }))).toEqual([403, 'permission_denied']);
      expect(error(await backup.post(d.takeover, { ...wrongPin(body), ...{ previous: old, fingerprint: next, supervisorId: host.u.id }, lost }))).toEqual([403, 'pin_denied']);
      const counted = `select p.failures as pin, e.failures as phone from field_pin_enrollments e join field_supervisor_pins p using (distribution_id, supervisor_id) where e.distribution_id = $1 and e.device_id = $2`;
      expect(await h.admin(counted, [d.id, backup.device])).toEqual([{ pin: 1, phone: 1 }]); // the refusal kept the count
      expect((await changes(scanner, d)).hub).toMatchObject({ deviceId: host.device });
      const { previous: _previous, ...withoutPrevious } = body; // eslint-disable-line @typescript-eslint/no-unused-vars
      expect((await backup.post(d.takeover, { ...withoutPrevious, lost })).status).toBe(200);
      expect((await changes(host, d)).hub).toEqual({ deviceId: backup.device, fingerprint: next }); // the old phone learns it must stop
      expect(await h.admin(`select device_id, user_id, fingerprint, replaced_at is not null as replaced, replaced_reason, replaced_by_supervisor from field_hubs where distribution_id = $1 order by registered_at`, [d.id])).toEqual([
        { device_id: host.device, user_id: host.u.id, fingerprint: old, replaced: true, replaced_reason: 'The hub phone fell into water', replaced_by_supervisor: host.u.id },
        { device_id: backup.device, user_id: backup.u.id, fingerprint: next, replaced: false, replaced_reason: null, replaced_by_supervisor: null },
      ]);
      expect(await audits('field_hub_takeover', d)).toEqual([{
        user_id: backup.u.id, reason: 'The hub phone fell into water',
        context: { countryId: gz, distributionId: d.id, supervisorId: host.u.id, previousDeviceId: host.device, deviceId: backup.device, lost: true },
      }]);
    });

    it('is safe to send again, and refuses another hub than the one named, a used certificate and a phone that cannot host', async () => {
      const [host, backup, scanner] = [await lead(), await lead(), await worker()];
      const iphone = await registered(backup.u, 'ios');
      const d = await setup([host, backup, scanner]);
      const [old, next] = [pin(), pin()];
      await download(host, d, old);
      const credential = await enrolled(host, d, host, backup, iphone);
      const release = () => host.post(d.release, { fingerprint: old });
      expect([(await release()).status, (await release()).status]).toEqual([200, 200]);
      expect(await audits('field_hub_release', d)).toMatchObject([{ context: { countryId: gz, distributionId: d.id, deviceId: host.device } }]);
      const body = { ...credential, previous: old, fingerprint: next };
      expect(error(await iphone.post(d.takeover, body))).toEqual([403, 'hub_registration_denied']);
      expect(error(await backup.post(d.takeover, { ...body, previous: pin() }))).toEqual([409, 'hub_changed']);
      expect(error(await host.post(d.takeover, { ...body, fingerprint: old }))).toEqual([409, 'hub_certificate_used']);
      for (let i = 0; i < 2; i++) expect((await backup.post(d.takeover, body)).status).toBe(200);
      expect(await h.admin('select 1 from field_hubs where distribution_id = $1', [d.id])).toHaveLength(2);
      expect(await audits('field_hub_takeover', d)).toHaveLength(1);
      expect((await release()).status).toBe(200); // its first answer may have been lost
      expect((await changes(scanner, d)).hub).toMatchObject({ deviceId: backup.device });
      expect(error(await host.post(d.takeover, { ...body, previous: old, fingerprint: pin(), lost: { reason: 'cannot reach it' } }))).toEqual([409, 'hub_changed']);
    });

    it('two phones that take over at the same moment leave one hub', async () => {
      const [host, a, b] = [await lead(), await lead(), await lead()];
      const d = await setup([host, a, b]);
      const old = pin();
      await download(host, d, old);
      const credential = await enrolled(host, d, a, b);
      const lost = { reason: 'battery is dead' };
      const r = await Promise.all([a, b].map((p) => p.post(d.takeover, { ...credential, previous: old, fingerprint: pin(), lost })));
      expect(r.map((x) => x.body.error ?? 'ok').sort()).toEqual(['hub_changed', 'ok']);
      expect(await h.admin('select 1 from field_hubs where distribution_id = $1 and replaced_at is null', [d.id])).toHaveLength(1);
    });
  });

  describe('refusals name the cause', () => {
    it('for the staff list, the supervisor, the distribution and the phone', async () => {
      const [host, other, scanner] = [await lead(), await lead(), await worker()];
      const d = await setup([host, scanner]);
      const credential = await enrolled(host, d);
      expect(error(await other.post(d.pin))).toEqual([403, 'field_not_assigned']);
      expect(error(await other.post(d.enroll, credential))).toEqual([403, 'field_not_assigned']);
      expect(error(await scanner.post(d.enroll, { ...credential, supervisorId: scanner.u.id }))).toEqual([403, 'supervisor_not_allowed']);
      expect(error(await host.post(d.takeover, { ...credential, fingerprint: pin() }))).toEqual([409, 'hub_changed']); // none is registered
      expect(error(await host.post(`/api/field/distributions/${randomUUID()}/supervisor-pin`))).toEqual([404, 'distribution_not_found']);
      await download(host, d, pin());
      expect(error(await host.post(d.takeover, { ...credential, fingerprint: pin(), lost: { reason: 'testing' } }))).toEqual([409, 'pin_missing']); // not enrolled here
      await demote(host);
      expect(error(await scanner.post(d.enroll, credential))).toEqual([403, 'supervisor_not_allowed']);
      expect((await scanner.get(d.pin)).body.items).toEqual([]);
      const over = await setup([other]);
      await h.admin(`update distributions set status = 'closed' where id = $1`, [over.id]);
      expect(error(await other.post(over.pin))).toEqual([409, 'field_distribution_over']);
      // another phone of the same person: the session was not opened on it
      const second = await registered(scanner.u);
      const swapped = await h.withOrigin(h.http().post(d.enroll)).set('Authorization', `Bearer ${scanner.token}`).set('X-Device-Id', second.device)
        .set('X-App-Version', VERSION).set('x-country-id', gz).send(credential);
      expect(error(swapped)).toEqual([403, 'device_not_registered']);
    });
  });

  describe('the supervisor PIN', () => {
    it('enrolls again on the same phone with the right PIN, and still counts wrong ones', async () => {
      const [host, scanner] = [await lead(), await worker()];
      const d = await setup([host, scanner]);
      const credential = await enrolled(host, d, scanner);
      expect(error(await scanner.post(d.enroll, wrongPin(credential)))).toEqual([403, 'pin_denied']);
      const again = await scanner.post(d.enroll, credential);
      expect([again.status, again.body]).toEqual([200, { supervisorId: host.u.id }]);
      expect(await audits('field_pin_enrolled', d)).toHaveLength(1);
      expect((await scanner.get(d.pin)).body.items).toEqual([{ id: host.u.id, name: expect.any(String) }]);
      expect((await download(scanner, d)).first.supervisors).toMatchObject([{ id: host.u.id }]);
      await demote(host);
      expect((await download(scanner, d)).first.supervisors).toBeUndefined();
    });

    it('stops counting while its owner is deactivated, and counts again once a System Admin reactivates them', async () => {
      const [host, scanner] = [await lead(), await worker()];
      const d = await setup([host, scanner]);
      await enrolled(host, d, scanner);
      const admin = await h.login(await h.newUser([[gz, 'system_admin']]));
      const listed = async () => (await scanner.get(d.pin)).body.items.map((x: { id: string }) => x.id);
      await h.post(`/api/users/${host.u.id}/deactivate`, admin, {}).expect(201);
      expect(await listed()).toEqual([]);
      const { access } = (await h.get('/api/users?limit=200', admin).expect(200)).body.items.find((u: { id: string }) => u.id === host.u.id);
      await h.post(`/api/users/${host.u.id}/reactivate`, admin, { opened: access }).expect(200);
      expect(await listed()).toEqual([host.u.id]);
    });

    it('is replaced by its owner, after which every phone enrolls the new one', async () => {
      const [host, scanner] = [await lead(), await worker()];
      const d = await setup([host, scanner]);
      const old = await enrolled(host, d, scanner);
      expect(error(await host.post(d.pin))).toEqual([409, 'pin_issued']);
      expect((await host.post(d.pin, { replace: 'yes' })).status).toBe(422);
      expect(error(await scanner.post(d.pin, { replace: true }))).toEqual([403, 'permission_denied']);
      const issued = await host.post(d.pin, { replace: true });
      expect([issued.status, issued.headers['cache-control']]).toEqual([201, 'no-store']);
      const fresh = { ...old, pin: issued.body.pin as string };
      expect((await download(scanner, d)).first.supervisors).toBeUndefined();
      if (fresh.pin !== old.pin) expect(error(await scanner.post(d.enroll, old))).toEqual([403, 'pin_denied']);
      expect((await scanner.post(d.enroll, fresh)).status).toBe(200);
      expect(await audits('field_pin_replaced', d)).toMatchObject([{ user_id: host.u.id, context: { countryId: gz, distributionId: d.id, supervisorId: host.u.id } }]);
      // the answer to the very first issue was lost: replacing also works when nobody saw a PIN yet
      const other = await setup([host]);
      expect((await host.post(other.pin, { replace: true })).status).toBe(201);
    });

    it('locks after 5 wrong tries on a phone and 15 over all phones, also when they come at once; a new phone gives no new tries', async () => {
      const [host, scanner] = [await lead(), await worker()];
      const d = await setup([host, scanner]);
      const credential = await enrolled(host, d);
      const tries = async (p: Phone, count: number) => (await Promise.all(Array.from({ length: count }, () => p.post(d.enroll, wrongPin(credential))))).map((r) => r.body.error).sort();
      expect(await tries(scanner, 8)).toEqual([...Array<string>(4).fill('pin_denied'), ...Array<string>(4).fill('pin_locked')]);
      expect(error(await scanner.post(d.enroll, credential))).toEqual([423, 'pin_locked']);
      const [second, third, fourth] = [await registered(scanner.u), await registered(scanner.u), await registered(scanner.u)];
      await tries(second, 5);
      await Promise.all([tries(third, 5), tries(fourth, 5)]);
      const counted = await h.admin(`select failures, (select sum(e.failures)::int from field_pin_enrollments e where e.distribution_id = p.distribution_id) as phones from field_supervisor_pins p where distribution_id = $1`, [d.id]);
      expect(counted).toEqual([{ failures: 15, phones: 15 }]);
      expect(error(await (await registered(scanner.u)).post(d.enroll, credential))).toEqual([423, 'pin_locked_everywhere']);
      const issued = await host.post(d.pin, { replace: true });
      expect((await scanner.post(d.enroll, { ...credential, pin: issued.body.pin })).status).toBe(200);
    });
  });

  it('a Country Manager of the country reads all of it in the audit log, one of another country nothing, and no PIN data is in it', async () => {
    const [host, backup] = [await lead(), await lead()];
    const d = await setup([host, backup]);
    await download(host, d, pin());
    const credential = await enrolled(host, d, backup);
    await host.post(d.pin, { replace: true });
    await backup.post(d.enroll, credential);
    await host.post(d.release, { fingerprint: (await changes(host, d)).hub!.fingerprint });
    const read = async (country: string) => {
      const s = await h.login(await h.newUser([[country, 'country_manager']]));
      const items = (await h.get('/api/audit?limit=200', s)).body.items as Row[];
      return items.filter((i) => [i.context, i.after, i.before].some((x: Row | null) => x && (x.distributionId === d.id || x.distribution_id === d.id)));
    };
    const seen = await read(gz);
    expect(new Set(seen.map((i) => i.tableName ?? i.action))).toEqual(new Set([
      'distribution_items', 'distribution_stations', 'distribution_recipients', 'field_packages', 'field_hubs', 'field_supervisor_pins', 'field_pin_enrollments',
      'field_pin_issued', 'field_pin_enrolled', 'field_pin_replaced', 'field_hub_release',
    ].filter((x) => seen.some((i) => (i.tableName ?? i.action) === x) || x.startsWith('field_'))));
    expect(JSON.stringify(seen)).not.toMatch(new RegExp(`salt":|verifier":|"${credential.pin}"`));
    expect(await read(eg)).toEqual([]);
  });

  /** An offline handover as a phone writes it, for the i-th family. */
  const handover = (p: Phone, d: Dist, i: number, over: Row = {}) => ({
    type: 'collection', distributionId: d.id,
    collection: {
      id: randomUUID(), recipientId: d.recs[i]!.id as string, method: 'scan', mode: 'offline', deviceTime: new Date().toISOString(), collectedByPersonId: d.recs[i]!.head as string,
      identityChecked: true, receipt: 'signature', tokenHash: d.recs[i]!.hash as string, deviceId: p.device, ...over,
    },
  });
  type Item = ReturnType<typeof handover> & { relay?: object };
  const send = async (p: Phone, item: Item): Promise<{ status: string; error?: string; flags?: string[] }> => {
    const r = await p.post('/api/field/sync', { batchId: randomUUID(), deviceId: p.device, items: [item] });
    expect(r.status).toBe(201);
    return r.body.items[0];
  };
  const collection = async (id: string) => (await h.admin<Row>('select staff_user_id, device_id from collection_events where id = $1', [id]))[0];

  describe('handovers the hub relays', () => {
    /** A hub, a scanner with a fresh list, and what the hub adds when it relays one of the scanner's handovers. */
    const site = async (o: { scanner?: Phone; heldTrust?: boolean } = {}) => {
      const [hub, scanner] = [await lead(), o.scanner ?? await worker()];
      const d = await setup([hub, scanner], o);
      await download(hub, d, pin());
      const { manifest } = await download(scanner, d);
      const scope = { countryId: gz, distributionId: d.id, userId: scanner.u.id, deviceId: scanner.device, packageId: manifest.packageId };
      const relayed = (item: Item, token = manifest.hubToken): Item => ({ ...item, type: 'hub_collection', relay: { staffId: scanner.u.id, packageId: manifest.packageId, token } });
      return { hub, scanner, d, scope, relayed, token: (from: number, to: number) => issueHubToken(scope, Date.now() + from * HOUR, Date.now() + to * HOUR, TEST_FIELD_SIGNING_KEY)! };
    };
    const at = (hours: number) => ({ deviceTime: new Date(Date.now() + hours * HOUR).toISOString() });
    const review = { status: 'accepted', flags: ['needs_review'] };

    it('are accepted the next day, when the credential has ended but the handover was made in time', async () => {
      const { hub, scanner, d, relayed, token } = await site();
      const ended = token(-20, -8);
      const inTime = relayed(handover(scanner, d, 0, at(-12)), ended);
      expect(await send(hub, inTime)).toEqual({ id: inTime.collection.id, status: 'accepted' });
      expect(await collection(inTime.collection.id)).toEqual({ staff_user_id: scanner.u.id, device_id: scanner.device });
      expect(await send(hub, relayed(handover(scanner, d, 1, at(-4)), ended))).toMatchObject(review); // made after it ended
      expect(await send(hub, relayed(handover(scanner, d, 2, at(-30)), ended))).toMatchObject(review); // made before it began
      expect(await send(hub, inTime)).toMatchObject({ status: 'replay' });
    });

    it('go to review when their time is in the future', async () => {
      const { hub, scanner, d, relayed } = await site();
      expect((await send(hub, relayed(handover(scanner, d, 0, at(1)))))).toMatchObject({ status: 'accepted', flags: ['needs_review', 'clock_gap'] });
    });

    it('are refused with their own reason for a forged, foreign or too long credential, and from a phone that never was the hub', async () => {
      const { hub, scanner, d, scope, relayed, token } = await site();
      const item = handover(scanner, d, 0);
      const forged = token(-1, 5).replace(/.{10}$/, 'AAAAAAAA==');
      const foreign = issueHubToken({ ...scope, deviceId: randomUUID() }, Date.now(), Date.now() + HOUR, TEST_FIELD_SIGNING_KEY)!;
      for (const bad of [forged, foreign, 'x']) expect(await send(hub, relayed(item, bad))).toMatchObject({ status: 'rejected', error: 'relay_not_verified', params: {} });
      const other = await lead();
      await h.admin('insert into distribution_staff (distribution_id, user_id) values ($1,$2)', [d.id, other.u.id]);
      expect(await send(other, relayed(item))).toMatchObject({ status: 'rejected', error: 'hub_not_registered' });
      expect(await send(hub, relayed({ ...item, collection: { ...item.collection, mode: 'online' } }))).toMatchObject({ status: 'rejected', error: 'sync_item_invalid' });
      expect(await collection(item.collection.id)).toBeUndefined();
    });

    it('are still accepted from an earlier hub: as usual after its release, for review once it was replaced, also when its host may no longer host', async () => {
      const { hub, scanner, d, relayed } = await site();
      const backup = await lead();
      await h.admin('insert into distribution_staff (distribution_id, user_id) values ($1,$2)', [d.id, backup.u.id]);
      const credential = await enrolled(backup, d, backup);
      const before = relayed(handover(scanner, d, 0));
      await hub.post(d.release, { fingerprint: (await changes(hub, d)).hub!.fingerprint });
      expect(await send(hub, before)).toEqual({ id: before.collection.id, status: 'accepted' });
      expect((await backup.post(d.takeover, { ...credential, fingerprint: pin() })).status).toBe(200);
      expect(await send(hub, relayed(handover(scanner, d, 1)))).toMatchObject(review);
      expect(await send(hub, before)).toEqual({ id: before.collection.id, status: 'replay' });
      await unassign(d, hub);
      await demote(hub, 'distributions');
      expect(await send(hub, relayed(handover(scanner, d, 2)))).toMatchObject(review);
      // its own handovers still need the permission, and the refusal names it
      expect(await send(hub, handover(hub, d, 2))).toMatchObject({ status: 'rejected', error: 'permission_denied', params: { missingPermission: 'distributions' } });
    });

    it('keep their supervisor approval when the hub that sends them was replaced: it is audited, not called missing', async () => {
      const { hub, scanner, d, relayed } = await site();
      const backup = await lead();
      await h.admin('insert into distribution_staff (distribution_id, user_id) values ($1,$2)', [d.id, backup.u.id]);
      const credential = await enrolled(backup, d, backup, scanner);
      const other = { stationId: d.station, otherStationReason: 'Assigned station closed', supervisorId: backup.u.id };
      const item = relayed(handover(scanner, d, 0, other));
      expect((await backup.post(d.takeover, { ...credential, fingerprint: pin(), lost: { reason: 'The hub phone broke' } })).status).toBe(200);
      expect(await send(hub, item)).toMatchObject(review);
      expect((await audits('field_pin_used', d)).map((a) => a.context)).toMatchObject([{ collectionId: item.collection.id, supervisorId: backup.u.id }]);
    });

    it.each([false, true])('go to review when their author has left the staff list since (held zakat: %s)', async (heldTrust) => {
      const { hub, scanner, d, relayed } = await site({ heldTrust });
      await unassign(d, scanner);
      expect(await send(hub, relayed(handover(scanner, d, 0)))).toMatchObject(review);
    });

    it('a relayed handover whose author\'s phone is only ordered wiped waits for review', async () => {
      const { hub, scanner, d, relayed } = await site();
      await h.admin(`update devices set wipe_requested_at = now(), wipe_requested_by = $2, wipe_reason = 'lost' where id = $1`, [scanner.device, issuer]);
      expect(await send(hub, relayed(handover(scanner, d, 0)))).toMatchObject(review);
    });

    it('are taken for review, under their author, from a hub whose sign-in ended when the country was locked', async () => {
      const { hub, scanner, d, relayed } = await site();
      const admin = await h.login(await h.newUser([[eg, 'system_admin']]));
      const item = relayed(handover(scanner, d, 0));
      await h.post(`/api/countries/${gz}/lock`, admin, { reason: 'drill' }).expect(201);
      try {
        expect((await hub.get('/api/me')).status).toBe(401);
        expect(await send(hub, item)).toMatchObject({ status: 'accepted', flags: ['needs_review'] });
      } finally {
        await h.post(`/api/countries/${gz}/unlock`, admin, {}).expect(201);
      }
      expect(await h.admin<Row>(`select staff_user_id, device_id from collection_events where id = $1`, [item.collection.id])).toEqual([{ staff_user_id: scanner.u.id, device_id: scanner.device }]);
    });

    it('are accepted from an assigned person whose phone the host may not manage: a System Admin without a role in the country', async () => {
      const u = await h.newUser([[eg, 'system_admin']]);
      await h.admin(`insert into user_permission_overrides (user_id, country_id, permission, effect) values ($1,$2,'distributions','grant')`, [u.id, gz]);
      const { hub, scanner, d, relayed } = await site({ scanner: await registered(u) });
      const item = relayed(handover(scanner, d, 0));
      expect(await send(hub, item)).toEqual({ id: item.collection.id, status: 'accepted' });
      expect(await collection(item.collection.id)).toEqual({ staff_user_id: u.id, device_id: scanner.device });
    });
  });

  describe('approvals by a supervisor', () => {
    it('to work without the hub are accepted and named once in the audit log', async () => {
      const [host, scanner] = [await lead(), await worker()];
      const d = await setup([host, scanner]);
      await enrolled(host, d, scanner);
      const item = handover(scanner, d, 0, { hubBypassBy: host.u.id });
      expect(await send(scanner, item)).toEqual({ id: item.collection.id, status: 'accepted' });
      expect(await send(scanner, item)).toMatchObject({ status: 'replay' });
      expect(await audits('field_hub_bypass', d)).toEqual([{
        user_id: scanner.u.id, reason: expect.any(String),
        context: { countryId: gz, distributionId: d.id, collectionId: item.collection.id, deviceId: scanner.device, supervisorId: host.u.id, verified: true },
      }]);
    });

    it.each<[string, (d: Dist, host: Phone) => Promise<unknown>]>([
      ['was never enrolled on the phone', (d) => h.admin('delete from field_pin_enrollments where distribution_id = $1', [d.id])],
      ['left the staff list', (d, host) => unassign(d, host)],
      ['may no longer approve', (_d, host) => demote(host)],
      ['has a closed account', (_d, host) => h.admin('update users set deactivated_at = now() where id = $1', [host.u.id])],
    ])('go to review, never refused, when the supervisor %s', async (_name, stop) => {
      const [host, scanner] = [await lead(), await worker()];
      const d = await setup([host, scanner]);
      await enrolled(host, d, scanner);
      await stop(d, host);
      const bypass = handover(scanner, d, 0, { hubBypassBy: host.u.id });
      expect(await send(scanner, bypass)).toMatchObject({ status: 'accepted', flags: ['needs_review'] });
      expect(await audits('field_hub_bypass', d)).toMatchObject([{ context: { supervisorId: host.u.id, verified: false } }]);
      const station = handover(scanner, d, 1, { stationId: d.station, otherStationReason: 'Assigned station closed', supervisorId: host.u.id });
      expect(await send(scanner, station)).toMatchObject({ status: 'accepted', flags: ['needs_review'] });
    });

    it('to work without the hub are ignored where the country does not require one', async () => {
      const scanner = await worker();
      const d = await setup([scanner]);
      const settings = async (value: object) => h.admin(`update countries set settings = $2::jsonb where id = $1`, [gz, JSON.stringify(value)]);
      const before = (await h.admin<Row>('select settings from countries where id = $1', [gz]))[0]!.settings as object;
      await settings({ ...before, hubRequired: false });
      try {
        const item = handover(scanner, d, 0, { hubBypassBy: randomUUID() });
        expect(await send(scanner, item)).toEqual({ id: item.collection.id, status: 'accepted' });
        expect(await audits('field_hub_bypass', d)).toEqual([]);
      } finally {
        await settings(before);
      }
    });
  });
});
