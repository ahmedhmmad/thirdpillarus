import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Session } from '../../../test/harness';
import { findUnguardedRoutes, listRoutes } from '../../platform/routes';
import { withTx } from '../../platform/tx';
import { WakalahService } from './wakalah.service';

type H = Awaited<ReturnType<typeof startHarness>>;

describe('wakalah authorizations', () => {
  let h: H;
  let gz: string;
  let eg: string;
  let worker: Session;
  let viewer: Session;
  let egWorker: Session;
  const inGz = <T extends { set(k: string, v: string): T }>(r: T) => r.set('x-country-id', gz);
  const terms = { scopes: ['orphan', 'school'], consentMethod: 'signature', wordingVersion: 'v0.1' };

  async function family(kids = 4) {
    const [hh] = await h.admin<{ id: string }>(`insert into households (country_id, status, family_type, intake_source, preferred_language) values ($1,'active','single_mother','staff','ar') returning id`, [gz]);
    const mk = async (role: string, dob: string, name: string) =>
      (await h.admin<{ id: string }>(`insert into persons (country_id, household_id, role_in_household, name_en, dob, gender) values ($1,$2,$3,$4,$5,'female') returning id`, [gz, hh!.id, role, `${name}-${randomUUID().slice(0, 6)}`, dob]))[0]!.id;
    const mother = await mk('head', '1985-01-01', 'Mother');
    const children: string[] = [];
    for (let i = 0; i < kids; i++) children.push(await mk('child', `201${i}-06-06`, `Kid${i}`));
    const adult = await mk('other_adult', '2000-01-01', 'Adult');
    return { household: hh!.id, mother, children, adult };
  }
  const post = (s: Session, personId: string, body: object) => inGz(h.post(`/api/persons/${personId}/wakalah`, s, body));
  const revoke = (s: Session, id: string, body: object = { reason: 'asked to stop' }) => inGz(h.post(`/api/wakalah/${id}/revoke`, s, body));
  const rows = (personId: string) => h.admin<Record<string, any>>(`select * from wakalah_authorizations where person_id = $1 order by created_at, id`, [personId]); // eslint-disable-line @typescript-eslint/no-explicit-any

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    eg = h.country('EG');
    worker = await h.login(await h.newUser([[gz, 'case_worker']]));
    viewer = await h.login(await h.newUser([[gz, 'view_only']]));
    egWorker = await h.login(await h.newUser([[eg, 'case_worker']]));
  });
  afterAll(() => h?.stop());

  it('every route of the real AppModule is guarded', () => {
    expect(findUnguardedRoutes(listRoutes(h.app))).toEqual([]);
  });

  it('records 5 rows for a mother and her 4 minor children, the children signed by her', async () => {
    const f = await family();
    const res = await post(worker, f.mother, { ...terms, onBehalfOf: f.children }).expect(201);
    expect(res.body).toHaveLength(5);
    expect((await rows(f.mother))[0]).toMatchObject({ signed_by_person_id: f.mother, on_behalf_of_minor: false, scopes: ['orphan', 'school'], wording_version: 'v0.1' });
    for (const k of f.children) {
      expect((await rows(k))[0]).toMatchObject({ signed_by_person_id: f.mother, on_behalf_of_minor: true, scopes: ['orphan', 'school'] });
    }
    const list = await inGz(h.get(`/api/persons/${f.mother}/wakalah`, viewer)).expect(200);
    expect(list.body).toHaveLength(1);
    expect(list.body[0]).toMatchObject({ personId: f.mother, active: true, validUntil: null });
    // The guardian text was read: the mother signed for her children in the same step.
    expect(list.body[0]).toMatchObject({ signedAsGuardian: true, newerWording: null });
    const kid = (await inGz(h.get(`/api/persons/${f.children[0]}/wakalah`, viewer)).expect(200)).body[0];
    expect(kid).toMatchObject({ signedAsGuardian: true, signedByName: list.body[0].signedByName });
  });

  it('refuses a minor signer, an adult or a stranger as a covered minor', async () => {
    const f = await family(1);
    const other = await family(1);
    await post(worker, f.children[0]!, terms).expect(422);
    await post(worker, f.mother, { ...terms, onBehalfOf: [f.adult] }).expect(422);
    await post(worker, f.mother, { ...terms, onBehalfOf: [other.children[0]] }).expect(422);
    expect(await rows(f.mother)).toHaveLength(0);
  });

  it('validates the terms with 422', async () => {
    const f = await family(0);
    await post(worker, f.mother, { ...terms, consentMethod: 'verbal_witness', witnessName: 'A' }).expect(422);
    await post(worker, f.mother, { ...terms, consentMethod: 'verbal_witness', witnessName: 'A', witnessName2: 'B' }).expect(201);
    await post(worker, f.mother, { ...terms, scopes: ['other'] }).expect(422);
    await post(worker, f.mother, { ...terms, scopes: ['other'], otherProject: 'Water tank' }).expect(201);
    await post(worker, f.mother, { ...terms, scopes: [] }).expect(422);
    await post(worker, f.mother, { ...terms, scopes: ['bogus'] }).expect(422);
    await post(worker, f.mother, { ...terms, validFrom: '2026-12-11', validUntil: '2026-12-01' }).expect(422);
  });

  it('revoking sets the three columns and the row leaves activeFor; a second revoke is 409', async () => {
    const f = await family(0);
    const id = (await post(worker, f.mother, terms).expect(201)).body[0].id as string;
    const res = await revoke(worker, id).expect(201);
    expect(res.body).toMatchObject({ revokeReason: 'asked to stop' });
    expect(res.body.revokedAt).toBeTruthy();
    expect((await rows(f.mother))[0]).toMatchObject({ revoke_reason: 'asked to stop' });
    expect((await inGz(h.get(`/api/persons/${f.mother}/wakalah`, worker)).expect(200)).body[0].active).toBe(false);
    const again = await revoke(worker, id).expect(409);
    expect(again.body).toMatchObject({ error: 'wakalah_revoked', revokedAt: res.body.revokedAt, message: expect.stringMatching(/^This wakalah was already revoked/) });
    const missing = await revoke(worker, randomUUID()).expect(404);
    expect(missing.body).toMatchObject({ error: 'wakalah_not_found', message: expect.stringMatching(/does not exist in the selected country/) });
    await revoke(worker, id, {}).expect(422);
  });

  it('refuses to revoke the last active wakalah while zakat is held (409 held_balance); a new wakalah reopens closed held accounts', async () => {
    const fin = await h.login(await h.newUser([[gz, 'finance']]));
    const f = await family(0);
    const dated = { ...terms, validFrom: '2026-01-01' };
    const [first, second] = [(await post(worker, f.mother, dated).expect(201)).body[0].id as string, (await post(worker, f.mother, dated).expect(201)).body[0].id as string];
    const receipt = (amount: string) => inGz(h.post('/api/ledger/receipts', fin, {
      personId: f.mother, money: { amount, currency: 'JOD' }, donorRef: 'D-1', receivedOn: '2026-12-01', scope: 'orphan',
    })).set('Idempotency-Key', randomUUID());
    await receipt('12.500').expect(201);
    // Not the last one: revoked as before.
    await revoke(worker, first).expect(201);
    const res = await revoke(worker, second).expect(409);
    expect(res.body).toMatchObject({ error: 'held_balance', balances: [{ currency: 'JOD', amount: '12.500' }], requiredPermission: 'ledger_payout_revoke' });
    expect(res.body.message).toMatch(/^This person still has 12\.500 JOD of held zakat\./);
    expect((await rows(f.mother))[1]).toMatchObject({ revoked_at: null });

    await inGz(h.post('/api/ledger/revoke-payout', fin, { wakalahId: second, reason: 'moved away', method: 'cash' })).set('Idempotency-Key', randomUUID()).expect(201);
    expect((await receipt('1.000').expect(422)).body).toMatchObject({ error: 'no_wakalah', reason: 'revoked_since' });
    expect((await h.admin<{ closed: boolean }>(`select closed_at is not null as closed from ledger_accounts where person_id = $1 and kind = 'held'`, [f.mother]))[0]!.closed).toBe(true);
    await post(worker, f.mother, dated).expect(201);
    await receipt('1.000').expect(201);
  });

  it('is not active once valid_until has passed or before valid_from', async () => {
    const f = await family(0);
    await post(worker, f.mother, { ...terms, validFrom: '2020-01-01', validUntil: '2020-12-31' }).expect(201);
    await post(worker, f.mother, { ...terms, validFrom: '2999-01-01' }).expect(201);
    const list = (await inGz(h.get(`/api/persons/${f.mother}/wakalah`, worker)).expect(200)).body as Array<{ active: boolean }>;
    expect(list.map((r) => r.active)).toEqual([false, false]);
  });

  it('a validUntil in the past without a validFrom is 422, not a 500', async () => {
    const f = await family(0);
    await post(worker, f.mother, { ...terms, validUntil: '2020-01-01' }).expect(422);
    expect(await rows(f.mother)).toHaveLength(0);
  });

  it('a non-head parent covers a child through person_relations; a non-parent non-head is refused', async () => {
    const f = await family(1);
    const mk = async (name: string) =>
      (await h.admin<{ id: string }>(`insert into persons (country_id, household_id, role_in_household, name_en, dob, gender) values ($1,$2,'spouse',$3,'1983-01-01','male') returning id`, [gz, f.household, name]))[0]!.id;
    const father = await mk('Father');
    const stranger = await mk('Stranger');
    await h.admin(`insert into person_relations (country_id, person_id, related_person_id, relation) values ($1,$2,$3,'father')`, [gz, f.children[0], father]);
    await post(worker, stranger, { ...terms, onBehalfOf: f.children }).expect(422);
    expect(await rows(f.children[0]!)).toHaveLength(0);
    await post(worker, father, { ...terms, onBehalfOf: f.children }).expect(201);
    expect((await rows(f.children[0]!))[0]).toMatchObject({ signed_by_person_id: father, on_behalf_of_minor: true });
  });

  describe('activeFor', () => {
    const svc = new WakalahService();
    const ins = (personId: string, from: string, until: string | null, revoked = false) =>
      h.admin(
        `insert into wakalah_authorizations (country_id, person_id, signed_by_person_id, scopes, wording_version, consent_method, staff_user_id, valid_from, valid_until, revoked_at, revoked_by, revoke_reason)
         values ($1,$2,$2,array['rent'],'v1','signature',gen_random_uuid(), current_date + $3::int, case when $4::int is null then null else current_date + $4::int end,
                 case when $5 then now() end, case when $5 then gen_random_uuid() end, case when $5 then 'x' end)`,
        [gz, personId, Number(from), until === null ? null : Number(until), revoked],
      );
    const active = async (personId: string) => {
      const ctx = { userId: '00000000-0000-0000-0000-000000000001', countryIds: [gz], requestId: 'r' };
      return withTx(ctx, (tx) => svc.activeFor(tx, personId, new Date()));
    };

    it('valid_until yesterday is inactive, today is active (inclusive), open-ended is active', async () => {
      const a = await family(0);
      await ins(a.mother, '-10', '-1');
      expect(await active(a.mother)).toHaveLength(0);
      const b = await family(0);
      await ins(b.mother, '-10', '0');
      expect(await active(b.mother)).toHaveLength(1);
      const c = await family(0);
      await ins(c.mother, '-10', null);
      expect(await active(c.mother)).toHaveLength(1);
    });

    it('a revoked row and a row starting tomorrow are inactive; one starting today is active', async () => {
      const a = await family(0);
      await ins(a.mother, '-1', null, true);
      expect(await active(a.mother)).toHaveLength(0);
      const b = await family(0);
      await ins(b.mother, '1', null);
      expect(await active(b.mother)).toHaveLength(0);
      const c = await family(0);
      await ins(c.mother, '0', null);
      expect(await active(c.mother)).toHaveLength(1);
    });
  });

  it('View Only reads but cannot record or revoke; another country is refused', async () => {
    const f = await family(0);
    const id = (await post(worker, f.mother, terms).expect(201)).body[0].id as string;
    await post(viewer, f.mother, terms).expect(403);
    await revoke(viewer, id).expect(403);
    await inGz(h.get(`/api/persons/${f.mother}/wakalah`, viewer)).expect(200);
    await inGz(h.get(`/api/persons/${f.mother}/wakalah`, egWorker)).expect(403);
    await h.get(`/api/persons/${f.mother}/wakalah`, egWorker).set('x-country-id', eg).expect(404);
    await h.post(`/api/persons/${f.mother}/wakalah`, egWorker, terms).set('x-country-id', eg).expect(404);
  });
});
