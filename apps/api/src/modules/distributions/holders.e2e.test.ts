import 'reflect-metadata';
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ChangesSchema, PackageChunkSchema, PackageManifestSchema } from '@bms/shared';
import { startHarness, type Session } from '../../../test/harness';
import { DB_TOKEN } from '../../platform/db';
import { withTxOn } from '../../platform/tx';
import { TokensService } from './tokens.service';

type H = Awaited<ReturnType<typeof startHarness>>;
const VERSION = '1.0.0';
const sha = (t: string) => createHash('sha256').update(t).digest('hex');

/** Card holders (head and spouse), the digital kind, and how a scan, a phone package and the changes feed treat them (Phase 4b, Task 10). */
describe('card holders and digital IDs', () => {
  let h: H;
  let gz: string, today: string, programId: string, locationId: string;
  let worker: Session, manager: Session, managerId: string;
  let n = 0;
  const deviceId = () => `00000000-0000-4000-8000-${String(++n + 0xa000).toString(16).padStart(12, '0')}`;
  const inC = <T extends { set(k: string, v: string): T }>(r: T) => r.set('x-country-id', gz);
  const setSpouseCards = (on: boolean) => h.admin(`update countries set settings = coalesce(settings, '{}'::jsonb) || $2::jsonb where id = $1`, [gz, JSON.stringify({ spouseCards: on })]);

  type Fam = { hh: string; head: string; spouse: string };
  /** A household with a living head (Amal) and spouse (Samir). */
  async function household(): Promise<Fam> {
    const [hh] = await h.admin<{ id: string }>(
      `insert into households (country_id, status, family_type, intake_source, preferred_language, ref_code) values ($1,'active','two_parents','staff','ar',$2) returning id`, [gz, `HH-${randomUUID().slice(0, 8)}`]);
    const [head] = await h.admin<{ id: string }>(`insert into persons (country_id, household_id, role_in_household, name_en) values ($1,$2,'head','Amal') returning id`, [gz, hh!.id]);
    const [spouse] = await h.admin<{ id: string }>(`insert into persons (country_id, household_id, role_in_household, name_en) values ($1,$2,'spouse','Samir') returning id`, [gz, hh!.id]);
    return { hh: hh!.id, head: head!.id, spouse: spouse!.id };
  }
  type Cards = { tokenId: string; token: string; holder: { personId: string; role: string } | null; cards: { tokenId: string; token: string; holder: { personId: string; role: string; name: string } | null }[] };
  const issue = async (hh: string, body: object = {}): Promise<Cards> => (await inC(h.post(`/api/households/${hh}/family-token`, worker, body)).expect(201)).body;
  const live = (hh: string, kind = 'family') => h.admin<{ id: string; holder_person_id: string | null; holder_role: string | null }>(`select id, holder_person_id, holder_role from digital_ids where household_id = $1 and kind = $2 and revoked_at is null order by issued_at`, [hh, kind]);

  async function distributionWith(families: Fam[]): Promise<{ id: string; recs: Record<string, string>; station: string }> {
    const d = (await h.admin<{ id: string }>(`insert into distributions (country_id, ref_code, program_id, title, status, date, location_id, fund_rule, funding_source, unit, currency)
      values ($1,$2,$3,'Cash','pending',$4::date,$5,'zakat_and_sadaqah','pool','household','ILS') returning id`, [gz, `HD-${randomUUID().slice(0, 8)}`, programId, today, locationId]))[0]!.id;
    await h.admin(`insert into distribution_items (distribution_id, kind, amount_minor) values ($1,'cash',10000)`, [d]);
    await h.admin(`insert into distribution_recipients (country_id, distribution_id, household_id) select $1, $2, h from unnest($3::uuid[]) h`, [gz, d, families.map((f) => f.hh)]);
    await h.admin(`update distributions set recipients_total = $2, status = 'scheduled' where id = $1`, [d, families.length]);
    const recs = await h.admin<{ id: string; household_id: string; station_id: string }>(`select id, household_id, station_id from distribution_recipients where distribution_id = $1`, [d]);
    return { id: d, recs: Object.fromEntries(recs.map((r) => [r.household_id, r.id])), station: recs[0]!.station_id };
  }
  const scan = (d: string, token: string) => inC(h.post(`/api/distributions/${d}/scan`, worker, { token }));
  const collect = (d: string, recipientId: string, by: string) => inC(h.post(`/api/distributions/${d}/collections`, worker, {
    id: randomUUID(), recipientId, method: 'scan', mode: 'online', deviceTime: new Date().toISOString(), collectedByPersonId: by, identityChecked: true, receipt: 'signature',
  }));

  const phone = async () => {
    const u = await h.newUser([[gz, 'case_worker']]);
    const device = deviceId();
    const token = await h.loginField(u, device);
    const set = (r: ReturnType<typeof h.withOrigin>) => r.set('Authorization', `Bearer ${token}`).set('X-Device-Id', device).set('X-App-Version', VERSION).set('x-country-id', gz);
    expect((await set(h.withOrigin(h.http().post('/api/field/devices'))).send({ deviceId: device, platform: 'android', model: 'Pixel', osVersion: '14', appVersion: VERSION })).status).toBe(201);
    return { u, device, get: (p: string) => set(h.withOrigin(h.http().get(p))), post: (p: string, b: object = {}) => set(h.withOrigin(h.http().post(p))).send(b) };
  };
  type Phone = Awaited<ReturnType<typeof phone>>;
  const handover = (p: Phone, recipientId: string, by: string, token: string) => ({
    type: 'collection' as const,
    distributionId: '',
    collection: { id: randomUUID(), recipientId, method: 'scan', mode: 'offline', deviceTime: new Date().toISOString(), collectedByPersonId: by, identityChecked: true, receipt: 'signature', tokenHash: sha(token), deviceId: p.device },
  });

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    today = (await h.admin<{ d: string }>(`select to_char((now() at time zone 'Asia/Gaza')::date, 'YYYY-MM-DD') as d`))[0]!.d;
    const mgr = await h.newUser([[gz, 'country_manager']]);
    managerId = mgr.id;
    manager = await h.login(mgr);
    worker = await h.login(await h.newUser([[gz, 'case_worker']]));
    programId = (await h.admin<{ id: string }>(`insert into programs (code, name_ar, name_en, one_off) values ($1,'برنامج','Program',true) returning id`, [`P-${randomUUID().slice(0, 8)}`]))[0]!.id;
    await h.admin(`insert into program_countries (program_id, country_id) values ($1,$2)`, [programId, gz]);
    locationId = (await inC(h.post('/api/locations', manager, { name: 'Hall', address: 'Main St', mapUrl: 'https://maps.google.com/?q=1,2' })).expect(201)).body.id;
  }, 120_000);
  afterAll(() => h?.stop());

  it('spouseCards false -> only the head card is issued; naming the spouse is refused with why', async () => {
    await setSpouseCards(false);
    const f = await household();
    const r = await issue(f.hh);
    expect(r.cards).toHaveLength(1);
    expect(r.holder).toMatchObject({ personId: f.head, role: 'head', name: 'Amal' });
    expect(await live(f.hh)).toMatchObject([{ holder_person_id: f.head, holder_role: 'head' }]);
    const refused = await inC(h.post(`/api/households/${f.hh}/family-token`, worker, { holderPersonId: f.spouse })).expect(422);
    expect(refused.body.error).toBe('spouse_cards_off');
  });

  it('spouseCards true -> one card per head and spouse; reissuing the head leaves the spouse card valid', async () => {
    await setSpouseCards(true);
    const f = await household();
    const r = await issue(f.hh);
    expect(r.cards.map((c) => c.holder?.role)).toEqual(['head', 'spouse']);
    expect(await live(f.hh)).toHaveLength(2);
    const again = await issue(f.hh, { holderPersonId: f.head });
    const now = await live(f.hh);
    expect(now).toHaveLength(2);
    expect(now.map((x) => x.id)).toContain(r.cards[1]!.tokenId);
    expect(now.map((x) => x.id)).toContain(again.tokenId);
    expect(now.map((x) => x.id)).not.toContain(r.cards[0]!.tokenId);
    // a child cannot hold a card
    const [kid] = await h.admin<{ id: string }>(`insert into persons (country_id, household_id, role_in_household, name_en) values ($1,$2,'child','Kid') returning id`, [gz, f.hh]);
    expect((await inC(h.post(`/api/households/${f.hh}/family-token`, worker, { holderPersonId: kid!.id })).expect(422)).body.error).toBe('holder_invalid');
  });

  it('head and spouse cards for one household: scanning either records one collection for the household; the second scan is "already collected" naming who collected', async () => {
    await setSpouseCards(true);
    const f = await household();
    const cards = (await issue(f.hh)).cards;
    const d = await distributionWith([f]);
    const headScan = await scan(d.id, cards[0]!.token).expect(200);
    expect(headScan.body).toMatchObject({ result: 'on_list', recipient: { holder: { personId: f.head, name: 'Amal', role: 'head' }, collector: { id: f.head, name: 'Amal' } } });
    const spouseScan = await scan(d.id, cards[1]!.token).expect(200);
    expect(spouseScan.body).toMatchObject({ result: 'on_list', recipient: { holder: { personId: f.spouse, name: 'Samir', role: 'spouse' }, collector: { id: f.spouse, name: 'Samir' } } });
    expect(spouseScan.body.recipient.id).toBe(headScan.body.recipient.id);
    // the spouse collects on their own card: the collector recorded is the holder
    await collect(d.id, d.recs[f.hh]!, f.spouse).expect(201);
    expect((await h.admin<{ c: string }>(`select collected_by_person_id as c from collection_events where recipient_id = $1`, [d.recs[f.hh]]))[0]!.c).toBe(f.spouse);
    const second = await scan(d.id, cards[0]!.token).expect(200);
    expect(second.body.result).toBe('already_collected');
    expect(second.body.previous).toMatchObject({ collectedByName: 'Samir' });
    expect((await h.admin<{ n: string }>(`select count(*)::text as n from collection_events where recipient_id = $1`, [d.recs[f.hh]]))[0]!.n).toBe('1');
  });

  it('a digital ID scans like a family card, with its holder; a revoked one answers revoked with no household details', async () => {
    await setSpouseCards(true);
    const f = await household();
    const d = await distributionWith([f]);
    const tokens = h.app.get(TokensService);
    const apiDb = h.app.get(DB_TOKEN);
    const ctx = { userId: managerId, countryIds: [gz], requestId: randomUUID() };
    const digital = await withTxOn(apiDb, ctx, (tx) => tokens.issueDigital(tx, f.hh, f.spouse));
    expect(digital.token).toMatch(/^tp1\.[A-Za-z0-9_-]{43}$/);
    const ok = await scan(d.id, digital.token).expect(200);
    expect(ok.body).toMatchObject({ result: 'on_list', recipient: { holder: { personId: f.spouse, role: 'spouse' } } });
    expect(await withTxOn(apiDb, ctx, (tx) => tokens.revokeDigital(tx, f.hh, f.spouse, 'lost phone'))).toBe(1);
    const revoked = await scan(d.id, digital.token).expect(200);
    expect(revoked.body).toEqual({ result: 'revoked' });
  });

  it('revealDigital is audited, never writes the plaintext to the audit log, and refuses for revoked tokens', async () => {
    await setSpouseCards(true);
    const f = await household();
    const tokens = h.app.get(TokensService);
    const apiDb = h.app.get(DB_TOKEN);
    const ctx = { userId: managerId, countryIds: [gz], requestId: randomUUID() };
    const digital = await withTxOn(apiDb, ctx, (tx) => tokens.issueDigital(tx, f.hh, f.head));
    const [row] = await h.admin<{ token_ciphertext: Buffer; token_hash: Buffer }>(`select token_ciphertext, token_hash from digital_ids where id = $1`, [digital.id]);
    expect(row!.token_ciphertext.length).toBeGreaterThan(20);
    expect(row!.token_ciphertext.includes(Buffer.from(digital.token))).toBe(false);
    expect(row!.token_hash.toString('hex')).toBe(sha(digital.token));
    expect(await withTxOn(apiDb, ctx, (tx) => tokens.revealDigital(tx, digital.id, { householdId: f.hh, countryIds: [gz] }))).toBe(digital.token);
    const audit = await h.admin<{ context: { digitalIdId: string }; text: string }>(`select context, audit_log::text as text from audit_log where action = 'digital_id_reveal' and context->>'digitalIdId' = $1`, [digital.id]);
    expect(audit).toHaveLength(1);
    expect(audit[0]!.text).not.toContain(digital.token.slice(4));
    for (const t of ['digital_ids', 'audit_log']) expect(await h.admin(`select 1 from ${t} x where x::text like $1`, [`%${digital.token.slice(4)}%`])).toHaveLength(0);
    // a printed family card has no stored copy: it cannot be revealed
    const fam = await withTxOn(apiDb, ctx, (tx) => tokens.issueFamily(tx, f.hh));
    await expect(withTxOn(apiDb, ctx, (tx) => tokens.revealDigital(tx, fam.tokenId, { householdId: f.hh, countryIds: [gz] }))).rejects.toMatchObject({ response: { error: 'digital_id_not_found' } });
    await withTxOn(apiDb, ctx, (tx) => tokens.revokeDigital(tx, f.hh, undefined, 'replaced'));
    await expect(withTxOn(apiDb, ctx, (tx) => tokens.revealDigital(tx, digital.id, { householdId: f.hh, countryIds: [gz] }))).rejects.toMatchObject({ response: { error: 'token_revoked' } });
    // another household or another country is the same answer as a missing ID
    await expect(withTxOn(apiDb, ctx, (tx) => tokens.revealDigital(tx, digital.id, { householdId: randomUUID(), countryIds: [gz] }))).rejects.toMatchObject({ response: { error: 'digital_id_not_found' } });
    await expect(withTxOn(apiDb, ctx, (tx) => tokens.revealDigital(tx, digital.id, { householdId: f.hh, countryIds: [randomUUID()] }))).rejects.toMatchObject({ response: { error: 'digital_id_not_found' } });
    expect(await h.admin(`select 1 from audit_log where action = 'digital_id_reveal' and context->>'digitalIdId' = $1`, [digital.id])).toHaveLength(1);
    // the ciphertext is bound to its row: another row's context does not open it
    const ids = h.app.get(TokensService)['ids'];
    await expect(ids.open(row!.token_ciphertext, `token:digital:${randomUUID()}`)).rejects.toThrow();
  });

  it('existing family tokens from before 0054 still scan (no holder, nothing revoked)', async () => {
    const f = await household();
    const d = await distributionWith([f]);
    const old = 'legacy-family-card';
    await h.admin(`insert into digital_ids (country_id, household_id, kind, token_hash, issued_by) values ($1,$2,'family', sha256($3::bytea), $4)`, [gz, f.hh, old, managerId]);
    const res = await scan(d.id, old).expect(200);
    expect(res.body.result).toBe('on_list');
    // no holder column on the old row: the scan names the head as collector, as before
    expect(res.body.recipient.holder).toBeUndefined();
    expect(res.body.recipient.collector).toEqual({ id: f.head, name: 'Amal' });
  });

  it('with two head candidates the default holder is the one 0054 backfilled, so a reissue retires the legacy card', async () => {
    await setSpouseCards(false);
    const f = await household();
    const [second] = await h.admin<{ id: string }>(`insert into persons (country_id, household_id, role_in_household, name_en) values ($1,$2,'head','Other') returning id`, [gz, f.hh]);
    const lowest = [f.head, second!.id].sort()[0]!;
    await h.admin(`insert into digital_ids (country_id, household_id, kind, token_hash, issued_by, holder_person_id, holder_role)
      values ($1,$2,'family', sha256('legacy-two-heads'::bytea), $3, $4, 'head')`, [gz, f.hh, managerId, lowest]);
    const r = await issue(f.hh);
    expect(r.holder!.personId).toBe(lowest);
    expect(await live(f.hh)).toHaveLength(1);
  });

  describe('offline', () => {
    it('two holders, two phones offline: the second becomes a collected-twice exception, not a second collection', async () => {
      await setSpouseCards(true);
      const f = await household();
      const [headCard, spouseCard] = (await issue(f.hh)).cards;
      const d = await distributionWith([f]);
      const a = await phone();
      const b = await phone();
      const first = handover(a, d.recs[f.hh]!, f.head, headCard!.token);
      const second = handover(b, d.recs[f.hh]!, f.spouse, spouseCard!.token);
      first.distributionId = d.id;
      second.distributionId = d.id;
      const sa = await a.post('/api/field/sync', { batchId: randomUUID(), deviceId: a.device, items: [first] });
      expect(sa.body.items).toEqual([{ id: first.collection.id, status: 'accepted' }]);
      const sb = await b.post('/api/field/sync', { batchId: randomUUID(), deviceId: b.device, items: [second] });
      expect(sb.body.items).toEqual([{ id: second.collection.id, status: 'duplicate' }]);
      const rows = await h.admin<{ id: string; duplicate: boolean }>(`select id, duplicate from collection_events where recipient_id = $1 order by received_at`, [d.recs[f.hh]]);
      expect(rows.map((r) => r.duplicate)).toEqual([false, true]);
      expect((await h.admin<{ n: number }>(`select recipients_collected as n from distributions where id = $1`, [d.id]))[0]!.n).toBe(1);
      const review = await h.get('/api/distribution-review?kind=duplicate', manager).set('x-country-id', gz);
      expect(review.body.items.map((x: { id: string }) => x.id)).toContain(second.collection.id);
    });

    it('the package carries the digital and family cards with their holders; revoking the spouse card leaves the head card working, and the changes feed carries only that card', async () => {
      await setSpouseCards(true);
      const f = await household();
      const [headCard, spouseCard] = (await issue(f.hh)).cards;
      const tokens = h.app.get(TokensService);
      const apiDb = h.app.get(DB_TOKEN);
      const ctx = { userId: managerId, countryIds: [gz], requestId: randomUUID() };
      const digital = await withTxOn(apiDb, ctx, (tx) => tokens.issueDigital(tx, f.hh, f.spouse));
      const d = await distributionWith([f]);
      const p = await phone();
      const m = PackageManifestSchema.parse((await p.post(`/api/field/distributions/${d.id}/package`)).body);
      const pkg = PackageChunkSchema.parse((await p.get(`/api/field/packages/${m.packageId}/chunks/0`)).body);
      const held = pkg.recipients[0]!.tokenHashes;
      expect(held).toHaveLength(3);
      expect(held.find((t) => t.hash === sha(headCard!.token))).toMatchObject({ kind: 'family', revoked: false, holder: { personId: f.head, name: 'Amal', role: 'head' } });
      expect(held.find((t) => t.hash === sha(spouseCard!.token))).toMatchObject({ kind: 'family', holder: { personId: f.spouse, role: 'spouse' } });
      expect(held.find((t) => t.hash === sha(digital.token))).toMatchObject({ kind: 'digital', holder: { personId: f.spouse, name: 'Samir' } });

      const before = ChangesSchema.parse((await p.get(`/api/field/distributions/${d.id}/changes`)).body);
      await inC(h.post(`/api/households/${f.hh}/family-token/revoke`, worker, { reason: 'lost', holderPersonId: f.spouse })).expect(200);
      await withTxOn(apiDb, ctx, (tx) => tokens.revokeDigital(tx, f.hh, f.spouse, 'lost phone'));
      const feed = ChangesSchema.parse((await p.get(`/api/field/distributions/${d.id}/changes?since=${encodeURIComponent(before.cursor)}`)).body);
      expect([...feed.revokedHashes].sort()).toEqual([sha(spouseCard!.token), sha(digital.token)].sort());
      expect(feed.revokedHashes).not.toContain(sha(headCard!.token));
      // the head card is unchanged online
      const scanned = await scan(d.id, headCard!.token).expect(200);
      expect(scanned.body.result).toBe('on_list');
      expect((await scan(d.id, spouseCard!.token).expect(200)).body).toEqual({ result: 'revoked' });
    });
  });
});
