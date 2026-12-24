import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { STAFF_ROLES } from '@bms/shared';
import { startHarness, type Session } from '../../../test/harness';

type User = { id: string; email: string; sub: string };
const PW = 'Tmp-Secret-7Qx!zR';

/** staff_accounts: a Country Manager a System Admin gave it to registers staff of their own countries, within narrow limits. */
describe('registering staff (staff_accounts)', () => {
  let h: Awaited<ReturnType<typeof startHarness>>;
  let gz: string, eg: string, wb: string;
  let adminUser: User, admin2: User, admin: Session, holderUser: User, holder: Session;
  let n = 0;
  beforeAll(async () => {
    h = await startHarness();
    [gz, eg, wb] = [h.country('GZ'), h.country('EG'), h.country('WB')];
    adminUser = await h.newUser([[gz, 'system_admin']]);
    admin2 = await h.newUser([[gz, 'system_admin']]);
    admin = await h.login(adminUser);
    ({ user: holderUser, session: holder } = await newHolder());
  });
  afterAll(() => h?.stop());

  const give = (u: { id: string }, countryId: string) => h.post(`/api/users/${u.id}/overrides`, admin, { countryId, permission: 'staff_accounts', effect: 'grant', confirmDuties: true });
  /** A Country Manager of Gaza and Egypt who may register staff in Gaza only. */
  const newHolder = async () => {
    const user = await h.newUser([[gz, 'country_manager'], [eg, 'country_manager']]);
    await give(user, gz).expect(201);
    return { user, session: await h.login(user) };
  };
  const mail = () => `staff${++n}@example.org`;
  const invite = (s: Session, email: string, roles?: object[]) => h.post('/api/users', s, { email, nameEn: 'New Person', nameAr: 'موظف جديد', locale: 'en', ...(roles ? { roles } : {}) });
  const create = (s: Session, email: string, roles: object[], extra: object = {}) =>
    h.post('/api/users/create', s, { email, nameEn: 'New Person', nameAr: 'موظف جديد', locale: 'en', temporaryPassword: PW, roles, ...extra }).set('Idempotency-Key', randomUUID());
  const at = (countryId: string, ...roles: string[]) => roles.map((role) => ({ countryId, role }));
  const code = (r: { status: number; body: { error?: string; params?: { reason?: string } } }) => [r.status, r.body.error, ...(r.body.params?.reason ? [r.body.params.reason] : [])];
  const deactivate = (s: Session, id: string, extra: object = {}) => h.post(`/api/users/${id}/deactivate`, s, extra);
  const revoke = (s: Session, id: string, permission: string, countryId = gz, effect = 'revoke') => h.post(`/api/users/${id}/overrides`, s, { countryId, permission, effect });
  const resend = (s: Session, id: string) => h.post(`/api/users/${id}/resend-invite`, s, {}).set('Idempotency-Key', randomUUID());
  const listed = async (s: Session) => (await h.get('/api/users?limit=200', s).expect(200)).body.items as Array<{ id: string; email: string; roles: object[]; access: object[] }>;
  const active = async (id: string) => (await h.admin<{ deactivated_at: Date | null }>(`select deactivated_at from users where id = $1`, [id]))[0]!.deactivated_at === null;
  const changes = (id: string) => h.admin(`select permission, effect from user_permission_overrides where user_id = $1 order by permission`, [id]);
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  /** Holds the lock every change of access waits for, does `during` in the same transaction, and lets go. */
  const whileLocked = async <T>(start: () => PromiseLike<T>, during: (q: (text: string, params?: unknown[]) => Promise<unknown>) => Promise<unknown>): Promise<T> => {
    const { default: pg } = await import('pg');
    const c = new pg.Client({ connectionString: h.db.url });
    await c.connect();
    try {
      await c.query('begin');
      await c.query('select pg_advisory_xact_lock(7310001)');
      const pending = Promise.resolve(start());
      await wait(400);
      await during((text, params) => c.query(text, params));
      await c.query('commit');
      return await pending;
    } finally {
      await c.end();
    }
  };

  it('nobody has it by default, and it can be given to a Country Manager only', async () => {
    const cm = await h.login(await h.newUser([[gz, 'country_manager']]));
    for (const r of [await h.get('/api/users', cm), await invite(cm, mail(), at(gz, 'view_only')), await create(cm, mail(), at(gz, 'view_only'))]) {
      expect(code(r)).toEqual([403, 'permission_denied']);
      expect(r.body.params.needsRole).toBe('system_admin');
    }
    const cw = await h.newUser([[gz, 'case_worker']]);
    expect(code(await give(cw, gz))).toEqual([409, 'permission_not_givable']);
  });

  it('cannot create an account with a password they know: the refusal says to invite instead, and nothing is made', async () => {
    const before = h.idp.created.length;
    const email = mail();
    for (const [e, roles, extra] of [[email, at(gz, 'view_only'), {}], [email, at(gz, 'finance'), {}], [email, [], { systemAdmin: true }], [adminUser.email, at(gz, 'view_only'), {}]] as const) {
      const res = await create(holder, e, [...roles], extra);
      expect(code(res)).toEqual([403, 'staff_invite_only']);
      expect(res.body.message).toMatch(/invit.*System Admin/i);
      expect(JSON.stringify(res.body)).not.toContain(PW);
    }
    expect(h.idp.created.length).toBe(before);
    expect(await h.admin(`select 1 from users where email = $1`, [email])).toEqual([]);
  });

  it('invites each staff role; every System Admin is told once, and it is audited', async () => {
    for (const role of STAFF_ROLES) {
      for (const made of [await invite(holder, mail(), at(gz, role))]) {
        expect(made.status, role).toBe(201);
        expect(made.body.roles).toEqual(at(gz, role));
        const { id } = made.body;
        expect(await h.admin(`select country_id as "countryId", role from user_country_roles where user_id = $1`, [id])).toEqual(at(gz, role));
        const told = await h.admin<{ user_id: string }>(`select user_id from staff_notifications where kind = 'staff_account_created' and payload->>'staffId' = $1`, [id]);
        expect(told.map((r) => r.user_id).sort()).toEqual([adminUser.id, admin2.id].sort());
        const audit = await h.admin(`select user_id, context->>'role' as role from audit_log where kind = 'business' and action = 'role_change' and context->>'userId' = $1`, [id]);
        expect(audit).toEqual([{ user_id: holderUser.id, role }]);
      }
    }
  });

  it('the notice names both people in the reader’s language and shows no staff id', async () => {
    const email = mail();
    const made = await invite(holder, email, at(gz, 'case_worker')).expect(201);
    const first = async (lang: string) => (await h.get('/api/notifications', admin).set('Accept-Language', lang).expect(200)).body.items[0];
    expect(await first('en')).toMatchObject({ kind: 'staff_account_created', countryId: gz, payload: { actorName: expect.stringMatching(/^User \d+$/), staffName: 'New Person' } });
    expect((await first('ar')).payload.staffName).toBe('موظف جديد');
    expect(JSON.stringify(await first('en'))).not.toMatch(new RegExp(`${made.body.id}|${holderUser.id}`));
  });

  it('an account a System Admin makes sends no notice, and an admin may give roles with an invitation too', async () => {
    const res = await invite(admin, mail(), at(eg, 'finance')).expect(201);
    expect(res.body.roles).toEqual(at(eg, 'finance'));
    expect(await h.admin(`select 1 from staff_notifications where payload->>'staffId' = $1`, [res.body.id])).toEqual([]);
    expect(code(await invite(admin, mail(), at(gz, 'country_manager')))).toEqual([409, 'duties_confirmation_required']);
    expect(code(await invite(admin, mail(), at(randomUUID(), 'view_only')))[0]).toBe(404);
  });

  it('refuses other roles, System Admin included, other countries and an invitation without a role, before any identity exists', async () => {
    const before = h.idp.created.length;
    for (const role of ['system_admin', 'country_manager', 'finance', 'sharia_reviewer']) {
      expect(code(await invite(holder, mail(), at(gz, role))), role).toEqual([403, 'staff_role_not_allowed']);
      expect(code(await invite(holder, mail(), at(gz, 'view_only', role))), role).toEqual([403, 'staff_role_not_allowed']);
    }
    for (const c of [eg, wb, randomUUID()]) {
      expect(code(await invite(holder, mail(), [...at(gz, 'view_only'), ...at(c, 'view_only')]))).toEqual([403, 'staff_country_not_allowed']);
      expect(code(await invite(holder, mail(), at(c, 'view_only')))).toEqual([403, 'staff_country_not_allowed']);
    }
    for (const roles of [undefined, []]) expect(code(await invite(holder, mail(), roles))).toEqual([422, 'staff_role_required']);
    expect(h.idp.created.length).toBe(before);
    expect(await h.admin(`select 1 from users where email = $1`, [`staff${n}@example.org`])).toEqual([]);
  });

  it('an email that is taken gets the same answer whoever has it, and that account is untouched', async () => {
    const other = await h.newUser([[eg, 'finance']]);
    const closed = await h.newUser([[eg, 'finance']]);
    await deactivate(admin, closed.id).expect(201);
    const read = () => h.admin(`select u.*, (select count(*) from user_country_roles r where r.user_id = u.id) as roles from users u where id = any($1::uuid[]) order by id`, [[other.id, closed.id]]);
    const before = await read();
    const answers = [];
    for (const u of [other, closed]) answers.push((await invite(holder, u.email, at(gz, 'view_only'))).body);
    expect(answers[0].error).toBe('user_exists');
    for (const x of answers) expect(x).toEqual(answers[0]);
    expect(await read()).toEqual(before);
  });

  it('lists only the people the holder manages', async () => {
    const mine = await h.newUser([[gz, 'case_worker']]);
    const hidden = [await h.newUser([[gz, 'finance']]), await h.newUser([[gz, 'case_worker'], [eg, 'case_worker']]), await h.newUser([[eg, 'case_worker']]), await h.newUser([])];
    const all = await listed(holder);
    expect(all.find((u) => u.id === mine.id)).toMatchObject({ roles: at(gz, 'case_worker'), access: [{ countryId: gz, roles: ['case_worker'] }] });
    const ids = all.map((u) => u.id);
    for (const u of [...hidden, holderUser, adminUser]) expect(ids).not.toContain(u.id);
    const page = await h.get('/api/users?limit=1', holder).expect(200);
    expect(page.body.items).toHaveLength(1);
    expect(page.body.nextCursor).toBeTruthy();
  });

  /** Every holder route about one person. */
  const acts = (id: string) => [
    () => deactivate(holder, id), () => revoke(holder, id, 'dashboard'), () => resend(holder, id), () => h.get(`/api/users/${id}/sign-in-status`, holder),
  ];

  it('refuses people with another role or another country, and hides those elsewhere', async () => {
    const cases: Array<[string, unknown[]]> = [
      [(await h.newUser([[gz, 'finance']])).id, [403, 'staff_out_of_reach', 'other_role']],
      [(await h.newUser([[gz, 'country_manager']])).id, [403, 'staff_out_of_reach', 'other_role']],
      [(await h.newUser([[gz, 'sharia_reviewer']])).id, [403, 'staff_out_of_reach', 'other_role']],
      [admin2.id, [403, 'staff_out_of_reach', 'other_role']],
      [(await h.newUser([[gz, 'case_worker'], [gz, 'finance']])).id, [403, 'staff_out_of_reach', 'other_role']],
      [(await h.newUser([[gz, 'case_worker'], [eg, 'finance']])).id, [403, 'staff_out_of_reach', 'other_role']],
      [(await h.newUser([[gz, 'case_worker'], [eg, 'case_worker']])).id, [403, 'staff_out_of_reach', 'other_country']],
      [(await h.newUser([[gz, 'case_worker'], [wb, 'case_worker']])).id, [403, 'staff_out_of_reach', 'other_country']],
      [holderUser.id, [403, 'staff_out_of_reach', 'self']],
    ];
    for (const [id, answer] of cases) {
      for (const act of acts(id)) expect(code(await act())).toEqual(answer);
      expect(await active(id)).toBe(true);
    }
    const unknown = (await deactivate(holder, randomUUID())).body;
    expect(unknown.error).toBe('user_not_found');
    for (const u of [await h.newUser([[eg, 'case_worker']]), await h.newUser([])]) {
      for (const act of acts(u.id)) {
        const r = await act();
        expect(r.status).toBe(404);
        expect(r.body).toEqual(unknown);
      }
    }
  });

  it('takes permissions away and never gives one', async () => {
    const u = await h.newUser([[gz, 'case_worker']]);
    await revoke(holder, u.id, 'intake').expect(201);
    await revoke(admin, u.id, 'records').expect(201);
    await revoke(admin, u.id, 'medical', gz, 'grant').expect(201);
    for (const p of ['intake', 'records', 'export', 'staff_accounts']) expect(code(await revoke(holder, u.id, p, gz, 'grant')), p).toEqual([403, 'staff_cannot_grant']);
    await revoke(holder, u.id, 'medical').expect(201);
    expect(code(await revoke(holder, u.id, 'intake', eg))).toEqual([403, 'staff_country_not_allowed']);
    expect(await changes(u.id)).toEqual(['intake', 'medical', 'records'].map((permission) => ({ permission, effect: 'revoke' })));
    const audit = await h.admin(`select 1 from audit_log where action = 'role_change' and user_id = $1 and context->>'userId' = $2 and context->>'permission' = 'intake'`, [holderUser.id, u.id]);
    expect(audit).toHaveLength(1);
  });

  it('a change left from a role the person no longer has does not stop the holder', async () => {
    const u = await h.newUser([[gz, 'case_worker']]);
    await h.admin(`insert into user_permission_overrides (user_id, country_id, permission, effect) values ($1, $2, 'intake', 'grant')`, [u.id, eg]);
    await revoke(holder, u.id, 'intake').expect(201);
  });

  it('deactivates own staff, with the warning about their families; only a System Admin opens the account again', async () => {
    const u = await h.newUser([[gz, 'case_worker']]);
    const s = await h.login(u);
    await h.admin(`insert into households (country_id, status, intake_source, preferred_language, case_worker_id, created_by) values ($1, 'active', 'staff', 'ar', $2, $2)`, [gz, u.id]);
    const warned = await deactivate(holder, u.id);
    expect([...code(warned), warned.body.params.count]).toEqual([409, 'holds_families', 1]);
    await deactivate(holder, u.id, { confirmFamilies: true, reason: 'left' }).expect(201);
    await h.get('/api/me', s).expect(401);
    expect(code(await h.post(`/api/users/${u.id}/reactivate`, holder, { opened: [] }))).toEqual([403, 'permission_denied']);
    expect(await active(u.id)).toBe(false);
    const shown = (await listed(admin)).find((x) => x.id === u.id)!;
    await h.post(`/api/users/${u.id}/reactivate`, admin, { opened: shown.access }).expect(200);
  });

  it('sends the invitation again to a person who has not signed in', async () => {
    const email = mail();
    const { id } = (await invite(holder, email, at(gz, 'intake_only')).expect(201)).body;
    expect((await h.get(`/api/users/${id}/sign-in-status`, holder).expect(200)).body).toEqual({ applicable: true, firstSignInPending: true });
    await resend(holder, id).expect(200);
    expect(h.idp.resends.filter((e) => e === email)).toHaveLength(2);
  });

  it('every other user route stays with System Admins', async () => {
    const u = (await invite(holder, mail(), at(gz, 'case_worker')).expect(201)).body as { id: string };
    const calls = [h.idp.mfaResets.length, h.idp.passwordResets.length, h.idp.signedOut.length];
    const key = () => randomUUID();
    for (const r of [
      await h.put(`/api/users/${u.id}/access`, holder, { access: [{ countryId: gz, roles: ['view_only'], permissions: [] }] }),
      await h.post(`/api/users/${u.id}/roles`, holder, { countryId: gz, role: 'view_only' }),
      await h.del(`/api/users/${u.id}/roles/${gz}/case_worker`, holder, {}),
      await h.post(`/api/users/${u.id}/system-admin`, holder, {}),
      await h.post(`/api/users/${u.id}/mfa-reset`, holder, {}),
      await h.post(`/api/users/${u.id}/reset-password`, holder, {}).set('Idempotency-Key', key()),
    ]) {
      expect(code(r)).toEqual([403, 'permission_denied']);
      expect(r.body.params.needsRole).toBe('system_admin');
    }
    expect([h.idp.mfaResets.length, h.idp.passwordResets.length, h.idp.signedOut.length]).toEqual(calls);
  });

  it('a person promoted while the deactivation waits is refused', async () => {
    const u = await h.newUser([[gz, 'case_worker']]);
    const res = await whileLocked(() => deactivate(holder, u.id), (q) => q(`insert into user_country_roles (user_id, country_id, role) values ($1, $2, 'country_manager')`, [u.id, gz]));
    expect(code(res)).toEqual([403, 'staff_out_of_reach', 'other_role']);
    expect(await active(u.id)).toBe(true);
  });

  it('a permission taken from the holder while the identity is being made: refused, and the identity is removed', async () => {
    const { user, session } = await newHolder();
    const email = mail();
    h.idp.delayMs = 600;
    try {
      const pending = Promise.resolve(invite(session, email, at(gz, 'view_only')));
      await wait(300);
      await revoke(admin, user.id, 'staff_accounts').expect(201);
      expect(code(await pending)).toEqual([403, 'staff_country_not_allowed']);
    } finally {
      h.idp.delayMs = 0;
    }
    expect(h.idp.users.has(email)).toBe(false);
    expect(await h.admin(`select 1 from users where email = $1`, [email])).toEqual([]);
  });

  it('nothing in a locked country', async () => {
    const { session, user } = await newHolder();
    await give(user, eg).expect(201);
    const [inGaza, inBoth] = [await h.newUser([[gz, 'case_worker']]), await h.newUser([[gz, 'case_worker'], [eg, 'view_only']])];
    await h.post(`/api/countries/${gz}/lock`, admin, { reason: 'incident' }).expect(201);
    try {
      expect(code(await invite(session, mail(), at(gz, 'view_only')))).toEqual([403, 'staff_country_not_allowed']);
      expect(code(await deactivate(session, inGaza.id))).toEqual([404, 'user_not_found']);
      expect(code(await deactivate(session, inBoth.id))).toEqual([403, 'staff_out_of_reach', 'other_country']);
      const ids = (await listed(session)).map((u) => u.id);
      expect(ids).not.toContain(inGaza.id);
      expect(ids).not.toContain(inBoth.id);
    } finally {
      await h.post(`/api/countries/${gz}/unlock`, admin, {}).expect(201);
    }
    await invite(session, mail(), at(eg, 'view_only')).expect(201);
  });
});
