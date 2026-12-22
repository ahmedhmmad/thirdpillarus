import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import pg from 'pg';
import { startTestDb, type TestDb } from '@bms/test-db';
import { FakeTwilio, type ActiveConfig } from '@bms/messaging';
import { copyInboundMedia, MAX_MEDIA_BYTES, type MediaStore } from './inbound-media';

const cfg: ActiveConfig = {
  configVersion: 1, accountSid: 'AC' + 'a'.repeat(32), apiKeySid: 'SK' + 'b'.repeat(32), apiKeySecret: 'secret', authToken: 'token',
  turnstileSiteKey: null, turnstileSecret: null, globalPaused: false,
};
const url = (n: string) => `https://api.twilio.com/2010-04-01/Accounts/${cfg.accountSid}/Messages/MM1/Media/ME${n}`;

/** An S3 that records puts and can be made to fail. */
class Store implements MediaStore {
  readonly objects = new Map<string, { body: Buffer; contentType: string }>();
  fail = false;
  put(key: string, body: Buffer, contentType: string): Promise<void> {
    if (this.fail) return Promise.reject(new Error('s3 down'));
    this.objects.set(key, { body, contentType });
    return Promise.resolve();
  }
}

describe('inbound-media job', () => {
  let tdb: TestDb;
  let db: ReturnType<TestDb['asRole']>;
  let gz: string;
  let twilio: FakeTwilio;
  let store: Store;
  let order: string[];
  let seq = 0;
  const admin = async <T extends pg.QueryResultRow>(text: string, params: unknown[] = []) => {
    const c = new pg.Client({ connectionString: tdb.url });
    await c.connect();
    try {
      return (await c.query<T>(text, params)).rows;
    } finally {
      await c.end();
    }
  };
  const inbound = async (): Promise<{ sid: string; id: string }> => {
    seq += 1;
    const sid = `SMmedia${seq}`;
    const id = (await admin<{ id: string }>(`insert into inbound_messages (sid, country_id, channel, from_e164, body) values ($1,$2,'whatsapp','+970599000080','') returning id::text`, [sid, gz]))[0]!.id;
    return { sid, id };
  };
  const run = (sid: string, media: Array<{ url: string; contentType: string }>) =>
    copyInboundMedia({ db, config: { current: async () => cfg }, twilio, store, log: () => undefined }, { sid, media });
  const rows = (id: string) => admin(`select n, s3_key, content_type, size_bytes::int as size, refused from inbound_media where inbound_id = $1 order by n`, [id]);

  beforeAll(async () => {
    tdb = await startTestDb();
    await tdb.migrate();
    db = tdb.asRole('app_worker');
    gz = (await admin<{ id: string }>(`select id from countries where code = 'GZ'`))[0]!.id;
  });
  afterAll(async () => {
    await db?.destroy();
    await tdb?.stop();
  });
  beforeEach(() => {
    twilio = new FakeTwilio();
    store = new Store();
    order = [];
    const put = store.put.bind(store);
    store.put = (k, b, t) => put(k, b, t).then(() => void order.push(`put ${k}`));
    const del = twilio.deleteMedia.bind(twilio);
    twilio.deleteMedia = (c, u) => del(c, u).then(() => void order.push(`delete ${u}`));
  });

  it('an image is written to S3 under inbound/<id>/<n>, then deleted from Twilio once', async () => {
    const m = await inbound();
    twilio.media.set(url('1'), { body: Buffer.from('jpeg-bytes'), contentType: 'image/jpeg' });
    await run(m.sid, [{ url: url('1'), contentType: 'image/jpeg' }]);
    expect(store.objects.get(`inbound/${m.id}/0`)).toEqual({ body: Buffer.from('jpeg-bytes'), contentType: 'image/jpeg' });
    expect(order).toEqual([`put inbound/${m.id}/0`, `delete ${url('1')}`]);
    expect(twilio.mediaDeleted).toEqual([url('1')]);
    expect(await rows(m.id)).toEqual([{ n: 0, s3_key: `inbound/${m.id}/0`, content_type: 'image/jpeg', size: 10, refused: null }]);
  });

  it('a failed S3 write deletes nothing and throws, so pg-boss retries', async () => {
    const m = await inbound();
    twilio.media.set(url('2'), { body: Buffer.from('pdf'), contentType: 'application/pdf' });
    store.fail = true;
    await expect(run(m.sid, [{ url: url('2'), contentType: 'application/pdf' }])).rejects.toThrow(/s3 down/);
    expect(twilio.mediaDeleted).toEqual([]);
    expect(await rows(m.id)).toEqual([]);
  });

  it('a retry after the write (the delete failed) adds no second row and does the delete', async () => {
    const m = await inbound();
    twilio.media.set(url('3'), { body: Buffer.from('ogg'), contentType: 'audio/ogg' });
    twilio.mediaDeleteError = new Error('twilio down');
    await expect(run(m.sid, [{ url: url('3'), contentType: 'audio/ogg' }])).rejects.toThrow(/twilio down/);
    expect(store.objects.size).toBe(1);
    twilio.mediaDeleteError = null;
    store.fail = true; // the retry must not write again
    await run(m.sid, [{ url: url('3'), contentType: 'audio/ogg' }]);
    expect(twilio.mediaDeleted).toEqual([url('3')]);
    expect(await rows(m.id)).toHaveLength(1);
  });

  it('a type that is not allowed is not fetched or kept, is recorded as refused and still deleted from Twilio', async () => {
    const m = await inbound();
    twilio.media.set(url('4'), { body: Buffer.from('video'), contentType: 'video/mp4' });
    await run(m.sid, [{ url: url('4'), contentType: 'video/mp4' }]);
    expect(store.objects.size).toBe(0);
    expect(twilio.mediaDeleted).toEqual([url('4')]);
    expect(await rows(m.id)).toEqual([{ n: 0, s3_key: null, content_type: 'video/mp4', size: null, refused: 'type' }]);
  });

  it('a file over 10 MB is refused for its size and deleted; the other attachments of the reply are kept', async () => {
    const m = await inbound();
    twilio.media.set(url('5'), { body: Buffer.alloc(MAX_MEDIA_BYTES + 1), contentType: 'image/png' });
    twilio.media.set(url('6'), { body: Buffer.from('mp3'), contentType: 'audio/mpeg' });
    await run(m.sid, [{ url: url('5'), contentType: 'image/png' }, { url: url('6'), contentType: 'audio/mpeg' }]);
    expect([...store.objects.keys()]).toEqual([`inbound/${m.id}/1`]);
    expect(twilio.mediaDeleted).toEqual([url('5'), url('6')]);
    expect((await rows(m.id)).map((r) => [r.n, r.refused])).toEqual([[0, 'size'], [1, null]]);
  });

  it('the job logs no media URL, kept or refused', async () => {
    const m = await inbound();
    twilio.media.set(url('8'), { body: Buffer.alloc(MAX_MEDIA_BYTES + 1), contentType: 'image/png' });
    twilio.media.set(url('9'), { body: Buffer.from('x'), contentType: 'image/png' });
    const lines: string[] = [];
    await copyInboundMedia({ db, config: { current: async () => cfg }, twilio, store, log: (l) => void lines.push(JSON.stringify(l)) },
      { sid: m.sid, media: [{ url: url('8'), contentType: 'image/png' }, { url: url('9'), contentType: 'image/png' }] });
    expect(lines).toHaveLength(2);
    expect(lines.join(' ')).not.toMatch(/api\.twilio\.com|ME8|ME9/);
    expect(twilio.mediaDeleted).toEqual([url('8'), url('9')]);
  });

  it('a number shared by two countries: each inbound row gets its own copy, and Twilio is asked once', async () => {
    const m = await inbound();
    const jo = (await admin<{ id: string }>(`select id from countries where code <> 'GZ' order by code limit 1`))[0]!.id;
    const other = (await admin<{ id: string }>(`insert into inbound_messages (sid, country_id, channel, from_e164, body) values ($1,$2,'whatsapp','+970599000080','') returning id::text`, [m.sid, jo]))[0]!.id;
    twilio.media.set(url('7'), { body: Buffer.from('png'), contentType: 'image/png' });
    await run(m.sid, [{ url: url('7'), contentType: 'image/png' }]);
    expect([...store.objects.keys()].sort()).toEqual([`inbound/${m.id}/0`, `inbound/${other}/0`].sort());
    expect(twilio.mediaDeleted).toEqual([url('7')]);
  });
});
