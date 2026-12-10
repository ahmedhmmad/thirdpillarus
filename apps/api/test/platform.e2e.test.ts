import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Body, Controller, Get, Injectable, MiddlewareConsumer, Module, NestMiddleware, Post, Req } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import pg from 'pg';
import { sql } from 'kysely';
import { z } from 'zod';
import { Money } from '@bms/shared';
import { startTestDb, type TestDb } from '@bms/test-db';
import { PlatformModule } from '../src/platform/platform.module';
import { Idempotent, Permission } from '../src/platform/permission';
import { withTx, type RequestCtx } from '../src/platform/tx';
import { ZodPipe } from '../src/platform/zod.pipe';
import { DiscoveryModule } from '@nestjs/core';
import { findUnguardedRoutes, listRoutes } from '../src/platform/routes';
import { buildOpenApi } from '../src/platform/openapi';
import { OriginGuard, type SecretSource } from '../src/platform/origin.guard';

const U = 'bbbbbbbb-0000-0000-0000-000000000001';
const SECRET = 'current-secret';
const PREV = 'previous-secret';

class FakeSecrets implements SecretSource {
  calls = 0;
  get(): Promise<string[]> {
    this.calls++;
    return Promise.resolve([SECRET, PREV]);
  }
}

// Stand-in for the auth task: builds req.ctx from test headers.
@Injectable()
class TestCtxMiddleware implements NestMiddleware {
  use(req: { headers: Record<string, string>; ctx?: RequestCtx }, _res: unknown, next: () => void): void {
    req.ctx = {
      userId: req.headers['x-test-user'] ?? U,
      countryIds: (req.headers['x-test-countries'] ?? '').split(',').filter(Boolean),
      requestId: 'req-1',
    };
    next();
  }
}

let handlerRuns = 0;
@Controller('t')
class TestController {
  @Post('echo')
  @Idempotent()
  @Permission('dashboard', 'global')
  echo(@Body() body: unknown): { n: number; body: unknown } {
    handlerRuns++;
    return { n: handlerRuns, body };
  }

  @Get('scope')
  @Permission('dashboard', 'country')
  async scope(@Req() req: { ctx: RequestCtx }): Promise<{ n: number; ctx: string }> {
    return withTx(req.ctx, async (tx) => {
      const n = await sql<{ n: number }>`select count(*)::int as n from user_country_roles`.execute(tx);
      const c = await sql<{ c: string }>`select current_setting('app.country_ids') as c`.execute(tx);
      return { n: n.rows[0]!.n, ctx: c.rows[0]!.c };
    });
  }


  @Post('effect')
  @Idempotent()
  @Permission('dashboard', 'global')
  async effect(@Body() body: { fail?: boolean }, @Req() req: { ctx: RequestCtx }): Promise<{ id: string }> {
    return withTx(req.ctx, async (tx) => {
      const r = await sql<{ id: string }>`insert into fx_effects default values returning id`.execute(tx);
      await new Promise((res) => setTimeout(res, 300));
      if (body.fail) throw new Error('boom');
      return { id: r.rows[0]!.id };
    });
  }

  @Post('money')
  @Permission('dashboard', 'global')
  money(@Body(new ZodPipe(z.object({ amount: z.string() }))) b: { amount: string }): { minor: string } {
    return { minor: Money.parse(b.amount, 'USD').minor.toString() };
  }
}


@Module({ controllers: [TestController] })
class TestModule {
  configure(c: MiddlewareConsumer): void {
    c.apply(TestCtxMiddleware).forRoutes('*');
  }
}

