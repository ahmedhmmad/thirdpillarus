import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { EmailTemplate, EmailTexts, EmailTextVersion } from '@bms/shared/src/messaging/family-email-texts';
import { startHarness, type Session } from '../../../test/harness';
import { withTx } from '../../platform/tx';
import { ConsentService } from './consent.service';

type H = Awaited<ReturnType<typeof startHarness>>;
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const texts = (mark: string): EmailTexts => ({ en: { subject: `Subject ${mark}`, heading: 'Title', body: 'Text[, call {phone}]' }, ar: { subject: `الموضوع ${mark}`, heading: 'عنوان', body: 'نص' } });

describe('emails a System Admin makes and staff send by hand', () => {
  let h: H;
  let gz: string;
  let admin: Session;
  let worker: Session;
  let viewer: Session;
  let staffId: string;
  let n = 0;
  const consent = new ConsentService();
  const list = async (s: Session) => (await h.get('/api/messaging/email-templates', s).expect(200)).body as EmailTemplate[];
  const create = async (name: string) => (await h.post('/api/messaging/email-templates', admin, { name }).expect(201)).body as EmailTemplate;
  const save = (id: string, t: object) => h.put(`/api/messaging/email-texts/${id}/draft`, admin, t);
  const use = (id: string, editedAt: string) => h.post(`/api/messaging/email-texts/${id}/approve`, admin, { editedAt });
  const ready = async (name: string) => {
    const t = await create(name);
    await use(t.id, ((await save(t.id, texts(name)).expect(200)).body as EmailTextVersion).editedAt).expect(201);
    return t.id;
  };
  const send = (s: Session, householdId: string, body: object, key = randomUUID()) => h.post(`/api/households/${householdId}/emails`, s, body).set('x-country-id', gz).set('Idempotency-Key', key);
  const settings = (s: object) => h.admin(`update countries set settings = settings || $2::jsonb where id = $1`, [gz, JSON.stringify(s)]);
  const rows = (householdId: string) => h.admin<Row>(`select * from outbox_messages where household_id = $1`, [householdId]);

  async function family(purposes: string[] = ['assistance_notifications']) {
    const [x] = await h.admin<{ id: string }>(`insert into households (country_id, status, family_type, intake_source, preferred_language) values ($1,'active','two_parents','staff','ar') returning id`, [gz]);
    const [p] = await h.admin<{ id: string }>(`insert into persons (country_id, household_id, role_in_household, name_en, dob, gender) values ($1,$2,'head',$3,'1980-01-01','male') returning id`, [gz, x!.id, `Head ${++n}`]);
    const email = `family${n}@example.org`;
    await withTx({ userId: staffId, countryIds: [gz], requestId: 'r' }, (tx) => consent.record(tx, { personId: p!.id, contact: { email }, status: 'granted', purposes: purposes as never, channels: ['email'], source: 'staff_recorded', recordedBy: staffId }));
    return { householdId: x!.id, personId: p!.id, email };
  }

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    staffId = (await h.newUser([[gz, 'case_worker']])).id;
    admin = await h.login(await h.newUser([[gz, 'system_admin']]));
    worker = await h.login(await h.newUser([[gz, 'case_worker']]));
    viewer = await h.login(await h.newUser([[gz, 'view_only']]));
    await h.admin(`update messaging_config set global_paused = false where id = 1`);
  });
  afterAll(() => h?.stop());
  beforeEach(() => settings({ familyEmailAllowed: true, familyEmailWordingApproved: true, messagingPaused: false, quietStart: '00:00', quietEnd: '00:00' }));

  it('only a System Admin makes, renames or hides one; staff who may send read them, View Only does not', async () => {
    await h.post('/api/messaging/email-templates', worker, { name: 'Visit' }).expect(403);
    const t = await create(' Office hours ');
    expect(t).toMatchObject({ name: 'Office hours', hidden: false, texts: null });
    await h.patch(`/api/messaging/email-templates/${t.id}`, worker, { name: 'x', hidden: true }).expect(403);
    await h.get('/api/messaging/email-templates', viewer).expect(403);
    await h.patch(`/api/messaging/email-templates/${t.id}`, admin, { name: 'Hours', hidden: true }).expect(204);
    expect((await list(worker)).find((x) => x.id === t.id)).toMatchObject({ name: 'Hours', hidden: true });
    expect((await h.patch(`/api/messaging/email-templates/${randomUUID()}`, admin, { name: 'z', hidden: true }).expect(404)).body.error).toBe('email_template_not_found');
  });

  it('refuses an empty name, and one that another email has whatever its capitals', async () => {
    await h.post('/api/messaging/email-templates', admin, { name: '  ' }).expect(422);
    await create('Winter');
    expect((await h.post('/api/messaging/email-templates', admin, { name: 'WINTER' }).expect(409)).body).toMatchObject({ error: 'email_template_name_taken', params: { name: 'WINTER' } });
  });

  it('each has its own draft and versions; a draft is not offered to staff as its text', async () => {
    const [a, b] = [await create('A'), await create('B')];
    await save(randomUUID(), texts('x')).expect(404);
    await save(a.id, { ...texts('x'), en: { subject: 'x' } }).expect(422);
    await save(a.id, { ...texts('x'), en: { ...texts('x').en, body: 'Dear {name}' } }).expect(422);
    const draft = (await save(a.id, texts('a')).expect(200)).body as EmailTextVersion;
    expect((await save(b.id, texts('b')).expect(200)).body).toMatchObject({ purpose: 'custom', templateId: b.id, version: null });
    expect((await list(worker)).find((x) => x.id === a.id)!.texts).toBeNull();
    expect((await use(a.id, draft.editedAt).expect(201)).body).toMatchObject({ templateId: a.id, version: 2 });
    expect((await list(worker)).find((x) => x.id === a.id)!.texts).toEqual(texts('a'));
    expect((await list(worker)).find((x) => x.id === b.id)!.texts).toBeNull();
    await expect(h.admin(`update email_wordings set template_id = $1 where template_id = $2`, [a.id, b.id])).rejects.toThrow(/stays with its email/);
  });

  it('staff send one to a person who agreed: one row to that address in the language of the family, and its name on the family\'s page', async () => {
    const templateId = await ready('News');
    const f = await family();
    const key = randomUUID();
    const body = { templateId, personId: f.personId };
    expect((await send(worker, f.householdId, body, key).expect(201)).body).toMatchObject({ waits: null });
    await send(worker, f.householdId, body, key).expect(201); // the same click
    const all = await rows(f.householdId);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ channel: 'email', email: f.email, template: 'custom_email', purpose: null, email_template_id: templateId, language: 'ar', status: 'queued' });
    const thread = (await h.get(`/api/households/${f.householdId}/thread`, worker).set('x-country-id', gz).expect(200)).body;
    expect(thread.items).toMatchObject([{ emailTemplate: 'News', purpose: null, freeText: false }]);
    const log = (await h.get('/api/messages?tab=queued', admin).set('x-country-id', gz).expect(200)).body;
    expect(log.items[0]).toMatchObject({ emailTemplate: 'News', canResend: false });
    const [audit] = await h.admin<{ context: object }>(`select context from audit_log where action = 'family_email_sent'`);
    expect(audit!.context).toMatchObject({ householdId: f.householdId, templateId });
    expect(JSON.stringify(audit)).not.toContain(f.email);
  });

  it('a pause holds it, and the answer says so', async () => {
    const templateId = await ready('Paused');
    const f = await family();
    await settings({ messagingPaused: true });
    expect((await send(worker, f.householdId, { templateId, personId: f.personId }).expect(201)).body.waits).toBe('paused');
    expect(await rows(f.householdId)).toMatchObject([{ status: 'queued', hold_reason: 'paused' }]);
  });

  it('refuses, and says why: no consent to these emails, another family\'s person, no text in use, hidden, email off, View Only', async () => {
    const templateId = await ready('Refusals');
    const empty = await create('No text yet');
    const f = await family();
    const updatesOnly = await family(['application_updates']);
    const error = async (householdId: string, body: object, status: number) => (await send(worker, householdId, body).expect(status)).body.error;
    expect(await error(updatesOnly.householdId, { templateId, personId: updatesOnly.personId }, 422)).toBe('family_email_no_consent');
    expect(await error(f.householdId, { templateId, personId: updatesOnly.personId }, 422)).toBe('person_not_in_household');
    expect(await error(f.householdId, { templateId: empty.id, personId: f.personId }, 409)).toBe('email_template_not_ready');
    await send(viewer, f.householdId, { templateId, personId: f.personId }).expect(403);
    await h.admin(`update persons set deceased = true where id = $1`, [f.personId]);
    expect(await error(f.householdId, { templateId, personId: f.personId }, 422)).toBe('family_email_no_consent');
    await h.admin(`update persons set deceased = false where id = $1`, [f.personId]);
    await settings({ familyEmailWordingApproved: false });
    expect(await error(f.householdId, { templateId, personId: f.personId }, 409)).toBe('family_email_off');
    await settings({ familyEmailWordingApproved: true });
    await h.patch(`/api/messaging/email-templates/${templateId}`, admin, { name: 'Refusals', hidden: true }).expect(204);
    expect(await error(f.householdId, { templateId, personId: f.personId }, 409)).toBe('email_template_not_ready');
    expect(await rows(f.householdId)).toHaveLength(0);
  });
});
