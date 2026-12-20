import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startHarness, type Session } from '../../../test/harness';
import { withTx } from '../../platform/tx';
import { ConsentService } from '../messaging/consent.service';

type H = Awaited<ReturnType<typeof startHarness>>;
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

describe('additional document message (4c task 4)', () => {
  let h: H;
  let gz: string;
  let staffId: string;
  let worker: Session;
  let medic: Session;
  let generalType: string;
  let medicalType: string;
  let n = 0;
  const consent = new ConsentService();
  const ctx = () => ({ userId: staffId, countryIds: [gz], requestId: 'r' });
  const inGz = <T extends { set(k: string, v: string): T }>(r: T) => r.set('x-country-id', gz);
  const typeId = async (name: string) => (await h.admin<{ id: string }>(`select id from document_types where name_en = $1`, [name]))[0]!.id;
  const outbox = (householdId: string) => h.admin<Row>(`select * from outbox_messages where household_id = $1 order by created_at, id`, [householdId]);
  const mark = (s: Session, personId: string, documentTypeId: string) => inGz(h.post(`/api/persons/${personId}/documents/missing`, s, { documentTypeId, reason: 'lost' }));

  async function family() {
    const [x] = await h.admin<{ id: string }>(`insert into households (country_id, status, family_type, intake_source, preferred_language) values ($1,'active','two_parents','staff','ar') returning id`, [gz]);
    const [p] = await h.admin<{ id: string }>(`insert into persons (country_id, household_id, role_in_household, name_en, dob, gender) values ($1,$2,'head',$3,'1980-01-01','male') returning id`, [gz, x!.id, `Doc ${++n}`]);
    const [ph] = await h.admin<{ id: string }>(`insert into phone_numbers (e164) values ($1) returning id`, [`+97057${String(n).padStart(7, '0')}`]);
    await h.admin(`insert into person_contacts (country_id, person_id, phone_number_id, contact_role) values ($1,$2,$3,'own')`, [gz, p!.id, ph!.id]);
    await withTx(ctx(), (tx) => consent.record(tx, { personId: p!.id, contact: { phoneNumberId: ph!.id }, status: 'granted', purposes: ['application_updates'], channels: ['whatsapp'], source: 'staff_recorded', recordedBy: staffId }));
    return { householdId: x!.id, personId: p!.id };
  }
  /** The person uploads the file for their missing slot. */
  async function provide(personId: string, documentTypeId: string) {
    const body = Buffer.from(`file ${randomUUID()}`);
    const up = (await inGz(h.post(`/api/persons/${personId}/documents`, worker, { documentTypeId, contentType: 'application/pdf', size: body.length })).expect(201)).body as { documentId: string };
    h.files.put((await h.admin<{ s3_key: string }>(`select s3_key from documents where id = $1`, [up.documentId]))[0]!.s3_key, body);
    await inGz(h.post(`/api/documents/${up.documentId}/confirm`, worker, {})).expect(201);
  }

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    staffId = (await h.newUser([[gz, 'case_worker']])).id;
    worker = await h.login(await h.newUser([[gz, 'case_worker']]));
    const m = await h.newUser([[gz, 'case_worker']]);
    await h.admin(`insert into user_permission_overrides (user_id, country_id, permission, effect) values ($1,$2,'medical','grant')`, [m.id, gz]);
    medic = await h.login(m);
    generalType = await typeId('Birth Certificate');
    medicalType = await typeId('Surgical Records');
    await h.admin(`insert into twilio_senders (sid, kind, address) values ('XEwa4','whatsapp','+970590000041'), ('PNsms4','sms_number','+970590000042')`);
    await h.admin(`insert into twilio_templates (content_sid, name, language, variables, whatsapp_state) values ('HXdoc','additional_document','ar','{}','approved')`);
    await h.admin(`insert into messaging_country_senders (country_id, whatsapp_sender_sid, sms_sender_sid) values ($1,'XEwa4','PNsms4')`, [gz]);
    await h.admin(`insert into messaging_mappings (country_id, purpose, language, content_sid) values ($1,'additional_document','ar','HXdoc')`, [gz]);
    await h.admin(`update messaging_config set global_paused = false where id = 1`);
  });
  afterAll(() => h?.stop());
  beforeEach(async () => {
    await h.admin(`update countries set settings = settings || $2::jsonb where id = $1`, [gz, JSON.stringify({ messagingPaused: false, quietStart: '00:00', quietEnd: '00:00' })]);
    await h.admin(`insert into messaging_type_settings (country_id, purpose, enabled, timing) values ($1,'additional_document',true,'immediate') on conflict (country_id, purpose) do update set enabled = true`, [gz]);
  });

  it('a general document marked missing -> one queued row, key doc:<id>:1:additional_document, for the document owner', async () => {
    const f = await family();
    const { documentId } = (await mark(worker, f.personId, generalType).expect(201)).body as { documentId: string };
    const rows = await outbox(f.householdId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ purpose: 'additional_document', person_id: f.personId, status: 'queued', idempotency_key: `doc:${documentId}:1:additional_document` });
    expect(rows[0]!.vars).toEqual({});
  });

  it('marking the same slot again while the message waits queues no second one', async () => {
    const f = await family();
    await mark(worker, f.personId, generalType).expect(201);
    await mark(worker, f.personId, generalType).expect(201);
    expect(await outbox(f.householdId)).toHaveLength(1);
  });

  it('a second document for the same person: its own row (4b: the worker suppresses the same template to the same number within 24 hours)', async () => {
    const f = await family();
    const other = await typeId('Lease Agreement');
    await mark(worker, f.personId, generalType).expect(201);
    await mark(worker, f.personId, other).expect(201);
    const rows = await outbox(f.householdId);
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((r) => r.idempotency_key)).size).toBe(2);
  });

  it('provided before the message goes out -> suppressed document_resolved', async () => {
    const f = await family();
    await mark(worker, f.personId, generalType).expect(201);
    await provide(f.personId, generalType);
    expect(await outbox(f.householdId)).toMatchObject([{ status: 'suppressed', suppress_reason: 'document_resolved' }]);
  });

  it('provided after the message was sent -> the sent row stays; marked missing again -> a :2 message', async () => {
    const f = await family();
    const { documentId } = (await mark(worker, f.personId, generalType).expect(201)).body as { documentId: string };
    await h.admin(`update outbox_messages set status = 'sent' where household_id = $1`, [f.householdId]);
    await provide(f.personId, generalType);
    expect(await outbox(f.householdId)).toMatchObject([{ status: 'sent' }]);
    const again = (await mark(worker, f.personId, generalType).expect(201)).body as { documentId: string };
    const rows = await outbox(f.householdId);
    expect(rows.map((r) => r.idempotency_key)).toEqual([`doc:${documentId}:1:additional_document`, `doc:${again.documentId}:1:additional_document`]);
  });

  it('a medical document queues nothing', async () => {
    const f = await family();
    await mark(medic, f.personId, medicalType).expect(201);
    expect(await outbox(f.householdId)).toHaveLength(0);
  });

  it('type off (the 4c default) -> no row, and marking succeeds', async () => {
    await h.admin(`delete from messaging_type_settings where country_id = $1 and purpose = 'additional_document'`, [gz]);
    const f = await family();
    await mark(worker, f.personId, generalType).expect(201);
    expect(await outbox(f.householdId)).toHaveLength(0);
  });
});
