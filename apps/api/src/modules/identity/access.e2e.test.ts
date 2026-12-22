import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { defaultPermissions, type PermissionName, type Role } from '@bms/shared';
import { startHarness, type Session } from '../../../test/harness';

type H = Awaited<ReturnType<typeof startHarness>>;
type Entry = { countryId: string; roles: Role[]; permissions: PermissionName[] };
type Log = { reason: string | null; context: { action: string; userId: string; countryId: string; permission?: string; from?: boolean; to?: boolean; role?: string } };

/** Per-person permissions: the Edit user form (PUT /api/users/:id/access) and what the server then lets the person do. */
describe('per-person permissions', () => {
  let h: H;
  let gz: string, eg: string, all: string[];
  let admin: Session;
  let adminId: string;
  let program: string, egProgram: string;

  const entry = (countryId: string, role: Role, add: PermissionName[] = [], remove: PermissionName[] = []): Entry =>
    ({ countryId, roles: [role], permissions: [...defaultPermissions([role]).filter((p) => !remove.includes(p)), ...add] });
  const put = (id: string, access: Entry[], more: object = {}, by: Session = admin) => h.put(`/api/users/${id}/access`, by, { access, ...more });
  const logs = (id: string) => h.admin<Log & Record<string, unknown>>(
    `select reason, context, user_id from audit_log where kind = 'business' and action = 'role_change' and context->>'userId' = $1 order by id`, [id]);
  const inGz = <T extends { set(k: string, v: string): T }>(r: T) => r.set('x-country-id', gz);
  const settings = { frequency: 'monthly', amount: null, slots: 40, startMonth: null, endMonth: null, schedule: null };

  beforeAll(async () => {
    h = await startHarness();
    [gz, eg] = [h.country('GZ'), h.country('EG')];
    all = (await h.admin<{ id: string }>(`select id from countries`)).map((r) => r.id);
    const a = await h.newUser([[gz, 'system_admin']]);
    adminId = a.id;
    admin = await h.login(a);
    await h.newUser([[gz, 'system_admin']]); // a second one, so the two-admin minimum is not what these tests hit
    await h.newUser([[gz, 'system_admin']]);
    program = (await h.post('/api/programs', admin, { code: 'pp_gaza', nameAr: 'برنامج', nameEn: 'Gaza program', countryIds: [gz] }).expect(201)).body.id;
    egProgram = (await h.post('/api/programs', admin, { code: 'pp_egypt', nameAr: 'برنامج مصر', nameEn: 'Egypt program', countryIds: [eg] }).expect(201)).body.id;
  });
  afterAll(() => h?.stop());

  describe('programs: a Case Worker who was given edit', () => {
    it('without it 403 naming who can do it; with it the program can be saved; taken away, 403 again', async () => {
      const u = await h.newUser([[gz, 'case_worker']]);
      const s = await h.login(u);
      const refused = await inGz(h.put(`/api/programs/${program}/settings`, s, settings)).expect(403);
      expect(refused.body).toMatchObject({ error: 'permission_denied', missingPermission: 'programs', params: { needsRole: 'system_admin' } });

      await put(u.id, [entry(gz, 'case_worker', ['programs'])]).expect(200);
      await inGz(h.put(`/api/programs/${program}/settings`, s, settings)).expect(200);
      await h.put(`/api/programs/${program}/rules`, s, { rules: [] }).expect(200);
      await h.patch(`/api/programs/${program}`, s, { nameEn: 'Gaza program 2' }).expect(200);

      await put(u.id, [entry(gz, 'case_worker')]).expect(200);
      await inGz(h.put(`/api/programs/${program}/settings`, s, settings)).expect(403);
      await h.get('/api/programs', s).expect(200); // still reads them
    });
    it('programs are shared by every country, but the settings of a country they do not work in stay closed', async () => {
      const u = await h.newUser([[gz, 'case_worker']]);
      const s = await h.login(u);
      await put(u.id, [entry(gz, 'case_worker', ['programs'])]).expect(200);
      await h.patch(`/api/programs/${egProgram}`, s, { nameEn: 'Egypt program 2' }).expect(200);
      await h.put(`/api/programs/${egProgram}/settings`, s, settings).set('x-country-id', eg).expect(403);
      const offer = await h.post(`/api/programs/${program}/countries`, s, { countryId: eg });
      expect([offer.status, offer.body.error]).toEqual([403, 'permission_denied']);
      expect((await h.post('/api/programs', s, { code: 'pp_other', nameAr: 'آخر', nameEn: 'Other', countryIds: [eg] })).status).toBe(403);
      expect((await h.post('/api/programs', s, { code: 'pp_mine', nameAr: 'آخر', nameEn: 'Mine', countryIds: [gz] })).status).toBe(201);
    });

    describe('a second country without the permission', () => {
      let s: Session;
      let shared: string;
      const offeredIn = async (id: string) => (await h.admin<{ country_id: string }>(`select country_id from program_countries where program_id = $1`, [id])).map((r) => r.country_id);
      beforeAll(async () => {
        const u = await h.newUser([[gz, 'case_worker'], [eg, 'finance']]);
        await put(u.id, [entry(gz, 'case_worker', ['programs'], ['beneficiaries']), entry(eg, 'finance')]).expect(200);
        s = await h.login(u);
        shared = (await h.post('/api/programs', admin, { code: 'pp_shared', nameAr: 'مشترك', nameEn: 'Shared', countryIds: [gz, eg] }).expect(201)).body.id;
      });
      it('a copy is offered only where the person holds it', async () => {
        const mine = await h.post(`/api/programs/${shared}/duplicate`, s, {}).expect(201);
        expect(await offeredIn(mine.body.id)).toEqual([gz]);
        const everywhere = await h.post(`/api/programs/${shared}/duplicate`, admin, {}).expect(201);
        expect((await offeredIn(everywhere.body.id)).sort()).toEqual([gz, eg].sort());
      });
      it('a copy offered only where the program is one-time is a one-off program, though the original is not', async () => {
        await inGz(h.put(`/api/programs/${shared}/settings`, admin, { ...settings, frequency: 'one_time' })).expect(200);
        const oneOff = async (id: string) => (await h.admin<{ one_off: boolean }>(`select one_off from programs where id = $1`, [id]))[0]!.one_off;
        expect(await oneOff(shared)).toBe(false); // Egypt still runs it every month
        const mine = await h.post(`/api/programs/${shared}/duplicate`, s, {}).expect(201);
        expect([await oneOff(mine.body.id), mine.body.oneOff]).toEqual([true, true]);
        const everywhere = await h.post(`/api/programs/${shared}/duplicate`, admin, {}).expect(201);
        expect(await oneOff(everywhere.body.id)).toBe(false);
        await inGz(h.put(`/api/programs/${shared}/settings`, admin, settings)).expect(200);
      });
      it('one-off changes every country, so it needs the permission in every country', async () => {
        const no = await h.patch(`/api/programs/${shared}`, s, { oneOff: true }).expect(403);
        expect(no.body).toMatchObject({ error: 'permission_denied', missingPermission: 'programs' });
        expect(await h.admin(`select 1 from programs where id = $1 and one_off`, [shared])).toEqual([]);
        await h.patch(`/api/programs/${shared}`, s, { nameEn: 'Shared aid' }).expect(200); // what is shared is theirs to change
      });
      it('testing rules on a family needs Beneficiaries in its country', async () => {
        for (const c of [gz, eg]) {
          const [f] = await h.admin<{ id: string }>(`insert into households (country_id, status, intake_source, preferred_language) values ($1,'active','staff','ar') returning id`, [c]);
          const r = await h.post(`/api/programs/${shared}/rules/test`, s, { householdId: f!.id, rules: [] }).expect(403);
          expect(r.body).toMatchObject({ error: 'permission_denied', missingPermission: 'beneficiaries' });
          expect(r.body).not.toHaveProperty('facts');
        }
      });
      it('the partners and locations a program needs can be read, not changed', async () => {
        const u = await h.newUser([[gz, 'finance']]);
        await put(u.id, [entry(gz, 'finance', ['programs'])]).expect(200);
        const f = await h.login(u);
        for (const list of ['partners', 'locations']) {
          await inGz(h.get(`/api/${list}`, f)).expect(200);
          await inGz(h.post(`/api/${list}`, f, {})).expect(403);
        }
      });
    });
  });

  describe('distributions', () => {
    it('given to a System Admin: can create one (after the confirmation); removed: 403', async () => {
      const u = await h.newUser([[gz, 'system_admin']]);
      const s = await h.login(u);
      const [loc] = await h.admin<{ id: string }>(`insert into locations (country_id, name, address, map_url) values ($1,'Hall','Main St','https://maps.google.com/?q=1,2') returning id`, [gz]);
      const body = {
        programId: program, title: 'Winter cash', status: 'scheduled', date: '2099-12-20', locationId: loc!.id, fundRule: 'zakat_and_sadaqah',
        fundingSource: 'pool', unit: 'household', currency: 'ILS', items: [{ kind: 'cash', money: { amount: '100.00', currency: 'ILS' } }],
        disclaimerEn: 'Aid is a gift.', disclaimerAr: 'المساعدة هبة.',
      };
      const create = () => inGz(h.post('/api/distributions', s, body)).set('Idempotency-Key', randomUUID());
      await create().expect(403);
      const access = all.map((c) => entry(c, 'system_admin', ['distributions']));
      await put(u.id, access, { confirmDuties: true }).expect(200);
      const made = await create();
      expect([made.status, made.body.error]).toEqual([201, undefined]);
      const staff = async () => (await inGz(h.get('/api/distributions/staff', s)).expect(200)).body.map((x: { id: string }) => x.id);
      expect(await staff()).toContain(u.id); // and can be put on a distribution
      await put(u.id, all.map((c) => entry(c, 'system_admin'))).expect(200);
      await create().expect(403);
      expect(await staff()).not.toContain(u.id);
    });
    it('a Case Worker left with view only reads the list and cannot create', async () => {
      const u = await h.newUser([[gz, 'case_worker']]);
      const s = await h.login(u);
      await put(u.id, [entry(gz, 'case_worker', [], ['distributions'])]).expect(200);
      await inGz(h.get('/api/distributions', s)).expect(200);
      await inGz(h.post('/api/distributions', s, {})).expect(403);
    });
  });

  describe('guardrails', () => {
    it('nobody changes their own permissions, by any route', async () => {
      const mine = all.map((c) => entry(c, 'system_admin', ['distributions']));
      for (const r of [
        await put(adminId, mine),
        await h.post(`/api/users/${adminId}/roles`, admin, { countryId: gz, role: 'case_worker' }),
        await h.del(`/api/users/${adminId}/roles/${gz}/system_admin`, admin, {}),
        await h.post(`/api/users/${adminId}/overrides`, admin, { countryId: gz, permission: 'medical', effect: 'grant' }),
        await h.post(`/api/users/${adminId}/system-admin`, admin, {}),
      ]) {
        expect(r.status).toBe(403);
        expect(r.body).toMatchObject({ error: 'own_permissions', message: 'Another System Admin must change your permissions' });
      }
      expect((await put(adminId.toUpperCase(), mine).expect(403)).body.error).toBe('own_permissions');
    });
    it('a form opened before someone else changed the person is refused, and changes nothing', async () => {
      const u = await h.newUser([[gz, 'case_worker']]);
      const opened = [entry(gz, 'case_worker')];
      await put(u.id, [entry(gz, 'case_worker', [], ['distributions'])], { opened }).expect(200);
      const late = await put(u.id, [entry(gz, 'case_worker', ['medical'])], { opened }).expect(409);
      expect(late.body.error).toBe('access_changed');
      const effects = () => h.admin<{ permission: string }>(`select permission from user_permission_overrides where user_id = $1 order by 1`, [u.id]);
      expect((await effects()).map((r) => r.permission)).not.toContain('medical');
      await put(u.id, [entry(gz, 'case_worker', ['medical'])], { opened: [entry(gz, 'case_worker', [], ['distributions'])] }).expect(200);
    });
    it('what is organisation-wide is unticked for a System Admin everywhere, whichever country it was unticked in', async () => {
      const u = await h.newUser([[gz, 'system_admin']]);
      const s = await h.login(u);
      const holds = async () => (await h.get('/api/me', s).expect(200)).body.countries.filter((c: { permissions: string[] }) => c.permissions.includes('users')).length;
      expect(await holds()).toBe(all.length);
      await put(u.id, all.map((c) => entry(c, 'system_admin', [], c === eg ? ['users'] : []))).expect(200);
      expect(await holds()).toBe(0);
      await h.get('/api/users', s).expect(403);
      await put(u.id, all.map((c) => entry(c, 'system_admin'))).expect(200);
      expect(await holds()).toBe(all.length);
      await put(u.id, [entry(gz, 'system_admin', [], ['users'])]).expect(200); // the countries left out are System Admin too
      expect(await holds()).toBe(0);
      await h.post(`/api/users/${u.id}/overrides`, admin, { countryId: gz, permission: 'users', effect: 'grant' }).expect(201);
      expect(await holds()).toBe(all.length);
      await h.post(`/api/users/${u.id}/overrides`, admin, { countryId: gz, permission: 'users', effect: 'revoke' }).expect(201);
      expect(await holds()).toBe(0);
      await put(u.id, [entry(gz, 'view_only')]).expect(200); // not one of the admins the other tests count
    });
    it('a System Admin without Users & roles does not manage other people’s phones, and without Audit log in a country does not read it there', async () => {
      const u = await h.newUser([[gz, 'system_admin']]);
      const worker = await h.newUser([[gz, 'case_worker']]);
      const s = await h.login(u);
      const phones = async (target: string) => (await h.admin<{ ok: boolean }>(
        `with me as materialized (select set_config('app.user_id', $2, false) as id) select app.can_manage_device_user($1::uuid) as ok from me`, [target, u.id]))[0]!.ok;
      const egRows = async () => (await h.get('/api/audit?limit=200', s).expect(200)).body.items.filter((x: { rowId: string }) => x.rowId === eg).length;
      await h.admin(`update countries set name_en = name_en || ' ' where id = $1`, [eg]);
      expect(await phones(worker.id)).toBe(true);
      expect(await egRows()).toBeGreaterThan(0);
      await put(u.id, all.map((c) => entry(c, 'system_admin', [], c === eg ? ['users', 'audit'] : ['users']))).expect(200);
      expect(await phones(worker.id)).toBe(false);
      expect(await phones(u.id)).toBe(true); // their own phone
      expect(await egRows()).toBe(0);
      await put(u.id, [entry(gz, 'view_only')]).expect(200);
    });
    it('making someone System Admin does not hand back an organisation-wide permission that was unticked for them', async () => {
      const u = await h.newUser([[gz, 'sharia_reviewer']]);
      await put(u.id, [entry(gz, 'sharia_reviewer', [], ['zakat_settings'])]).expect(200);
      await h.post(`/api/users/${u.id}/system-admin`, admin, {}).expect(200);
      const me = (await h.get('/api/me', await h.login(u)).expect(200)).body;
      expect(me.countries).toHaveLength(all.length);
      for (const c of me.countries) expect(c.permissions).not.toContain('zakat_settings');
      const listed = (await h.get('/api/users?limit=200', admin).expect(200)).body.items.find((x: { id: string }) => x.id === u.id);
      for (const c of listed.access) expect(c.permissions).not.toContain('zakat_settings');
      // ticking it again gives it back everywhere
      await h.post(`/api/users/${u.id}/overrides`, admin, { countryId: eg, permission: 'zakat_settings', effect: 'grant' }).expect(201);
      const after = (await h.get('/api/me', await h.login(u)).expect(200)).body;
      for (const c of after.countries) expect(c.permissions).toContain('zakat_settings');
      await put(u.id, [entry(gz, 'view_only')]).expect(200); // not one of the admins the other tests count
    });
    it('a page that View opens asks for View when refused, and names every role that brings it', async () => {
      const s = await h.login(await h.newUser([[gz, 'finance']]));
      const r = await inGz(h.get('/api/distributions', s)).expect(403);
      expect(r.body).toMatchObject({ error: 'permission_denied', missingPermission: 'distributions_view', params: { needsRole: 'system_admin, country_manager, case_worker' } });
    });
    it('a permission given with a role that was taken away does not come back with the next role', async () => {
      const u = await h.newUser([[gz, 'case_worker'], [eg, 'view_only']]);
      await put(u.id, [entry(gz, 'case_worker', ['medical']), entry(eg, 'view_only')]).expect(200);
      await h.del(`/api/users/${u.id}/roles/${gz}/case_worker`, admin, {}).expect(200);
      await h.post(`/api/users/${u.id}/roles`, admin, { countryId: gz, role: 'case_worker' }).expect(201);
      const me = (await h.get('/api/me', await h.login(u)).expect(200)).body;
      expect(me.countries.find((c: { countryId: string }) => c.countryId === gz).permissions).toEqual(defaultPermissions(['case_worker']));
    });
    it('giving edit on the older route gives view too, also when view had been taken away', async () => {
      const u = await h.newUser([[gz, 'case_worker']]);
      await put(u.id, [entry(gz, 'case_worker', [], ['programs_view'])]).expect(200);
      await h.post(`/api/users/${u.id}/overrides`, admin, { countryId: gz, permission: 'programs', effect: 'grant' }).expect(201);
      const me = (await h.get('/api/me', await h.login(u)).expect(200)).body;
      expect(me.countries[0].permissions).toEqual(expect.arrayContaining(['programs', 'programs_view']));
    });
    it('a Country Manager reads programs and changes none, until a System Admin gives them the edit permission', async () => {
      const u = await h.newUser([[gz, 'country_manager']]);
      const s = await h.login(u);
      const [p] = await h.admin<{ id: string }>(`insert into programs (code, name_ar, name_en) values ('cm_view','ب','CM view') returning id`);
      const patch = () => h.patch(`/api/programs/${p!.id}`, s, { nameEn: 'Renamed' });
      expect((await h.get('/api/programs/rules', s).expect(200)).body).toHaveProperty('rules');
      expect((await patch().expect(403)).body).toMatchObject({ error: 'permission_denied', missingPermission: 'programs' });
      await put(u.id, [entry(gz, 'country_manager', ['programs'])]).expect(200);
      await patch().expect(200);
    });
    it('only a System Admin reaches it', async () => {
      const cm = await h.login(await h.newUser([[gz, 'country_manager']]));
      const u = await h.newUser([[gz, 'view_only']]);
      await put(u.id, [entry(gz, 'view_only')], {}, cm).expect(403);
    });
    it('document types and zakat settings are refused for anyone else, and nothing is saved', async () => {
      const u = await h.newUser([[gz, 'country_manager']]);
      for (const p of ['document_types', 'zakat_settings', 'users'] as const) {
        const r = await put(u.id, [entry(gz, 'country_manager', [p, 'medical'])]);
        expect([r.status, r.body.error, r.body.params.missingPermission]).toEqual([409, 'permission_not_givable', p]);
        await h.post(`/api/users/${u.id}/overrides`, admin, { countryId: gz, permission: p, effect: 'grant' }).expect(409);
      }
      expect(await h.admin(`select 1 from user_permission_overrides where user_id = $1`, [u.id])).toEqual([]);
      const s = await h.login(u);
      await h.post('/api/document-types', s, { nameAr: 'نوع', nameEn: 'Type' }).expect(403);
      // even a row written straight into the table gives nothing
      await h.admin(`insert into user_permission_overrides (user_id, country_id, permission, effect) values ($1, $2, 'document_types', 'grant')`, [u.id, gz]);
      await h.post('/api/document-types', s, { nameAr: 'نوع', nameEn: 'Type' }).expect(403);
    });
    it('View only and Intake only have a ceiling', async () => {
      const v = await h.newUser([[gz, 'view_only']]);
      await put(v.id, [entry(gz, 'view_only', ['medical', 'export'])]).expect(200);
      const r = await put(v.id, [entry(gz, 'view_only', ['distributions_view'])]).expect(409);
      expect(r.body).toMatchObject({ error: 'permission_not_givable', params: { limitedRole: 'view_only' } });
      const i = await h.newUser([[gz, 'intake_only']]);
      await put(i.id, [entry(gz, 'intake_only', ['dashboard'])]).expect(200);
      await put(i.id, [entry(gz, 'intake_only', ['beneficiaries'])]).expect(409);
    });
    it('two System Admins who can manage users must remain', async () => {
      const others = await h.admin<{ id: string }>(`select distinct u.id from users u join user_country_roles r on r.user_id = u.id where r.role = 'system_admin' and u.deactivated_at is null and u.id <> $1`, [adminId]);
      for (const o of others.slice(1)) await put(o.id, [entry(gz, 'view_only')]).expect(200);
      const last = others[0]!.id;
      expect((await put(last, [entry(gz, 'view_only')]).expect(409)).body.error).toBe('admin_floor');
      expect((await put(last, all.map((c) => entry(c, 'system_admin', [], ['users']))).expect(409)).body.error).toBe('admin_floor');
    });
  });

  describe('combining duties: warns, does not block', () => {
    it('is refused until confirmed, and the confirmation is logged', async () => {
      const u = await h.newUser([[gz, 'country_manager']]);
      const plain = entry(gz, 'country_manager', [], ['distributions', 'assistance_log']);
      await put(u.id, [plain]).expect(200);
      const both = entry(gz, 'country_manager', [], ['assistance_log']);
      const r = await put(u.id, [both]).expect(409);
      expect(r.body).toMatchObject({ error: 'duties_confirmation_required', params: { countryIds: [gz] } });
      await put(u.id, [both], { confirmDuties: true, reason: 'small team' }).expect(200);
      const confirmed = (await logs(u.id)).filter((l) => l.context.action === 'duties_confirmed');
      expect(confirmed).toEqual([{ reason: 'small team', context: { action: 'duties_confirmed', userId: u.id, countryId: gz }, user_id: adminId }]);
      // already confirmed: an unrelated change does not ask again
      await put(u.id, [{ ...both, permissions: [...both.permissions, 'medical'] }]).expect(200);
    });
    it('also when a role alone brings the combination: granting a role, and creating a user', async () => {
      const u = await h.newUser([[gz, 'view_only']]);
      expect((await h.post(`/api/users/${u.id}/roles`, admin, { countryId: eg, role: 'country_manager' }).expect(409)).body.error).toBe('duties_confirmation_required');
      await h.post(`/api/users/${u.id}/roles`, admin, { countryId: eg, role: 'country_manager', confirmDuties: true }).expect(201);
      const create = (more: object) => h.post('/api/users/create', admin, { email: 'duties@example.org', nameEn: 'D', locale: 'en', roles: [{ countryId: gz, role: 'country_manager' }], temporaryPassword: 'Abcdefgh1234!', ...more })
        .set('Idempotency-Key', globalThis.crypto.randomUUID());
      expect((await create({}).expect(409)).body.error).toBe('duties_confirmation_required');
      const made = await create({ confirmDuties: true }).expect(201);
      expect((await logs(made.body.id)).map((l) => l.context.action)).toEqual(['grant', 'duties_confirmed']);
      // System Admin in one country is System Admin in all of them, so a Case Worker role elsewhere combines with it
      const mixed = await create({ email: 'mixed@example.org', roles: [{ countryId: gz, role: 'system_admin' }, { countryId: eg, role: 'case_worker' }] }).expect(409);
      expect(mixed.body).toMatchObject({ error: 'duties_confirmation_required', params: { countryIds: [eg] } });
      const u2 = await h.newUser([[gz, 'case_worker']]);
      expect((await h.post(`/api/users/${u2.id}/system-admin`, admin, {}).expect(409)).body.error).toBe('duties_confirmation_required');
      await h.post(`/api/users/${u2.id}/system-admin`, admin, { confirmDuties: true }).expect(200);
    });
  });

  it('logs every permission change with who, whom, which permission and old and new value', async () => {
    const u = await h.newUser([[gz, 'case_worker']]);
    await put(u.id, [entry(gz, 'case_worker', ['programs', 'medical'], ['intake'])], { reason: 'runs the food program' }).expect(200);
    const rows = await logs(u.id);
    const who = { userId: u.id, countryId: gz, action: 'permission' };
    expect(rows.map((r) => r.context)).toEqual(expect.arrayContaining([
      { ...who, permission: 'programs', from: false, to: true },
      { ...who, permission: 'medical', from: false, to: true },
      { ...who, permission: 'intake', from: true, to: false },
    ]));
    expect(rows).toHaveLength(3);
    for (const r of rows) expect(r).toMatchObject({ user_id: adminId, reason: 'runs the food program' });
    await put(u.id, [entry(gz, 'case_worker', ['programs', 'medical'], ['intake'])]).expect(200); // the same again: nothing to log
    expect(await logs(u.id)).toHaveLength(3);
    await put(u.id, [entry(gz, 'case_worker')]).expect(200); // back to the role's defaults
    expect((await logs(u.id)).slice(3).map((r) => [r.context.permission, r.context.from, r.context.to]).sort()).toEqual([['intake', false, true], ['medical', true, false], ['programs', true, false]]);
    expect(await h.admin(`select 1 from user_permission_overrides where user_id = $1`, [u.id])).toEqual([]);
  });

  it('logs what was ticked or unticked together with a new role, against what the role brings', async () => {
    const u = await h.newUser([[gz, 'case_worker']]);
    await put(u.id, [entry(gz, 'country_manager', [], ['approve_applications'])]).expect(200);
    const context = async () => (await logs(u.id)).map((l) => l.context);
    const who = { userId: u.id, countryId: gz };
    expect((await context()).filter((c) => c.action === 'permission')).toEqual([{ ...who, action: 'permission', permission: 'approve_applications', from: true, to: false }]);
    const before = (await logs(u.id)).length;
    await put(u.id, [entry(gz, 'case_worker', ['export'])]).expect(200); // held before by role, now for this person alone
    expect((await context()).slice(before).filter((c) => c.action === 'permission')).toEqual([{ ...who, action: 'permission', permission: 'export', from: false, to: true }]);
  });

  it('replaces roles and countries, and the list answers what each person can do', async () => {
    const u = await h.newUser([[gz, 'case_worker']]);
    await put(u.id, [entry(eg, 'view_only', ['export']), entry(gz, 'finance')]).expect(200);
    const list = await h.get('/api/users?limit=200', admin).expect(200);
    const mine = list.body.items.find((x: { id: string }) => x.id === u.id);
    expect(mine.access).toHaveLength(2);
    expect(mine.access).toEqual(expect.arrayContaining([
      { countryId: eg, roles: ['view_only'], permissions: [...defaultPermissions(['view_only']), 'export'] },
      { countryId: gz, roles: ['finance'], permissions: defaultPermissions(['finance']) },
    ]));
    // System Admin in one country is System Admin in all of them, next to a country role
    await put(u.id, [{ ...entry(gz, 'system_admin'), roles: ['system_admin', 'case_worker'], permissions: defaultPermissions(['system_admin', 'case_worker']) }], { confirmDuties: true }).expect(200);
    const roles = await h.admin<{ role: string }>(`select role from user_country_roles where user_id = $1`, [u.id]);
    expect(roles.filter((r) => r.role === 'system_admin')).toHaveLength(all.length);
    expect(roles.filter((r) => r.role !== 'system_admin').map((r) => r.role)).toEqual(['case_worker']);
    await h.put(`/api/users/${u.id}/access`, admin, { access: [] }).expect(422);
    await put('00000000-0000-4000-8000-000000000000', [entry(gz, 'view_only')]).expect(404);
  });
});
