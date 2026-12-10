import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Controller, Get, Module, Param, Post, Req } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import pg from 'pg';
import { exportJWK, generateKeyPair, SignJWT, type JWK } from 'jose';
import { startTestDb, type TestDb } from '@bms/test-db';
import { PlatformModule } from '../../platform/platform.module';
import { Permission } from '../../platform/permission';
import type { RequestCtx } from '../../platform/tx';
import { findUnguardedRoutes, listRoutes } from '../../platform/routes';
import type { SecretSource } from '../../platform/origin.guard';
import { AuthModule } from './auth.module';

const SECRET = 'origin-secret';
const POOL = 'eu-west-1_TESTPOOL1';
const CLIENT = 'test-client-id';
const ISS = `https://cognito-idp.eu-west-1.amazonaws.com/${POOL}`;
const MIN = 60_000;

@Controller('x')
class ProbeController {
  @Get('whoami')
  @Permission('dashboard', 'global')
  whoami(@Req() req: { ctx: RequestCtx }): RequestCtx {
    return req.ctx;
  }

  @Post('act')
  @Permission('dashboard', 'global')
  act(): { ok: true } {
    return { ok: true };
  }

  @Get('c/:countryId/dash')
  @Permission('dashboard', 'country')
  dashByParam(@Param('countryId') id: string): { id: string } {
    return { id };
  }

  @Get('rates-only')
  @Permission('rates', 'global')
  ratesOnly(): { ok: true } {
    return { ok: true };
  }

  @Get('users-only')
  @Permission('users', 'global')
  usersOnly(): { ok: true } {
    return { ok: true };
  }

  @Get('c/:countryId/intake')
  @Permission('intake', 'country')
  intakeByParam(@Param('countryId') id: string): { id: string } {
    return { id };
  }

  @Get('c-header')
  @Permission('intake', 'country')
  intakeByHeader(): { ok: true } {
    return { ok: true };
  }
}

@Module({ controllers: [ProbeController] })
class ProbeModule {}

