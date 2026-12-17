import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { startTestDb, type TestDb } from '@bms/test-db';
import { FakeTwilio, type ActiveConfig } from '@bms/messaging';
import { runMessagingSync } from './messaging-sync';

const cfg = (over: Partial<ActiveConfig> = {}): ActiveConfig => ({
  configVersion: 1, accountSid: 'AC' + 'a'.repeat(32), apiKeySid: 'SK' + 'b'.repeat(32), apiKeySecret: 'secret', authToken: 'token',
  turnstileSiteKey: null, turnstileSecret: null, globalPaused: true, ...over,
});

describe('messaging sync job', () => {
  let tdb: TestDb;
  let db: ReturnType<TestDb['asRole']>;
  const admin = async <T extends pg.QueryResultRow>(text: string, params: unknown[] = []) => {
    const c = new pg.Client({ connectionString: tdb.url });
    await c.connect();
    try {
      return (await c.query<T>(text, params)).rows;
    } finally {
      await c.end();
    }
  };
  const logs: Array<Record<string, unknown>> = [];
  const log = (l: Record<string, unknown>): void => void logs.push(l);
  beforeAll(async () => {
    tdb = await startTestDb();
    await tdb.migrate();
    db = tdb.asRole('app_worker');
  });
  afterAll(async () => {
    await db?.destroy();
    await tdb?.stop();
  });

  it('does nothing before credentials are saved', async () => {
    const tw = new FakeTwilio();
    tw.senders = [{ sid: 'XE1', kind: 'whatsapp', address: '+1' }];
    expect(await runMessagingSync({ db, config: { current: async () => cfg({ apiKeySecret: null }) }, twilio: tw, log })).toBeNull();
    expect(await admin(`select 1 from twilio_senders`)).toHaveLength(0);
    expect(logs.at(-1)).toEqual({ event: 'messaging.sync_skipped', reason: 'no_credentials' });
  });

  it('as the worker role: writes senders and templates, marks vanished ones missing, never touches the mappings, stamps last_synced_at', async () => {
    const gz = (await admin<{ id: string }>(`select id from countries where code = 'GZ'`))[0]!.id;
    const tw = new FakeTwilio();
    tw.senders = [{ sid: 'XE1', kind: 'whatsapp', address: '+1' }, { sid: 'PN1', kind: 'sms_number', address: '+2' }];
    tw.templates = [{ contentSid: 'HX1', name: 'invite', language: 'ar', variables: ['1'], body: 'hi', whatsappState: 'approved' }];
    const run = () => runMessagingSync({ db, config: { current: async () => cfg() }, twilio: tw, log });
    expect(await run()).toMatchObject({ ok: true, senders: 2, templates: 1 });
    await admin(`insert into messaging_country_senders (country_id, whatsapp_sender_sid) values ($1, 'XE1')`, [gz]);
    await admin(`insert into messaging_mappings (country_id, purpose, language, content_sid) values ($1, 'invitation', 'ar', 'HX1')`, [gz]);
    const mappings = async () => JSON.stringify([await admin(`select * from messaging_mappings`), await admin(`select * from messaging_country_senders`)]);
    const before = await mappings();

    tw.senders = [{ sid: 'PN1', kind: 'sms_number', address: '+2' }];
    tw.templates = [{ contentSid: 'HX1', name: 'invite', language: 'ar', variables: ['1'], body: 'hi', whatsappState: 'rejected' }];
    expect(await run()).toMatchObject({ ok: true, sendersMissing: 1, templatesMissing: 0 });
    expect(await admin(`select sid, state from twilio_senders order by sid`)).toEqual([{ sid: 'PN1', state: 'available' }, { sid: 'XE1', state: 'missing' }]);
    expect(await admin(`select whatsapp_state from twilio_templates`)).toEqual([{ whatsapp_state: 'rejected' }]);
    expect(await mappings()).toBe(before);
    expect((await admin<{ t: Date | null }>(`select last_synced_at as t from messaging_config`))[0]!.t).not.toBeNull();
  });

  it('a Twilio failure is recorded in last_error, changes nothing else, and is thrown so pg-boss retries', async () => {
    const tw = new FakeTwilio();
    tw.listError = new Error('Twilio answered 503 for https://api.twilio.com/x');
    await expect(runMessagingSync({ db, config: { current: async () => cfg() }, twilio: tw, log })).rejects.toThrow(/503/);
    expect((await admin<{ e: string }>(`select last_error as e from messaging_config`))[0]!.e).toContain('503');
    expect(await admin(`select state from twilio_senders where sid = 'XE1'`)).toEqual([{ state: 'missing' }]);
  });
});
