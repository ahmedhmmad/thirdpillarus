import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { INBOUND_MEDIA_QUEUE } from '@bms/shared';
import { startHarness, type Session } from '../../../test/harness';
import { findUnguardedRoutes, listRoutes } from '../../platform/routes';
import { FILE_STORE, type MemoryFileStore } from '../families/file-store';
import { HooksService } from './hooks.service';

type H = Awaited<ReturnType<typeof startHarness>>;

/** Reply attachments (Phase 4c, Task 8): the webhook queues the copy job, the thread lists them, staff open one through a presigned URL. */
describe('reply media', () => {
  let h: H;
  let gz: string;
  let eg: string;
  let hooks: HooksService;
  let worker: Session;
  let egWorker: Session;
  let n = 0;
  const media = (i: number) => `https://api.twilio.com/2010-04-01/Accounts/AC1/Messages/MM1/Media/ME${i}`;

  const family = async () => {
    const hh = (await h.admin<{ id: string }>(`insert into households (country_id, status, intake_source, preferred_language) values ($1,'active','staff','ar') returning id`, [gz]))[0]!.id;
    const head = (await h.admin<{ id: string }>(`insert into persons (country_id, household_id, role_in_household, name_en, dob, gender) values ($1,$2,'head','Head','1985-01-01','female') returning id`, [gz, hh]))[0]!.id;
    const e164 = `+97056${String(++n).padStart(7, '0')}`;
    const ph = (await h.admin<{ id: string }>(`insert into phone_numbers (e164) values ($1) returning id`, [e164]))[0]!.id;
    await h.admin(`insert into person_contacts (country_id, person_id, phone_number_id, contact_role) values ($1,$2,$3,'own')`, [gz, head, ph]);
    return { hh, e164 };
  };
  const jobs = (sid: string) => h.admin<{ data: { sid: string; media: unknown[] } }>(`select data from pgboss.job where name = $1 and data->>'sid' = $2`, [INBOUND_MEDIA_QUEUE, sid]);
  /** What the worker records after its S3 write (or refusal). */
  const record = (sid: string, nth: number, type: string, refused: string | null) => h.admin(
    `select app.record_inbound_media(m.id, $2::int, case when $4::text is null then 'inbound/' || m.id || '/' || $2::int end, $3::text, 10, $4::text) from inbound_messages m where m.sid = $1`, [sid, nth, type, refused]);

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    eg = h.country('EG');
    hooks = h.app.get(HooksService);
    worker = await h.login(await h.newUser([[gz, 'case_worker']]));
    egWorker = await h.login(await h.newUser([[eg, 'case_worker']]));
  });
  afterAll(() => h?.stop());

  it('the media route is guarded', () => {
    const routes = listRoutes(h.app);
    expect(findUnguardedRoutes(routes)).toEqual([]);
    expect(routes.find((r) => r.path.endsWith('api/inbound-media/:id/url'))).toMatchObject({ hasPermission: true });
  });

  it('a reply with media queues one copy job with its URLs and types, with the inbound row; no media queues nothing', async () => {
    const f = await family();
    await hooks.applyInbound({
      From: `whatsapp:${f.e164}`, Body: '', MessageSid: 'SMmedia1', NumMedia: '2',
      MediaUrl0: media(0), MediaContentType0: 'image/jpeg', MediaUrl1: media(1), MediaContentType1: 'video/mp4',
    });
    expect((await jobs('SMmedia1')).map((j) => j.data)).toEqual([{ sid: 'SMmedia1', media: [{ url: media(0), contentType: 'image/jpeg' }, { url: media(1), contentType: 'video/mp4' }] }]);
    await hooks.applyInbound({ From: `whatsapp:${f.e164}`, Body: 'hi', MessageSid: 'SMmedia2', NumMedia: '0' });
    expect(await jobs('SMmedia2')).toEqual([]);
    // a repeated webhook (Twilio retries) stores nothing new and queues nothing new
    await hooks.applyInbound({ From: `whatsapp:${f.e164}`, Body: '', MessageSid: 'SMmedia1', NumMedia: '1', MediaUrl0: media(0), MediaContentType0: 'image/jpeg' });
    expect(await jobs('SMmedia1')).toHaveLength(1);
  });

  it('the thread lists kept and refused attachments; a kept one opens through a presigned URL, a refused one or another country\'s does not', async () => {
    const f = await family();
    await hooks.applyInbound({ From: `whatsapp:${f.e164}`, Body: 'see', MessageSid: 'SMmedia3', NumMedia: '2', MediaUrl0: media(3), MediaContentType0: 'image/png', MediaUrl1: media(4), MediaContentType1: 'video/mp4' });
    await record('SMmedia3', 0, 'image/png', null);
    await record('SMmedia3', 1, 'video/mp4', 'type');
    await record('SMmedia3', 2, 'video/mp4', 'size');
    const thread = await h.get(`/api/households/${f.hh}/thread`, worker).set('x-country-id', gz).expect(200);
    const item = thread.body.items.find((i: { direction: string }) => i.direction === 'in');
    expect(item.media).toEqual([{ id: expect.any(String), contentType: 'image/png' }, { refused: 'type', contentType: 'video/mp4' }, { refused: 'size', contentType: 'video/mp4' }]);
    const reach = await h.get(`/api/households/${f.hh}/reach`, worker).set('x-country-id', gz).expect(200);
    expect(reach.body.thread.items.find((i: { id: string }) => i.id === item.id).media).toEqual(item.media);

    const id = item.media[0].id as string;
    const r = await h.get(`/api/inbound-media/${id}/url`, worker).set('x-country-id', gz).expect(200);
    const inboundId = (await h.admin<{ id: string }>(`select id::text from inbound_messages where sid = 'SMmedia3'`))[0]!.id;
    expect(r.body).toEqual({ url: expect.stringContaining(encodeURIComponent(`inbound/${inboundId}/0`)), expiresInSeconds: 300 });
    expect((h.app.get(FILE_STORE) as MemoryFileStore).gets.at(-1)).toEqual({ key: `inbound/${inboundId}/0`, filename: `${id}.png` });

    const refusedId = (await h.admin<{ id: string }>(`select id::text from inbound_media where refused is not null and inbound_id = $1`, [inboundId]))[0]!.id;
    expect((await h.get(`/api/inbound-media/${refusedId}/url`, worker).set('x-country-id', gz).expect(404)).body.error).toBe('inbound_media_not_found');
    await h.get(`/api/inbound-media/${id}/url`, egWorker).set('x-country-id', eg).expect(404);
    await h.get(`/api/inbound-media/x/url`, worker).set('x-country-id', gz).expect(422);
  });

  it('an attachment from a number nobody knows opens for a System Admin only', async () => {
    await hooks.applyInbound({ From: 'whatsapp:+970569999999', Body: '', MessageSid: 'SMmedia4', NumMedia: '1', MediaUrl0: media(5), MediaContentType0: 'application/pdf' });
    await record('SMmedia4', 0, 'application/pdf', null);
    const id = (await h.admin<{ id: string }>(`select x.id::text from inbound_media x join inbound_messages m on m.id = x.inbound_id where m.sid = 'SMmedia4'`))[0]!.id;
    await h.get(`/api/inbound-media/${id}/url`, worker).set('x-country-id', gz).expect(404);
    const admin = await h.login(await h.newUser([[gz, 'system_admin']]));
    expect((await h.get(`/api/inbound-media/${id}/url`, admin).set('x-country-id', gz).expect(200)).body.url).toContain('inbound');
  });
});