describe('API platform', () => {
  let db: TestDb;
  let app: INestApplication;
  let secrets: FakeSecrets;
  let gz: string, eg: string;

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
  const authed = (r: request.Test) => r.set('x-origin-secret', SECRET);

  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
    const c = await admin<{ id: string; code: string }>(`select id, code from countries where code in ('GZ','EG')`);
    gz = c.find((r) => r.code === 'GZ')!.id;
    eg = c.find((r) => r.code === 'EG')!.id;
    await admin(`create table fx_effects (id uuid primary key default gen_random_uuid())`);
    await admin(`grant select, insert on fx_effects to app_api`);
    await admin(`insert into users (id, email, name_en) values ($1,'a@x.org','A')`, [U]);
    await admin(`insert into user_country_roles (user_id, country_id, role) values ($1,$2,'case_worker'), ($1,$3,'case_worker')`, [U, gz, eg]);

    secrets = new FakeSecrets();
    const mod = await Test.createTestingModule({
      imports: [PlatformModule.register({ db: { url: db.url, role: 'app_api', max: 8 }, secrets }), TestModule],
    }).compile();
    app = mod.createNestApplication();
    await app.init();
  });
  afterAll(async () => {
    await app?.close();
    await db?.stop();
  });

  describe('origin guard', () => {
    it('request without origin header -> 403', async () => {
      await http().get('/t/scope').expect(403);
    });

    it('wrong secret -> 403; current and previous secrets accepted; cached', async () => {
      await http().get('/t/scope').set('x-origin-secret', 'nope').expect(403);
      await http().get('/t/scope').set('x-origin-secret', PREV).expect(200);
      const before = secrets.calls;
      await authed(http().get('/t/scope')).expect(200);
      expect(secrets.calls).toBe(before);
    });

    it('/health is exempt only for the socket peer, never X-Forwarded-For', async () => {
      const guard = new OriginGuard(secrets);
      const ctx = (remote: string, path: string, headers: Record<string, string> = {}) =>
        ({ switchToHttp: () => ({ getRequest: () => ({ path, url: path, headers, socket: { remoteAddress: remote } }) }) }) as never;
      await expect(guard.canActivate(ctx('127.0.0.1', '/health'))).resolves.toBe(true);
      await expect(guard.canActivate(ctx('::ffff:127.0.0.1', '/health'))).resolves.toBe(true);
      await expect(guard.canActivate(ctx('::1', '/health'))).resolves.toBe(true);
      await expect(guard.canActivate(ctx('10.0.0.5', '/health', { 'x-forwarded-for': '127.0.0.1' }))).rejects.toThrow();
      await expect(guard.canActivate(ctx('127.0.0.1', '/t/scope'))).rejects.toThrow(); // exemption is /health only
      const viaSecret = await authed(http().get('/health')).expect(200);
      expect(viaSecret.body).toEqual({ status: 'ok' });
    });
  });

  it('every route declares @Permission or @Public', () => {
    const routes = listRoutes(app);
    expect(routes.length).toBeGreaterThan(3);
    expect(findUnguardedRoutes(routes)).toEqual([]);
  });

  it('route checker fails on a route lacking @Permission/@Public', async () => {
    @Controller('bad')
    class BadController {
      @Get()
      nope(): string {
        return 'x';
      }
    }
    const m = await Test.createTestingModule({ imports: [DiscoveryModule], controllers: [BadController] }).compile();
    const bad = m.createNestApplication();
    await bad.init();
    expect(findUnguardedRoutes(listRoutes(bad))).toEqual(['BadController.nope']);
    await bad.close();
  });

  describe('idempotency', () => {
    it('replay returns the same body without re-running; same key different body -> 422', async () => {
      const key = 'k-1';
      const a = await authed(http().post('/t/echo')).set('idempotency-key', key).send({ x: 1, y: 2 }).expect(201);
      const b = await authed(http().post('/t/echo')).set('idempotency-key', key).send({ y: 2, x: 1 }).expect(201);
      expect(b.body).toEqual(a.body);
      const c = await authed(http().post('/t/echo')).set('idempotency-key', key).send({ x: 9 });
      expect(c.status).toBe(422);
      const fresh = await authed(http().post('/t/echo')).set('idempotency-key', 'k-2').send({ x: 1 }).expect(201);
      expect(fresh.body.n).toBe(a.body.n + 1);
    });

    it('requires the header; keys are per-user', async () => {
      await authed(http().post('/t/echo')).send({}).expect(400);
      const other = '33333333-0000-0000-0000-000000000003';
      await authed(http().post('/t/echo')).set('idempotency-key', 'shared').send({ a: 1 }).expect(201);
      const r = await authed(http().post('/t/echo')).set('x-test-user', other).set('idempotency-key', 'shared').send({ a: 2 });
      expect(r.status).toBe(201); // different user: not a conflict
    });

    it('concurrent identical requests run the handler once and share the body', async () => {
      const send = () => authed(http().post('/t/effect')).set('idempotency-key', 'conc').send({});
      const [a, b] = await Promise.all([send(), send()]);
      expect(a.status).toBe(201);
      expect(b.status).toBe(201);
      expect(b.body).toEqual(a.body);
      expect(await admin('select 1 from fx_effects')).toHaveLength(1);
    });

    it('handler failure keeps no key row and no effect; retry runs again', async () => {
      const send = (fail: boolean) => authed(http().post('/t/effect')).set('idempotency-key', 'fails').send({ fail });
      expect((await send(true)).status).toBe(500);
      expect(await admin("select 1 from idempotency_keys where key = 'fails'")).toHaveLength(0);
      expect(await admin('select 1 from fx_effects')).toHaveLength(1); // only the earlier success
      // same key, same body would be required for replay; a retry of the failed request runs again
      expect((await send(true)).status).toBe(500);
    });

    it('rows older than 7 days are ignored by the lookup', async () => {
      await authed(http().post('/t/echo')).set('idempotency-key', 'old').send({ a: 1 }).expect(201);
      await admin("update idempotency_keys set created_at = now() - interval '8 days' where key = 'old'");
      const r = await authed(http().post('/t/echo')).set('idempotency-key', 'old').send({ a: 2 });
      expect(r.status).toBe(201);
      expect(r.body.body).toEqual({ a: 2 });
    });

    it('purge function removes rows older than 7 days', async () => {
      await admin(`update idempotency_keys set created_at = now() - interval '8 days' where key = 'k-2'`);
      const c = new pg.Client({ connectionString: db.url });
      await c.connect();
      await c.query('set role app_worker');
      const r = (await c.query<{ n: string }>('select app.purge_idempotency_keys() as n')).rows[0];
      await c.end();
      expect(Number(r!.n)).toBeGreaterThanOrEqual(1);
      expect(await admin(`select 1 from idempotency_keys where key = 'k-2'`)).toHaveLength(0);
    });
  });

  describe('withTx', () => {
    it('sets app.country_ids visible to RLS', async () => {
      const both = await authed(http().get('/t/scope')).set('x-test-countries', `${gz},${eg}`).expect(200);
      expect(both.body).toEqual({ n: 2, ctx: `${gz},${eg}` });
      const one = await authed(http().get('/t/scope')).set('x-test-countries', gz).expect(200);
      expect(one.body.n).toBe(1);
      const none = await authed(http().get('/t/scope')).expect(200);
      expect(none.body.n).toBe(0);
    });

    it('scope is transaction-local (does not leak to the pooled connection)', async () => {
      const ctx = { userId: U, countryIds: [gz], requestId: 'r' };
      await withTx(ctx, async () => undefined);
      const k = db.asRole('app_api');
      try {
        const r = await sql<{ c: string }>`select coalesce(current_setting('app.country_ids', true), '') as c`.execute(k);
        expect(r.rows[0]!.c).toBe('');
      } finally {
        await k.destroy();
      }
    });
  });

  describe('validation', () => {
    it('ZodError and MoneyParseError both map to 422', async () => {
      await authed(http().post('/t/money')).send({ amount: 5 }).expect(422);
      const bad = await authed(http().post('/t/money')).send({ amount: '1.234' });
      expect(bad.status).toBe(422);
      expect(bad.body.error).toBe('validation_failed');
      const ok = await authed(http().post('/t/money')).send({ amount: '1.23' }).expect(201);
      expect(ok.body).toEqual({ minor: '123' });
    });
  });

  it('generates an OpenAPI document', () => {
    const doc = buildOpenApi(app);
    expect(doc.paths['/health']).toBeDefined();
    expect(JSON.stringify(doc.paths['/t/echo'])).toContain('Idempotency-Key');
  });
});
