import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness } from '../../../test/harness';

describe('two-step sign-in status and admin reset', () => {
  let h: Awaited<ReturnType<typeof startHarness>>;
  let gz: string;
  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
  });
  afterAll(() => h?.stop());

  it('GET /api/me/mfa needs a session', async () => {
    await h.withOrigin(h.http().get('/api/me/mfa')).expect(401);
  });

  it('GET /api/me/mfa reports what the identity provider says for the signed-in person', async () => {
    const u = await h.newUser([[gz, 'view_only']]);
    const s = await h.login(u);
    // no native identity (federated or none)
    expect((await h.get('/api/me/mfa', s).expect(200)).body).toEqual({ applicable: false, enabled: false });
    h.idp.users.set(u.email, u.sub);
    expect((await h.get('/api/me/mfa', s).expect(200)).body).toEqual({ applicable: true, enabled: false });
    h.idp.mfaOn.add(u.email);
    expect((await h.get('/api/me/mfa', s).expect(200)).body).toEqual({ applicable: true, enabled: true });
  });

  it('an admin reset switches the identity provider preference off and is audited with the reason', async () => {
    const a = await h.login(await h.newUser([[gz, 'system_admin']]));
    const t = await h.newUser([[gz, 'view_only']]);
    h.idp.users.set(t.email, t.sub);
    h.idp.mfaOn.add(t.email);
    const res = await h.post(`/api/users/${t.id}/mfa-reset`, a, { reason: 'lost phone' }).expect(200);
    expect(res.body).toEqual({ ok: true });
    expect(h.idp.mfaResets).toContain(t.email);
    expect(h.idp.mfaOn.has(t.email)).toBe(false);
    const rows = await h.admin<{ reason: string; context: { userId: string } }>(
      `select reason, context from audit_log where kind = 'business' and action = 'mfa_reset' and context->>'userId' = $1`, [t.id]);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.reason).toBe('lost phone');
    expect(JSON.stringify(rows[0]!.context)).not.toContain(t.email);
  });

  it('looks the person up by their bound sub, not by email', async () => {
    const u = await h.newUser([[gz, 'view_only']]);
    const s = await h.login(u);
    // a pool identity with the same email but another sub is not this person
    h.idp.users.set(u.email, `other-${u.sub}`);
    h.idp.mfaOn.add(u.email);
    expect((await h.get('/api/me/mfa', s).expect(200)).body).toEqual({ applicable: false, enabled: false });
    const a = await h.login(await h.newUser([[gz, 'system_admin']]));
    await h.post(`/api/users/${u.id}/mfa-reset`, a, { reason: 'x' }).expect(409);
    expect(h.idp.mfaOn.has(u.email)).toBe(true);
  });

  it('a user whose sub is not bound yet (never signed in) is looked up by email', async () => {
    const a = await h.login(await h.newUser([[gz, 'system_admin']]));
    const t = await h.newUser([[gz, 'view_only']]);
    await h.admin(`update users set cognito_sub = null where id = $1`, [t.id]);
    h.idp.users.set(t.email, 'pool-sub-not-yet-bound');
    h.idp.mfaOn.add(t.email);
    await h.post(`/api/users/${t.id}/mfa-reset`, a, { reason: 'lost phone' }).expect(200);
    expect(h.idp.mfaOn.has(t.email)).toBe(false);
  });

  it('a reason is optional, but must be text when given', async () => {
    const a = await h.login(await h.newUser([[gz, 'system_admin']]));
    const t = await h.newUser([[gz, 'view_only']]);
    await h.post(`/api/users/${t.id}/mfa-reset`, a, { reason: 5 }).expect(422);
    expect((await h.post(`/api/users/${t.id}/mfa-reset`, a, { reason: '  ' })).status).not.toBe(422); // the page sends an empty box: no reason, accepted
  });

  it('a non-admin cannot reset', async () => {
    const cm = await h.login(await h.newUser([[gz, 'country_manager']]));
    const t = await h.newUser([[gz, 'view_only']]);
    h.idp.users.set(t.email, t.sub);
    const before = h.idp.mfaResets.length;
    await h.post(`/api/users/${t.id}/mfa-reset`, cm, { reason: 'x' }).expect(403);
    expect(h.idp.mfaResets.length).toBe(before);
  });

  it('an unknown user id is 404 user_not_found with a sentence', async () => {
    const a = await h.login(await h.newUser([[gz, 'system_admin']]));
    const res = await h.post('/api/users/00000000-0000-4000-8000-000000000000/mfa-reset', a, { reason: 'x' }).expect(404);
    expect(res.body).toMatchObject({ error: 'user_not_found' });
    expect(typeof res.body.message).toBe('string');
  });

  it('a user with no native identity is 409 mfa_not_applicable and nothing is audited', async () => {
    const a = await h.login(await h.newUser([[gz, 'system_admin']]));
    const t = await h.newUser([[gz, 'view_only']]); // not in the fake pool: federated
    const res = await h.post(`/api/users/${t.id}/mfa-reset`, a, { reason: 'x' }).expect(409);
    expect(res.body).toEqual({
      error: 'mfa_not_applicable',
      message: 'This user has no password sign-in here (for example Google or Microsoft), so two-step sign-in is managed by that account.',
    });
    expect(await h.admin(`select 1 from audit_log where action = 'mfa_reset' and context->>'userId' = $1`, [t.id])).toHaveLength(0);
  });

  it('a deactivated user can still be reset, and an admin can reset themself', async () => {
    const adminU = await h.newUser([[gz, 'system_admin']]);
    const a = await h.login(adminU);
    h.idp.users.set(adminU.email, adminU.sub);
    await h.post(`/api/users/${adminU.id}/mfa-reset`, a, { reason: 'self' }).expect(200);
    const t = await h.newUser([[gz, 'view_only']]);
    h.idp.users.set(t.email, t.sub);
    await h.admin(`update users set deactivated_at = now() where id = $1`, [t.id]);
    await h.post(`/api/users/${t.id}/mfa-reset`, a, { reason: 'returning' }).expect(200);
  });

  it('an identity provider outage is a clear 502, nothing audited', async () => {
    const a = await h.login(await h.newUser([[gz, 'system_admin']]));
    const t = await h.newUser([[gz, 'view_only']]);
    h.idp.users.set(t.email, t.sub);
    h.idp.fail = true;
    try {
      const res = await h.post(`/api/users/${t.id}/mfa-reset`, a, { reason: 'x' }).expect(502);
      expect(res.body).toMatchObject({ error: 'identity_provider_unavailable' });
    } finally {
      h.idp.fail = false;
    }
    expect(await h.admin(`select 1 from audit_log where action = 'mfa_reset' and context->>'userId' = $1`, [t.id])).toHaveLength(0);
  });
});
