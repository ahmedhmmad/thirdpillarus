import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness, type Session } from '../../../test/harness';

const PW = 'Tmp-Secret-7Qx!zR';

describe('POST /api/users/create: direct creation with a temporary password', () => {
  let h: Awaited<ReturnType<typeof startHarness>>;
  let gz: string, eg: string;
  let admin: Session;
  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    eg = h.country('EG');
    admin = await h.login(await h.newUser([[gz, 'system_admin']]));
  });
  afterAll(() => h?.stop());

  const create = (s: Session, body: object, key: string = randomUUID()) => h.post('/api/users/create', s, body).set('Idempotency-Key', key);
  // A grant of intake_only fails inside the database transaction while failingGrants runs.
  const failing = () => ({ roles: [{ countryId: gz, role: 'intake_only' }] });
  const failingGrants = async (fn: () => Promise<unknown>) => {
    await h.admin(`create or replace function public.t18b_fail() returns trigger language plpgsql as $$
      begin raise exception 'simulated database failure'; end $$`);
    await h.admin(`create trigger t18b_fail before insert on user_country_roles for each row
      when (new.role = 'intake_only') execute function public.t18b_fail()`);
    try {
      await fn();
    } finally {
      await h.admin(`drop trigger t18b_fail on user_country_roles`);
    }
  };
  const body = (email: string, extra: object = {}) => ({
    email, nameEn: 'Created Person', nameAr: 'شخص', locale: 'en', temporaryPassword: PW,
    roles: [{ countryId: gz, role: 'case_worker' }, { countryId: eg, role: 'view_only' }], ...extra,
  });

  it('systemAdmin: true with no roles makes the person System Admin in every country, audited', async () => {
    const all = await h.admin<{ id: string }>(`select id from countries`);
    const res = await create(admin, { email: 'allsa@example.org', nameEn: 'All SA', locale: 'en', temporaryPassword: PW, roles: [], systemAdmin: true }).expect(201);
    const held = await h.admin<{ country_id: string }>(
      `select country_id from user_country_roles where user_id = $1 and role = 'system_admin'`, [res.body.id]);
    expect(held.map((r) => r.country_id).sort()).toEqual(all.map((r) => r.id).sort());
    const audits = await h.admin(`select 1 from audit_log where kind = 'business' and action = 'role_change' and context->>'userId' = $1`, [res.body.id]);
    expect(audits).toHaveLength(all.length);
    const s = await h.login({ email: 'allsa@example.org', sub: h.idp.users.get('allsa@example.org')! });
    const me = await h.get('/api/me', s).expect(200);
    expect(me.body.isSystemAdmin).toBe(true);
  });

  it('refuses no roles and no systemAdmin with a clear message', async () => {
    const res = await create(admin, { email: 'none@example.org', nameEn: 'None', locale: 'en', temporaryPassword: PW, roles: [] });
    expect([400, 422]).toContain(res.status);
    expect(JSON.stringify(res.body)).toContain('Choose at least one role, or make the person a System Admin.');
  });

  it('needs an Idempotency-Key', async () => {
    await h.post('/api/users/create', admin, body('nokey@example.org')).expect(400);
  });

  it('creates the identity with the temporary password, the user and the grants, sends no email, and the person can sign in', async () => {
    const mailsBefore = h.mailer.sent.length;
    const res = await create(admin, body('Created@Example.org')).expect(201);
    expect(res.body).toMatchObject({ email: 'created@example.org', nameEn: 'Created Person', nameAr: 'شخص', locale: 'en' });
    expect(res.body.roles).toEqual(expect.arrayContaining([{ countryId: gz, role: 'case_worker' }, { countryId: eg, role: 'view_only' }]));
    expect(JSON.stringify(res.body)).not.toContain(PW);
    expect(h.idp.tempPasswords.get('created@example.org')).toBe(PW);
    expect(h.mailer.sent.length).toBe(mailsBefore);
    const roles = await h.admin<{ country_id: string; role: string }>(
      `select country_id, role from user_country_roles where user_id = $1 order by role`, [res.body.id]);
    expect(roles).toEqual([{ country_id: gz, role: 'case_worker' }, { country_id: eg, role: 'view_only' }]);
    const audits = await h.admin<{ context: { action: string; userId: string } }>(
      `select context from audit_log where kind = 'business' and action = 'role_change' and context->>'userId' = $1`, [res.body.id]);
    expect(audits).toHaveLength(2);
    // Signs in (hosted UI forces the new password and TOTP first); the identity's sub was bound at creation.
    const s = await h.login({ email: 'created@example.org', sub: h.idp.users.get('created@example.org')! });
    const me = await h.get('/api/me', s).expect(200);
    expect(me.body.email).toBe('created@example.org');
  });

  it('when the provider returns no sub, first sign-in matches the verified email and binds the sub', async () => {
    h.idp.returnSub = false;
    let res;
    try {
      res = await create(admin, body('nosub@example.org')).expect(201);
    } finally {
      h.idp.returnSub = true;
    }
    const [row] = await h.admin<{ cognito_sub: string | null }>(`select cognito_sub from users where id = $1`, [res.body.id]);
    expect(row!.cognito_sub).toBeNull();
    await h.login({ email: 'nosub@example.org', sub: 'sub-from-first-sign-in' });
    const [bound] = await h.admin<{ cognito_sub: string }>(`select cognito_sub from users where id = $1`, [res.body.id]);
    expect(bound!.cognito_sub).toBe('sub-from-first-sign-in');
  });

  it('409 on a duplicate email (invited or created)', async () => {
    await h.post('/api/users', admin, { email: 'dup@example.org', nameEn: 'Invited' }).expect(201);
    const createdBefore = h.idp.created.length;
    const res = await create(admin, body('DUP@example.org')).expect(409);
    expect(JSON.stringify(res.body)).not.toContain(PW);
    expect(h.idp.created.length).toBe(createdBefore);
  });

  it('422 weak_password when the password breaks the pool policy; nothing is created', async () => {
    for (const weak of ['short1!A', 'alllowercase123!', 'ALLUPPERCASE123!', 'NoDigitsHere!!', 'NoSymbols12345', '']) {
      const res = await create(admin, body('weak@example.org', { temporaryPassword: weak })).expect(422);
      expect(res.body.error).toBe('weak_password');
      expect(JSON.stringify(res.body)).not.toContain(weak || '\u0000');
    }
    expect(h.idp.users.has('weak@example.org')).toBe(false);
    expect(await h.admin(`select 1 from users where email = 'weak@example.org'`)).toHaveLength(0);
  });

  it('422 weak_password when the provider itself rejects the password', async () => {
    h.idp.rejectPasswords = true;
    try {
      const res = await create(admin, body('idpweak@example.org')).expect(422);
      expect(res.body.error).toBe('weak_password');
    } finally {
      h.idp.rejectPasswords = false;
    }
    expect(await h.admin(`select 1 from users where email = 'idpweak@example.org'`)).toHaveLength(0);
  });

  it('403 without the users permission', async () => {
    const cm = await h.login(await h.newUser([[gz, 'country_manager']]));
    await create(cm, body('forbidden@example.org')).expect(403);
    expect(h.idp.users.has('forbidden@example.org')).toBe(false);
  });

  it('422 without at least one role grant', async () => {
    await create(admin, body('noroles@example.org', { roles: [] })).expect(422);
  });

  it('an unknown country is refused before any identity is created', async () => {
    const createdBefore = h.idp.created.length;
    await create(admin, body('unknown@example.org', { roles: [{ countryId: randomUUID(), role: 'view_only' }] })).expect(404);
    expect(h.idp.created.length).toBe(createdBefore);
  });

  it('a failed database step deletes the identity created in this call', async () => {
    await failingGrants(() => create(admin, body('rollback@example.org', failing())).expect(500));
    expect(h.idp.created).toContain('rollback@example.org');
    expect(h.idp.deleted).toContain('rollback@example.org');
    expect(h.idp.users.has('rollback@example.org')).toBe(false);
    expect(await h.admin(`select 1 from users where email = 'rollback@example.org'`)).toHaveLength(0);
    await create(admin, body('rollback@example.org')).expect(201);
  });

  it('an identity left over from a failed attempt is replaced, so the new temporary password applies', async () => {
    h.idp.users.set('leftover@example.org', 'sub-leftover');
    h.idp.tempPasswords.set('leftover@example.org', 'Old-Password-123!');
    const res = await create(admin, body('leftover@example.org')).expect(201);
    expect(h.idp.tempPasswords.get('leftover@example.org')).toBe(PW);
    const [row] = await h.admin<{ cognito_sub: string }>(`select cognito_sub from users where id = $1`, [res.body.id]);
    expect(row!.cognito_sub).toBe(h.idp.users.get('leftover@example.org'));
    expect(row!.cognito_sub).not.toBe('sub-leftover');
  });

  it('two concurrent creates (and a create racing an invite) for one email: one wins, and its identity survives', async () => {
    h.idp.delayMs = 300; // the first identity exists, uncommitted, while the second request arrives
    let results;
    try {
      results = await Promise.all([
        create(admin, body('race@example.org', { temporaryPassword: 'Race-Password-A1!' })),
        create(admin, body('race@example.org', { temporaryPassword: 'Race-Password-B2!' })),
        h.post('/api/users', admin, { email: 'race@example.org', nameEn: 'Invite racer' }),
      ]);
    } finally {
      h.idp.delayMs = 0;
    }
    const statuses = results.map((r) => r.status).sort();
    expect(statuses).toEqual([201, 409, 409]);
    const [row] = await h.admin<{ cognito_sub: string }>(`select cognito_sub from users where email = 'race@example.org'`);
    expect(row!.cognito_sub).toBeTruthy();
    expect(h.idp.users.get('race@example.org')).toBe(row!.cognito_sub);
    // and the winner's password is the one Cognito holds
    const winner = results.find((r) => r.status === 201)!;
    if (winner.body.nameEn === 'Invite racer') expect(h.idp.tempPasswords.has('race@example.org')).toBe(false);
    else expect(['Race-Password-A1!', 'Race-Password-B2!']).toContain(h.idp.tempPasswords.get('race@example.org'));
    await h.login({ email: 'race@example.org', sub: row!.cognito_sub });
  });

  it('a replay with the same key returns the stored response without creating again', async () => {
    const key = randomUUID();
    const first = await create(admin, body('replay@example.org'), key).expect(201);
    const createdBefore = h.idp.created.length;
    const again = await create(admin, body('replay@example.org'), key).expect(201);
    expect(again.body.id).toBe(first.body.id);
    expect(h.idp.created.length).toBe(createdBefore);
    // The password is not part of the stored request hash, so a replay differing only in it is the same request;
    // any other change is still a reused key.
    await create(admin, body('replay@example.org', { temporaryPassword: 'Other-Password-55!' }), key).expect(201);
    await create(admin, body('replay@example.org', { nameEn: 'Changed' }), key).expect(422);
  });

  it('the temporary password is never persisted: not in audit_log, idempotency_keys, outbox_messages or users', async () => {
    const secret = 'Never-Stored-9xK!pq';
    const res = await create(admin, body('secret@example.org', { temporaryPassword: secret })).expect(201);
    expect(res.status).toBe(201);
    // also after a failed attempt, which goes through the error paths
    await failingGrants(() => create(admin, body('secret2@example.org', { ...failing(), temporaryPassword: secret })).expect(500));
    for (const table of ['audit_log', 'idempotency_keys', 'outbox_messages', 'users', 'user_country_roles', 'sessions']) {
      const hits = await h.admin(`select 1 from ${table} t where t::text like $1`, [`%${secret}%`]);
      expect(hits, table).toHaveLength(0);
    }
  });

  it('the temporary password never reaches the logs', async () => {
    const secret = 'Never-Logged-4Zw!mn';
    const chunks: string[] = [];
    const out = process.stdout.write.bind(process.stdout);
    const err = process.stderr.write.bind(process.stderr);
    const tap = (orig: typeof out) => ((c: unknown, ...rest: unknown[]) => { chunks.push(String(c)); return (orig as (...a: unknown[]) => boolean)(c, ...rest); }) as typeof out;
    process.stdout.write = tap(out);
    process.stderr.write = tap(err);
    const origLog = console.log, origErr = console.error, origWarn = console.warn;
    console.log = console.error = console.warn = (...a: unknown[]) => { chunks.push(a.map(String).join(' ')); };
    h.idp.fail = true;
    try {
      await create(admin, body('logs1@example.org', { temporaryPassword: secret })).expect(502);
    } finally {
      h.idp.fail = false;
    }
    try {
      await failingGrants(() => create(admin, body('logs2@example.org', { ...failing(), temporaryPassword: secret })).expect(500));
      await create(admin, body('logs3@example.org', { temporaryPassword: secret })).expect(201);
    } finally {
      process.stdout.write = out;
      process.stderr.write = err;
      console.log = origLog; console.error = origErr; console.warn = origWarn;
    }
    expect(chunks.join('\n')).toContain('identity provider failed'); // the tap saw the error logs
    expect(chunks.join('\n')).toContain('simulated database failure');
    expect(chunks.join('\n')).not.toContain(secret);
  });
});
