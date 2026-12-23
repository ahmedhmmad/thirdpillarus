import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness } from '../../../test/harness';

// Own database: the "fewer than two admins" states must not be polluted by other tests' admins.
describe('system admin floor', () => {
  let h: Awaited<ReturnType<typeof startHarness>>;
  let gz: string, eg: string;
  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    eg = h.country('EG');
  });
  afterAll(() => h?.stop());

  it('a single admin can lock and unlock; deactivate/revoke refused when they would drop below 2', async () => {
    const a1u = await h.newUser([[gz, 'system_admin']]);
    const a1 = await h.login(a1u);
    await h.post(`/api/countries/${eg}/lock`, a1, { reason: 'x' }).expect(201); // the only admin
    await h.post(`/api/countries/${eg}/unlock`, a1, {}).expect(201);

    // bootstrap: adding a second admin is allowed
    const a2u = await h.newUser([[gz, 'view_only']]);
    await h.post(`/api/users/${a2u.id}/roles`, a1, { countryId: gz, role: 'system_admin', reason: 'second admin' }).expect(201);

    // two admins: removing either is refused
    await h.del(`/api/users/${a2u.id}/roles/${gz}/system_admin`, a1, { reason: 'x' }).expect(409);
    await h.post(`/api/users/${a2u.id}/deactivate`, a1, { reason: 'x' }).expect(409);
    expect(await h.admin(`select 1 from user_country_roles where user_id=$1 and role='system_admin'`, [a2u.id])).toHaveLength(1);

    // a third admin makes removing one fine; a second role row for the same admin does not count twice
    const a3u = await h.newUser([[gz, 'view_only']]);
    await h.post(`/api/users/${a3u.id}/roles`, a1, { countryId: gz, role: 'system_admin', reason: 'third' }).expect(201);
    await h.post(`/api/users/${a3u.id}/roles`, a1, { countryId: eg, role: 'system_admin', reason: 'third, EG' }).expect(201);
    await h.del(`/api/users/${a3u.id}/roles/${eg}/system_admin`, a1, { reason: 'dup row, count unchanged' }).expect(200);
    await h.post(`/api/users/${a3u.id}/deactivate`, a1, { reason: 'leaving' }).expect(201);

    // back to two: removing again is refused, also while a country is locked
    await h.post(`/api/countries/${eg}/lock`, a1, { reason: 'incident' }).expect(201);
    await h.del(`/api/users/${a2u.id}/roles/${gz}/system_admin`, a1, { reason: 'x' }).expect(409);
  });

  it('concurrent revokes/deactivates cannot drop below 2 admins', async () => {
    const active = () => h.admin<{ n: string }>(
      `select count(distinct r.user_id)::text n from user_country_roles r join users u on u.id=r.user_id where r.role='system_admin' and u.deactivated_at is null`)
      .then((r) => Number(r[0]!.n));
    const [row] = await h.admin<{ email: string; cognito_sub: string }>(
      `select u.email, u.cognito_sub from users u join user_country_roles r on r.user_id=u.id
       where r.role='system_admin' and u.deactivated_at is null limit 1`);
    const a = await h.login({ email: row!.email, sub: row!.cognito_sub });
    const mk = async () => {
      const u = await h.newUser([[gz, 'system_admin']]);
      return u;
    };
    while ((await active()) < 4) await mk();
    const admins = await h.admin<{ id: string }>(
      `select distinct r.user_id id from user_country_roles r join users u on u.id=r.user_id
       where r.role='system_admin' and u.deactivated_at is null and u.email <> $1`, [row!.email]);
    // 4 active: take it down to exactly 3 first, then race two removals
    await h.post(`/api/users/${admins[0]!.id}/deactivate`, a, { reason: 'trim' }).expect(201);
    expect(await active()).toBe(3);
    const [x, y] = [admins[1]!.id, admins[2]!.id];
    const res = await Promise.all([
      h.del(`/api/users/${x}/roles/${gz}/system_admin`, a, { reason: 'race' }),
      h.del(`/api/users/${y}/roles/${gz}/system_admin`, a, { reason: 'race' }),
    ]);
    expect(res.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await active()).toBe(2);

    // same for deactivate: restore to 3, race two deactivations
    await mk();
    expect(await active()).toBe(3);
    const rest = await h.admin<{ id: string }>(
      `select distinct r.user_id id from user_country_roles r join users u on u.id=r.user_id
       where r.role='system_admin' and u.deactivated_at is null and u.email <> $1`, [row!.email]);
    const dres = await Promise.all(rest.map((u) => h.post(`/api/users/${u.id}/deactivate`, a, { reason: 'race' })));
    expect(dres.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await active()).toBe(2);
  });

  it('no audit entry for deactivating an already-deactivated user or an unchanged override', async () => {
    const [row] = await h.admin<{ id: string; email: string; cognito_sub: string }>(
      `select u.id, u.email, u.cognito_sub from users u join user_country_roles r on r.user_id=u.id
       where r.role='system_admin' and u.deactivated_at is null limit 1`);
    const a = await h.login({ email: row!.email, sub: row!.cognito_sub });
    const t = await h.newUser([[gz, 'view_only']]);
    await h.post(`/api/users/${t.id}/deactivate`, a, { reason: 'first' }).expect(201);
    await h.post(`/api/users/${t.id}/deactivate`, a, { reason: 'second' }).expect(201);
    expect(await h.admin(`select 1 from audit_log where action='user_deactivation' and context->>'userId'=$1`, [t.id])).toHaveLength(1);
    const t2 = await h.newUser([[gz, 'view_only']]);
    const o = { countryId: gz, permission: 'medical', effect: 'grant', reason: 'r' };
    await h.post(`/api/users/${t2.id}/overrides`, a, o).expect(201);
    await h.post(`/api/users/${t2.id}/overrides`, a, o).expect(201);
    expect(await h.admin(`select 1 from audit_log where action='role_change' and context->>'userId'=$1`, [t2.id])).toHaveLength(1);
  });
});