describe('auth and sessions', () => {
  let db: TestDb;
  let app: INestApplication;
  let nowMs = Date.now();
  let privateKey: CryptoKey;
  let gz: string, eg: string, wb: string;
  let seq = 0;

  const admin = async <T extends pg.QueryResultRow>(text: string, params: unknown[] = []) => {
    const c = new pg.Client({ connectionString: db.url });
    await c.connect();
    try {
      return (await c.query<T>(text, params)).rows;
    } finally {
      await c.end();
    }
  };
  const http = () => request(app.getHttpServer());
  const withOrigin = (r: request.Test) => r.set('x-origin-secret', SECRET);

  const sign = (claims: Record<string, unknown>, opts: { aud?: string } = {}) =>
    new SignJWT({ token_use: 'id', ...claims })
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .setIssuer(ISS)
      .setAudience(opts.aud ?? CLIENT)
      .setIssuedAt()
      .setExpirationTime('1h')
      .sign(privateKey);

  const newUser = async (roles: Array<[string, string]>, opts: { withSub?: boolean } = {}) => {
    const n = ++seq;
    const email = `u${n}@example.org`;
    const sub = `sub-${n}`;
    const [row] = await admin<{ id: string }>(
      `insert into users (email, name_en, cognito_sub) values ($1, $2, $3) returning id`,
      [email, `User ${n}`, opts.withSub ? sub : null],
    );
    for (const [country, role] of roles) {
      await admin(`insert into user_country_roles (user_id, country_id, role) values ($1,$2,$3)`, [row!.id, country, role]);
    }
    return { id: row!.id, email, sub };
  };

  const exchange = async (u: { email: string; sub: string }, extra: Record<string, unknown> = {}) =>
    withOrigin(http().post('/api/auth/exchange'))
      .send({ idToken: await sign({ sub: u.sub, email: u.email, email_verified: true, ...extra }) });

  const cookies = (res: request.Response): { session: string; csrf: string; raw: string[] } => {
    const raw = ([] as string[]).concat(res.headers['set-cookie'] ?? []);
    const val = (name: string) => raw.find((c) => c.startsWith(`${name}=`))?.split(';')[0]?.split('=')[1] ?? '';
    return { session: val('bms_session'), csrf: val('bms_csrf'), raw };
  };

  const login = async (u: { email: string; sub: string }) => {
    const res = await exchange(u);
    expect(res.status).toBe(201);
    return cookies(res);
  };
  const get = (path: string, c: { session: string }) =>
    withOrigin(http().get(path)).set('Cookie', `bms_session=${c.session}`);
  const post = (path: string, c: { session: string; csrf: string }, csrf: string | null = c.csrf) => {
    const r = withOrigin(http().post(path)).set('Cookie', `bms_session=${c.session}; bms_csrf=${c.csrf}`);
    return csrf === null ? r : r.set('x-csrf-token', csrf);
  };

  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
    const c = await admin<{ id: string; code: string }>(`select id, code from countries`);
    gz = c.find((r) => r.code === 'GZ')!.id;
    eg = c.find((r) => r.code === 'EG')!.id;
    wb = c.find((r) => r.code === 'WB')!.id;

    const { publicKey, privateKey: pk } = await generateKeyPair('RS256', { extractable: true });
    privateKey = pk;
    const jwk: JWK = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };

    const secrets: SecretSource = { get: () => Promise.resolve([SECRET]) };
    const mod = await Test.createTestingModule({
      imports: [
        PlatformModule.register({ db: { url: db.url, role: 'app_api', max: 8 }, secrets }),
        AuthModule.register({
          userPoolId: POOL,
          clientId: CLIENT,
          region: 'eu-west-1',
          jwks: { keys: [jwk] } as never,
          clock: { now: () => new Date(nowMs) },
        }),
        ProbeModule,
      ],
    }).compile();
    app = mod.createNestApplication();
    await app.init();
  });
  afterAll(async () => {
    await app?.close();
    await db?.stop();
  });

  describe('exchange', () => {
    it('uninvited email -> 403 and no session', async () => {
      const res = await exchange({ email: 'stranger@example.org', sub: 'sub-stranger' });
      expect(res.status).toBe(403);
      expect(cookies(res).session).toBe('');
    });

    it('invalid signature/audience -> 401', async () => {
      const u = await newUser([[gz, 'case_worker']]);
      const wrongAud = await withOrigin(http().post('/api/auth/exchange'))
        .send({ idToken: await sign({ sub: u.sub, email: u.email, email_verified: true }, { aud: 'other' }) });
      expect(wrongAud.status).toBe(401);
      await withOrigin(http().post('/api/auth/exchange')).send({ idToken: 'garbage' }).expect(401);
      await withOrigin(http().post('/api/auth/exchange')).send({}).expect(422);
    });

    it('invite match requires email_verified; binds cognito_sub once', async () => {
      const u = await newUser([[gz, 'case_worker']]);
      expect((await exchange(u, { email_verified: false })).status).toBe(403);
      expect((await exchange(u, { email_verified: undefined })).status).toBe(403);
      expect((await exchange(u)).status).toBe(201);
      const [row] = await admin<{ cognito_sub: string }>(`select cognito_sub from users where email = $1`, [u.email]);
      expect(row!.cognito_sub).toBe(u.sub);
      // another identity claiming the same email after binding is refused
      expect((await exchange({ email: u.email, sub: 'someone-else' })).status).toBe(403);
      // the bound sub keeps working even if the token's email differs
      expect((await exchange({ email: 'renamed@example.org', sub: u.sub })).status).toBe(201);
    });

    it('invite email match is case-insensitive', async () => {
      const u = await newUser([[gz, 'case_worker']]);
      expect((await exchange({ email: u.email.toUpperCase(), sub: u.sub })).status).toBe(201);
    });

    it('deactivated user -> 403', async () => {
      const u = await newUser([[gz, 'case_worker']], { withSub: true });
      await admin(`update users set deactivated_at = now() where email = $1`, [u.email]);
      expect((await exchange(u)).status).toBe(403);
    });

    it('user whose every country is locked -> 403, system admin exempt', async () => {
      const u = await newUser([[wb, 'case_worker']], { withSub: true });
      const a = await newUser([[wb, 'system_admin']], { withSub: true });
      await admin(`update countries set locked_at = now() where id = $1`, [wb]);
      try {
        expect((await exchange(u)).status).toBe(403);
        expect((await exchange(a)).status).toBe(201);
      } finally {
        await admin(`update countries set locked_at = null where id = $1`, [wb]);
      }
    });

    it('cookie flags: HttpOnly, Secure, SameSite=Lax, Path=/ on session; csrf readable by JS', async () => {
      const u = await newUser([[gz, 'case_worker']]);
      const { raw, session, csrf } = cookies(await exchange(u));
      const s = raw.find((c) => c.startsWith('bms_session='))!;
      const f = raw.find((c) => c.startsWith('bms_csrf='))!;
      for (const flag of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/']) expect(s).toContain(flag);
      for (const flag of ['Secure', 'SameSite=Lax', 'Path=/']) expect(f).toContain(flag);
      expect(f).not.toContain('HttpOnly');
      expect(session.length).toBeGreaterThanOrEqual(40);
      expect(csrf.length).toBeGreaterThan(20);
    });

    it('stores only a hash of the session token', async () => {
      const u = await newUser([[gz, 'case_worker']]);
      const { session } = await login(u);
      const rows = await admin<{ token_hash: string }>(`select token_hash from sessions where user_id = (select id from users where email = $1)`, [u.email]);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.token_hash).not.toBe(session);
      expect(rows[0]!.token_hash).toMatch(/^[0-9a-f]{64}$/);
    });
  });

  describe('session guard', () => {
    it('no cookie -> 401; garbage cookie -> 401; guard order: no origin secret -> 403 first', async () => {
      await withOrigin(http().get('/x/whoami')).expect(401);
      await get('/x/whoami', { session: 'nope' }).expect(401);
      await http().get('/x/whoami').expect(403);
      await withOrigin(http().get('/health')).expect(200); // @Public skips auth
    });

    it('sets req.ctx from the verified session row', async () => {
      const u = await newUser([[gz, 'case_worker'], [eg, 'case_worker']]);
      const c = await login(u);
      const res = await get('/x/whoami', c).expect(200);
      expect(res.body.userId).toBe(u.id);
      expect([...res.body.countryIds].sort()).toEqual([gz, eg].sort());
      expect(res.body.requestId).toBeTruthy();
    });

    it('idle 31 min -> 401; sliding window keeps an active session alive', async () => {
      const idle = await login(await newUser([[gz, 'case_worker']]));
      const active = await login(await newUser([[gz, 'case_worker']]));
      await get('/x/whoami', idle).expect(200);
      nowMs += 20 * MIN;
      await get('/x/whoami', active).expect(200);
      nowMs += 11 * MIN; // idle: 31 min since last seen; active: 11 min
      await get('/x/whoami', idle).expect(401);
      await get('/x/whoami', active).expect(200);
      await get('/x/whoami', idle).expect(401); // stays ended
    });

    it('absolute lifetime: an always-active session still ends 12 h after creation', async () => {
      const c = await login(await newUser([[gz, 'case_worker']]));
      for (let i = 0; i < 24; i++) { // 24 x 29 min = 11 h 36 min, never idle
        nowMs += 29 * MIN;
        await get('/x/whoami', c).expect(200);
      }
      nowMs += 29 * MIN; // 12 h 5 min since creation, last seen only 29 min ago
      await get('/x/whoami', c).expect(401);
      await get('/x/whoami', c).expect(401); // stays ended
    });

    it('deactivated user session ends within 60 s', async () => {
      const u = await newUser([[gz, 'case_worker']]);
      const c = await login(u);
      await get('/x/whoami', c).expect(200);
      await admin(`update users set deactivated_at = now() where id = $1`, [u.id]);
      nowMs += 61_000;
      await get('/x/whoami', c).expect(401);
    });

    it('recheck is throttled: still served inside the 60 s window', async () => {
      const u = await newUser([[gz, 'case_worker']]);
      const c = await login(u);
      await get('/x/whoami', c).expect(200);
      await admin(`update users set deactivated_at = now() where id = $1`, [u.id]);
      nowMs += 30_000;
      await get('/x/whoami', c).expect(200);
      nowMs += 31_000;
      await get('/x/whoami', c).expect(401);
    });

    it('country lockdown: partial lock drops the country; full lock ends the session; admin exempt', async () => {
      const partial = await login(await newUser([[gz, 'case_worker'], [wb, 'case_worker']]));
      const full = await login(await newUser([[wb, 'case_worker']]));
      const adm = await login(await newUser([[wb, 'system_admin']]));
      await admin(`update countries set locked_at = now() where id = $1`, [wb]);
      try {
        nowMs += 61_000;
        const p = await get('/x/whoami', partial).expect(200);
        expect(p.body.countryIds).toEqual([gz]);
        await get('/x/whoami', full).expect(401);
        const a = await get('/x/whoami', adm).expect(200);
        expect([...a.body.countryIds].sort()).toEqual([gz, eg, wb].sort());
      } finally {
        await admin(`update countries set locked_at = null where id = $1`, [wb]);
      }
    });
  });

  describe('csrf guard', () => {
    it('POST without or with a wrong token -> 403; correct token -> 201; GET needs none', async () => {
      const c = await login(await newUser([[gz, 'case_worker']]));
      await post('/x/act', c, null).expect(403);
      await post('/x/act', c, 'wrong').expect(403);
      await post('/x/act', c, c.csrf.slice(0, -1)).expect(403);
      // header matches the cookie but is not the session-bound value
      const forged = withOrigin(http().post('/x/act')).set('Cookie', `bms_session=${c.session}; bms_csrf=forged`).set('x-csrf-token', 'forged');
      await forged.expect(403);
      await post('/x/act', c).expect(201);
      await get('/x/whoami', c).expect(200);
    });
  });

  describe('logout', () => {
    it('requires csrf, ends the session and clears cookies', async () => {
      const c = await login(await newUser([[gz, 'case_worker']]));
      await post('/api/auth/logout', c, null).expect(403);
      const res = await post('/api/auth/logout', c).expect(201);
      expect(cookies(res).raw.join(';')).toContain('Max-Age=0');
      await get('/x/whoami', c).expect(401);
    });
  });

  describe('permission guard', () => {
    it('admin without a role row in a country still passes country scope there', async () => {
      const adm = await login(await newUser([[eg, 'system_admin']]));
      await get(`/x/c/${gz}/dash`, adm).expect(200);
      const res = await get('/x/whoami', adm).expect(200);
      expect(res.body.countryIds).toContain(gz);
    });

    it('global permission held only via a locked country does not pass', async () => {
      const u = await login(await newUser([[wb, 'finance'], [gz, 'case_worker']]));
      await get('/x/rates-only', u).expect(200);
      await admin(`update countries set locked_at = now() where id = $1`, [wb]);
      try {
        nowMs += 61_000;
        await get('/x/rates-only', u).expect(403);
      } finally {
        await admin(`update countries set locked_at = null where id = $1`, [wb]);
      }
    });

    it('global scope needs the permission in at least one country', async () => {
      const cw = await login(await newUser([[gz, 'case_worker']]));
      await get('/x/users-only', cw).expect(403);
      const adm = await login(await newUser([[eg, 'system_admin']]));
      await get('/x/users-only', adm).expect(200);
    });

    it('country scope: :countryId param or x-country-id header, must be a country the user holds', async () => {
      const c = await login(await newUser([[gz, 'case_worker']]));
      await get(`/x/c/${gz}/intake`, c).expect(200);
      await get(`/x/c/${eg}/intake`, c).expect(403); // no role there
      await get('/x/c-header', c).set('x-country-id', gz).expect(200);
      await get('/x/c-header', c).set('x-country-id', eg).expect(403);
      await get('/x/c-header', c).expect(403); // missing country id
      await get('/x/c-header', c).set('x-country-id', 'not-a-uuid').expect(403);
      const iv = await login(await newUser([[gz, 'view_only']]));
      await get(`/x/c/${gz}/intake`, iv).expect(403); // role lacks the permission
    });
  });

  it('every route declares @Permission, @Public or @Authenticated', () => {
    expect(findUnguardedRoutes(listRoutes(app))).toEqual([]);
  });
});
