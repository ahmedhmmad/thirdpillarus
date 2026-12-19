import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startHarness } from '../../../test/harness';

describe('admin: resend invite and reset password (Cognito sends the email)', () => {
  let h: Awaited<ReturnType<typeof startHarness>>;
  let gz: string;
  let admin: Awaited<ReturnType<typeof h.login>>;
  let adminUser: Awaited<ReturnType<typeof h.newUser>>;
  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    adminUser = await h.newUser([[gz, 'system_admin']]);
    admin = await h.login(adminUser);
  });
  afterAll(() => h?.stop());

  const target = async (confirmed: boolean) => {
    const u = await h.newUser([[gz, 'view_only']]);
    h.idp.users.set(u.email, u.sub);
    if (confirmed) h.idp.confirmed.add(u.email);
    return u;
  };
  const post = (path: string, s: typeof admin, body: object = { reason: 'forgot it' }, key: string = randomUUID()) =>
    h.post(path, s, body).set('Idempotency-Key', key);

  it('sign-in status says whether first sign-in is pending', async () => {
    const pending = await target(false);
    const done = await target(true);
    expect((await h.get(`/api/users/${pending.id}/sign-in-status`, admin).expect(200)).body).toEqual({ applicable: true, firstSignInPending: true });
    expect((await h.get(`/api/users/${done.id}/sign-in-status`, admin).expect(200)).body).toEqual({ applicable: true, firstSignInPending: false });
    const noNative = await h.newUser([[gz, 'view_only']]);
    expect((await h.get(`/api/users/${noNative.id}/sign-in-status`, admin).expect(200)).body).toEqual({ applicable: false, firstSignInPending: false });
  });

  it('resend invite asks Cognito to resend, sends no app email, returns no password, and is audited', async () => {
    const u = await target(false);
    const mails = h.mailer.sent.length;
    const res = await post(`/api/users/${u.id}/resend-invite`, admin).expect(200);
    expect(res.body).toEqual({ ok: true });
    expect(h.idp.resends).toContain(u.email);
    expect(h.mailer.sent.length).toBe(mails);
    const rows = await h.admin<{ reason: string; actor_user_id: string | null; context: object }>(
      `select * from audit_log where kind = 'business' and action = 'invite_resend' and context->>'userId' = $1`, [u.id]);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.reason).toBe('forgot it');
  });

  it('resend invite is refused for a confirmed account, naming Reset password', async () => {
    const u = await target(true);
    const res = await post(`/api/users/${u.id}/resend-invite`, admin).expect(409);
    expect(res.body.error).toBe('invite_already_accepted');
    expect(res.body.message).toContain('Reset password');
    expect(h.idp.resends).not.toContain(u.email);
  });

  it('reset password resets in Cognito, signs the person out everywhere, and is audited', async () => {
    const u = await target(true);
    const res = await post(`/api/users/${u.id}/reset-password`, admin).expect(200);
    expect(res.body).toEqual({ ok: true });
    expect(h.idp.passwordResets).toContain(u.email);
    expect(h.idp.signedOut).toContain(u.email);
    const rows = await h.admin(`select 1 from audit_log where kind = 'business' and action = 'password_reset' and context->>'userId' = $1`, [u.id]);
    expect(rows).toHaveLength(1);
  });

  it('reset password is refused for an invited person who has not signed in, naming Resend invite', async () => {
    const u = await target(false);
    const res = await post(`/api/users/${u.id}/reset-password`, admin).expect(409);
    expect(res.body.error).toBe('sign_in_pending');
    expect(res.body.message).toContain('Resend invite');
    expect(h.idp.passwordResets).not.toContain(u.email);
  });

  it('reset password is refused for your own account, naming Account settings', async () => {
    h.idp.users.set(adminUser.email, adminUser.sub);
    h.idp.confirmed.add(adminUser.email);
    const res = await post(`/api/users/${adminUser.id}/reset-password`, admin).expect(409);
    expect(res.body.error).toBe('cannot_reset_own_password');
    expect(res.body.message).toContain('Account settings');
    expect(h.idp.passwordResets).not.toContain(adminUser.email);
  });

  it('both are refused for a deactivated user', async () => {
    const u = await target(true);
    await h.admin(`update users set deactivated_at = now() where id = $1`, [u.id]);
    for (const p of ['resend-invite', 'reset-password']) {
      const res = await post(`/api/users/${u.id}/${p}`, admin).expect(409);
      expect(res.body.error).toBe('user_deactivated');
    }
    expect(h.idp.passwordResets).not.toContain(u.email);
  });

  it('both are refused for the system user (it is hidden from the list and has no sign-in)', async () => {
    const [sys] = await h.admin<{ id: string }>(`select id from users where is_system`);
    for (const p of ['resend-invite', 'reset-password']) {
      const res = await post(`/api/users/${sys!.id}/${p}`, admin).expect(404);
      expect(res.body.error).toBe('user_not_found');
      expect(res.body.message).toContain('system');
    }
  });

  it('a person with no native identity gets a clear refusal', async () => {
    const u = await h.newUser([[gz, 'view_only']]);
    await post(`/api/users/${u.id}/reset-password`, admin).expect(409);
    await post(`/api/users/${u.id}/resend-invite`, admin).expect(409);
  });

  it('403 without the users permission; nothing is called', async () => {
    const cm = await h.login(await h.newUser([[gz, 'country_manager']]));
    const u = await target(true);
    await post(`/api/users/${u.id}/reset-password`, cm).expect(403);
    await post(`/api/users/${u.id}/resend-invite`, cm).expect(403);
    await h.get(`/api/users/${u.id}/sign-in-status`, cm).expect(403);
    expect(h.idp.passwordResets).not.toContain(u.email);
  });

  it('404 for an unknown user, 400 without an Idempotency-Key, 502 when Cognito is down (and no audit)', async () => {
    await post(`/api/users/${randomUUID()}/reset-password`, admin).expect(404);
    const u = await target(true);
    await h.post(`/api/users/${u.id}/reset-password`, admin, { reason: 'x' }).expect(400);
    h.idp.fail = true;
    try {
      await post(`/api/users/${u.id}/reset-password`, admin).expect(502);
    } finally {
      h.idp.fail = false;
    }
    expect(await h.admin(`select 1 from audit_log where action = 'password_reset' and context->>'userId' = $1`, [u.id])).toHaveLength(0);
  });

  it('reset password: if the sign-out fails nothing is reset; if the reset fails after sign-out, 502; neither is audited', async () => {
    for (const at of ['signout', 'reset'] as const) {
      const u = await target(true);
      h.idp.failResetAt = at;
      try {
        const res = await post(`/api/users/${u.id}/reset-password`, admin).expect(502);
        expect(res.body.error).toBe('identity_provider_unavailable');
      } finally {
        h.idp.failResetAt = null;
      }
      expect(h.idp.passwordResets).not.toContain(u.email);
      expect(h.idp.signedOut.includes(u.email)).toBe(at === 'reset');
      expect(await h.admin(`select 1 from audit_log where action = 'password_reset' and context->>'userId' = $1`, [u.id])).toHaveLength(0);
    }
  });

  it('a replay with the same key does not reset again', async () => {
    const u = await target(true);
    const key = randomUUID();
    await post(`/api/users/${u.id}/reset-password`, admin, { reason: 'r' }, key).expect(200);
    await post(`/api/users/${u.id}/reset-password`, admin, { reason: 'r' }, key).expect(200);
    expect(h.idp.passwordResets.filter((e) => e === u.email)).toHaveLength(1);
  });
});
