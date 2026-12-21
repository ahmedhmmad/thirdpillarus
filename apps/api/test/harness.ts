import 'reflect-metadata';
import { expect } from 'vitest';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import pg from 'pg';
import { exportJWK, generateKeyPair, SignJWT, type JWK } from 'jose';
import { startTestDb, type TestDb } from '@bms/test-db';
import { AppModule } from '../src/app.module';
import type { InviteMailer } from '../src/modules/identity/identity.ports';
import { FakeIdentityProvider } from './fake-identity-provider';
import type { SecretSource } from '../src/platform/origin.guard';
import { FakeIdNumbers } from '../src/platform/id-number.fake';
import { MemoryFileStore } from '../src/modules/families/file-store';
import { FakeSecretStore, FakeTwilio } from '@bms/messaging';
import { createBoss, startBoss } from '../../worker/src/boss';
import type { ConsentMigrationEnv } from '../src/modules/messaging/consent-migration.service';

export { FakeIdentityProvider };

const SECRET = 'origin-secret';
const POOL = 'eu-west-1_TESTPOOL1';
const CLIENT = 'test-client-id';
export const FIELD_CLIENT = 'test-field-client-id';
const ISS = `https://cognito-idp.eu-west-1.amazonaws.com/${POOL}`;

export class RecordingMailer implements InviteMailer {
  sent: Array<{ userId: string; email: string; locale: string }> = [];
  sendInvite(_tx: unknown, i: { userId: string; email: string; locale: 'ar' | 'en' }): Promise<void> {
    this.sent.push(i);
    return Promise.resolve();
  }
}

export interface Session { session: string; csrf: string }

/** Boots the real AppModule against a throwaway Postgres with a fake Cognito JWKS. */
export async function startHarness(extra: { consentMigrationEnv?: ConsentMigrationEnv } = {}) {
  const db: TestDb = await startTestDb();
  await db.migrate();
  // The API only enqueues (rate confirmation and settings versions queue a zakat recheck): the queues must exist, as the worker creates them in production.
  const boss = createBoss(db.url);
  await startBoss(boss, db.url);
  const idp = new FakeIdentityProvider();
  const mailer = new RecordingMailer();
  const files = new MemoryFileStore();
  const secretStore = new FakeSecretStore();
  const twilio = new FakeTwilio();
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
  const countries = await admin<{ id: string; code: string }>(`select id, code from countries`);
  const country = (code: string) => countries.find((r) => r.code === code)!.id;

  const { publicKey, privateKey } = await generateKeyPair('RS256', { extractable: true });
  const jwk: JWK = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
  const originSecrets: SecretSource = { get: () => Promise.resolve([SECRET]) };
  const mod = await Test.createTestingModule({
    imports: [
      AppModule.register({
        db: { url: db.url, role: 'app_api', max: 8 },
        secrets: originSecrets,
        messaging: { secretStore, twilio, ...extra },
        idNumbers: new FakeIdNumbers(),
        fileStore: files,
        auth: { userPoolId: POOL, clientId: CLIENT, fieldClientId: FIELD_CLIENT, region: 'eu-west-1', jwks: { keys: [jwk] } as never },
        identityProvider: idp,
        inviteMailer: mailer,
      }),
    ],
  }).compile();
  const app: INestApplication = mod.createNestApplication();
  await app.init();

  const http = () => request(app.getHttpServer());
  const withOrigin = (r: request.Test) => r.set('x-origin-secret', SECRET);
  const sign = (claims: Record<string, unknown>, aud: string = CLIENT) =>
    new SignJWT({ token_use: 'id', ...claims })
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .setIssuer(ISS)
      .setAudience(aud)
      .setIssuedAt()
      .setExpirationTime('1h')
      .sign(privateKey);

  const newUser = async (roles: Array<[string, string]>) => {
    const n = ++seq;
    const email = `h${n}@example.org`;
    const sub = `hsub-${n}`;
    const [row] = await admin<{ id: string }>(
      `insert into users (email, name_en, cognito_sub) values ($1, $2, $3) returning id`, [email, `User ${n}`, sub]);
    for (const [c, role] of roles) {
      await admin(`insert into user_country_roles (user_id, country_id, role) values ($1,$2,$3)`, [row!.id, c, role]);
    }
    return { id: row!.id, email, sub };
  };

  const login = async (u: { email: string; sub: string }): Promise<Session> => {
    const res = await withOrigin(http().post('/api/auth/exchange'))
      .send({ idToken: await sign({ sub: u.sub, email: u.email, email_verified: true }) });
    expect(res.status).toBe(201);
    const raw = ([] as string[]).concat(res.headers['set-cookie'] ?? []);
    const val = (name: string) => raw.find((c) => c.startsWith(`${name}=`))?.split(';')[0]?.split('=')[1] ?? '';
    return { session: val('bms_session'), csrf: val('bms_csrf') };
  };

  /** The field app's sign-in: a bearer token, no cookie. */
  const loginField = async (u: { email: string; sub: string }, deviceId: string): Promise<string> => {
    const res = await withOrigin(http().post('/api/auth/exchange'))
      .send({ idToken: await sign({ sub: u.sub, email: u.email, email_verified: true }, FIELD_CLIENT), client: 'field', deviceId });
    expect(res.status).toBe(201);
    return res.body.token as string;
  };

  const get = (path: string, c: Session) => withOrigin(http().get(path)).set('Cookie', `bms_session=${c.session}`);
  const send = (method: 'post' | 'put' | 'patch' | 'delete', path: string, c: Session, body?: object) =>
    withOrigin(http()[method](path)).set('Cookie', `bms_session=${c.session}; bms_csrf=${c.csrf}`).set('x-csrf-token', c.csrf).send(body);

  return {
    db, app, admin, idp, mailer, files, secretStore, twilio, country, newUser, login, loginField, sign, get, http, withOrigin,
    post: (p: string, c: Session, b?: object) => send('post', p, c, b),
    put: (p: string, c: Session, b?: object) => send('put', p, c, b),
    patch: (p: string, c: Session, b?: object) => send('patch', p, c, b),
    del: (p: string, c: Session, b?: object) => send('delete', p, c, b),
    stop: async () => {
      await app.close();
      await boss.stop({ graceful: false });
      await db.stop();
    },
  };
}
