import { randomBytes, randomUUID } from 'node:crypto';
import type pg from 'pg';

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** Runs one insert and returns the row. Objects are sent as JSON, arrays as Postgres arrays. */
export async function insertRow(c: pg.Client, table: string, v: Record<string, unknown>): Promise<Row> {
  const cols = Object.keys(v);
  const vals = Object.values(v).map((x) => (x !== null && typeof x === 'object' && !Array.isArray(x) && !Buffer.isBuffer(x) ? JSON.stringify(x) : x));
  return (await c.query(`insert into ${table} (${cols.join(',')}) values (${cols.map((_, i) => `$${i + 1}`).join(',')}) returning *`, vals)).rows[0] as Row;
}

export interface FullFamily {
  householdId: string; neighbourId: string; headId: string; spouseId: string; childId: string; neighbourHeadId: string; phoneId: string;
  recipientId: string; noteId: string; reviewId: string; wakalahId: string; exceptionId: string; invitationId: string; matchId: string;
}

let seq = 0;

/**
 * The last characters of the family's ID numbers. Not digits on purpose: erase-family.test.ts searches every row of every table for them,
 * and four digits also turn up by chance in random UUIDs and timestamps. No UUID, hex value or time contains a z or a q.
 */
export const ID_LAST4 = 'zq7x';

/** A family with `mark` in every free-text column that can hold something about it, next to a neighbour family without it. */
export async function seedFullFamily(c: pg.Client, o: { countryId: string; userId: string; programId: string; locationId: string; mark: string }): Promise<FullFamily> {
  const { countryId: country_id, mark } = o;
  const add = (t: string, v: Record<string, unknown>) => insertRow(c, t, v);
  const n = ++seq;
  const house = (over: Record<string, unknown> = {}) => add('households', { country_id, status: 'active', intake_source: 'staff', preferred_language: 'ar', ...over });
  const h = await house({ ref_code: `FF-${n}-${randomBytes(3).toString('hex')}`, family_type: 'two_parents', address: { line: mark }, housing: { note: mark } });
  const nb = await house();
  const person = (household_id: string, role_in_household: string, over: Record<string, unknown> = {}) =>
    add('persons', { country_id, household_id, role_in_household, name_ar: mark, name_en: mark, dob: '1980-02-03', gender: 'male', marital_status: 'married',
      id_number_enc: Buffer.from(mark), id_last4: ID_LAST4, id_hmac: randomBytes(32), details: { note: mark }, ...over });
  const head = await person(h.id, 'head');
  const spouse = await person(h.id, 'spouse', { gender: 'female' });
  const child = await person(h.id, 'child', { dob: '2020-02-03', marital_status: null });
  const nbHead = await add('persons', { country_id, household_id: nb.id, role_in_household: 'head', name_en: 'Neighbour' });
  await add('person_relations', { country_id, person_id: child.id, related_person_id: head.id, relation: 'father', status: 'detention', details: { note: mark } });
  const phone = await add('phone_numbers', { e164: `+9705${String(Date.now()).slice(-5)}${String(n).padStart(3, '0')}` });
  await add('person_contacts', { country_id, person_id: head.id, phone_number_id: phone.id, email: `${mark}@x.org`, contact_role: 'own', consent: { note: mark } });
  const note = await add('case_notes', { country_id, household_id: h.id, body: mark });
  await add('outside_aid_entries', { country_id, household_id: h.id, organisation: mark, aid_type: mark, amount: 40, currency: 'USD', from_date: '2026-01-01', note: mark });
  await add('program_fit_decisions', { household_id: h.id, program_id: o.programId, country_id, decision: 'not_now', reason: 'other', reason_text: mark, extra: { note: mark } });
  const review = await add('review_items', { country_id, kind: 'zakat_review', household_id: h.id, person_id: head.id, status: 'done', decided_at: new Date(), decision: { outcome: 'eligible', reason: mark }, note: mark });
  const zakat = await add('zakat_assessments', { country_id, person_id: head.id, answers: { note: mark }, outcome: 'eligible', change_reason_kind: 'change', change_detail: mark });
  await add('assessment_reviews', { country_id, review_item_id: review.id, person_id: head.id, assessment_id: zakat.id, decision_assessment_id: zakat.id, decision: 'eligible', reason: mark, decided_by: o.userId });
  const wakalah = await add('wakalah_authorizations', { country_id, person_id: head.id, signed_by_person_id: head.id, scopes: ['other'], other_project: mark, wording_version: 'v0.1',
    consent_method: 'verbal_witness', witness_name: mark, witness_name_2: mark, staff_user_id: o.userId });
  const dist = await add('distributions', { country_id, ref_code: `FD-${n}-${randomBytes(3).toString('hex')}`, program_id: o.programId, title: 'Winter', date: '2026-01-10', location_id: o.locationId, fund_rule: 'zakat_and_sadaqah', currency: 'USD' });
  const recipient = await add('distribution_recipients', { country_id, distribution_id: dist.id, household_id: h.id, status: 'denied', denied_reason: mark, override_reason: 'other', override_note: mark });
  const batch = await add('import_batches', { country_id, file_name: 'list.xlsx', sha256: randomBytes(32).toString('hex'), mapping: {}, row_count: 1 });
  await add('import_rows', { batch_id: batch.id, country_id, row_number: 1, household_key: mark, raw: { name: mark }, status: 'imported', messages: [mark], parse_messages: [mark],
    household_id: h.id, person_id: head.id, id_enc: Buffer.from(mark), id_last4: ID_LAST4, id_hmac: randomBytes(32) });
  const invitation = await add('invitations', { country_id, name: mark, phone_number_id: phone.id, email: `${mark}@x.org`, language: 'ar', token_hash: randomBytes(32), token_ciphertext: Buffer.from(mark),
    status: 'cancelled', cancel_reason: mark, expires_at: '2026-02-01', household_ids: [h.id] });
  const message = { channel: 'whatsapp', recipient_kind: 'household', country_id, language: 'ar', contact_kind: 'phone', phone_number_id: phone.id, last_error: mark };
  await add('outbox_messages', { ...message, idempotency_key: randomUUID(), template: 'free_text', body: mark, vars: { firstName: mark }, status: 'sent', provider_id: `SM${randomBytes(16).toString('hex')}`, household_id: h.id, person_id: head.id });
  await add('outbox_messages', { ...message, idempotency_key: randomUUID(), template: 'invitation', purpose: 'invitation', vars: { firstName: mark }, status: 'sent', provider_id: `SM${randomBytes(16).toString('hex')}`, invitation_id: invitation.id });
  await add('messaging_consents', { country_id, person_id: head.id, email: `${mark}@x.org`, status: 'granted', purposes: ['digital_id'], channels: ['email'], source: 'intake', evidence: { note: mark } });
  await add('messaging_consents', { country_id, phone_number_id: phone.id, status: 'withdrawn', purposes: ['digital_id'], channels: ['sms'], source: 'stop', evidence: { note: mark } });
  const exception = await add('consent_exceptions', { country_id, kind: 'ambiguous', status: 'resolved', person_id: head.id, phone_number_id: phone.id, household_ids: [h.id], detail: { note: mark }, resolution: { note: mark }, resolved_at: new Date() });
  const [a, b] = [h.id as string, nb.id as string].sort() as [string, string];
  const link = await add('household_links', { country_id, household_id: h.id, linked_household_id: nb.id, reason: 'same_home' });
  const match = (await c.query(`insert into home_match_reviews (country_id, household_a, household_b, strength, reasons, status, address_hash_a, address_hash_b, link_id)
    values ($1,$2,$3,'high',$4::jsonb,'linked',$5,$5,$6) returning id`, [country_id, a, b, JSON.stringify([mark]), mark, link.id])).rows[0] as Row;
  return { householdId: h.id, neighbourId: nb.id, headId: head.id, spouseId: spouse.id, childId: child.id, neighbourHeadId: nbHead.id, phoneId: phone.id, recipientId: recipient.id,
    noteId: note.id, reviewId: review.id, wakalahId: wakalah.id, exceptionId: exception.id, invitationId: invitation.id, matchId: match.id };
}

/** The rest of a family's traces: health, documents, cards, a handover with its files, replies, tags and an application. */
export interface FamilyExtras {
  distributionId: string; collectionId: string; submissionId: string; files: string[]; kept: string[]; sids: string[]; proofId: string; eventId: string;
}

export async function seedFamilyExtras(c: pg.Client, f: FullFamily, o: { countryId: string; userId: string; programId: string; mark: string }): Promise<FamilyExtras> {
  const { countryId: country_id, mark } = o;
  const add = (t: string, v: Record<string, unknown>) => insertRow(c, t, v);
  const one = async (t: string, p: unknown[] = []): Promise<Row> => (await c.query(t, p)).rows[0] as Row;
  const n = ++seq;
  const sha = () => randomBytes(32).toString('hex');
  const files: string[] = [];
  const kept: string[] = [];
  const type = async (area: string) => (await one(`select id from document_types where area = $1 order by name_en limit 1`, [area])).id as string;
  const doc = async (person_id: string, area: string, content_type = 'image/jpeg') => {
    const s3_key = `docs/${country_id}/${person_id}/${randomUUID()}`;
    const d = await add('documents', { country_id, household_id: f.householdId, person_id, document_type_id: await type(area), area, s3_key, sha256: sha(), size_bytes: 10, content_type, status: 'uploaded', uploaded_at: new Date() });
    return { id: d.id as string, s3_key };
  };
  const photo = await doc(f.headId, 'general');
  const medical = await doc(f.childId, 'medical', 'application/pdf');
  const proof = await doc(f.headId, 'assistance');
  files.push(photo.s3_key, `thumbnails/${photo.id}-96.jpg`, medical.s3_key);
  kept.push(proof.s3_key);
  await c.query(`update persons set photo_document_id = $1 where id = $2`, [photo.id, f.headId]);
  await add('medical_needs', { country_id, person_id: f.childId, conditions: [mark], diagnosis: mark, details: { note: mark } });
  const call = await add('review_items', { country_id, kind: 'message_problem', household_id: f.householdId, person_id: f.headId });
  await add('call_logs', { country_id, household_id: f.householdId, review_item_id: call.id, reached: false, note: mark });
  const tag = (await one(`select id from tags order by key limit 1`)).id;
  await add('person_tags', { country_id, person_id: f.childId, tag_id: tag });
  await add('person_tag_history', { country_id, person_id: f.childId, tag_id: tag, added_on: '2026-01-01' });
  await add('program_suggestions', { country_id, household_id: f.householdId, program_id: o.programId, status: 'known', facts_hash: mark });
  await add('program_suggestion_baselines', { country_id, household_id: f.householdId });
  await add('enrollments', { country_id, household_id: f.householdId, program_id: o.programId, status: 'active' });
  const assessment = await one(`select id from zakat_assessments where person_id = $1`, [f.headId]);
  await add('zakat_eligibility_determinations', { country_id, person_id: f.headId, status: 'eligible', reason: 'below_nisab', valid_from: '2026-01-01', assessment_id: assessment.id });
  const submission = await add('intake_submissions', { country_id, status: 'submitted', submitted_at: new Date(), payload: { name: mark }, household_ids: [f.householdId] });
  const intakeFile = async (kind: string, content_type: string) => {
    const s3_key = `intake/${country_id}/${submission.id}/${randomUUID()}`;
    await add('intake_files', { id: randomUUID(), country_id, submission_id: submission.id, person_id: f.headId, kind, document_type_id: kind === 'document' ? await type('general') : null, sha256: sha(), size: 10, content_type, s3_key });
    return s3_key;
  };
  files.push(await intakeFile('document', 'image/jpeg'));
  kept.push(await intakeFile('consent_signature', 'image/png'));
  await add('digital_ids', { country_id, household_id: f.householdId, kind: 'family', token_hash: randomBytes(32), issued_by: o.userId });

  const recipient = await one(`select * from distribution_recipients where id = $1`, [f.recipientId]);
  const collection = await add('collection_events', { id: randomUUID(), country_id, distribution_id: recipient.distribution_id, recipient_id: recipient.id, household_id: f.householdId, station_id: recipient.station_id,
    method: 'scan', mode: 'offline', staff_user_id: o.userId, device_time: '2026-01-10T10:00:00Z', late: false, collected_by_person_id: f.headId });
  for (const [kind, content_type] of [['signature', 'image/png'], ['family_photo', 'image/jpeg'], ['document', 'image/jpeg']] as const) {
    const s3_key = `collections/${country_id}/${recipient.distribution_id}/${collection.id}/${kind}`;
    await add('collection_files', { collection_id: collection.id, country_id, distribution_id: recipient.distribution_id, kind, sha256: sha(), size: 10, content_type, s3_key });
    (kind === 'signature' ? kept : files).push(s3_key);
  }
  const event = await add('assistance_events', { country_id, household_id: f.householdId, person_id: f.headId, collected_by_person_id: f.headId, program_id: o.programId, type: 'food_parcel', method: 'cash', amount_minor: 100,
    currency: 'USD', fund: 'sadaqah', funding_source: 'pool', event_date: '2026-01-10', usd_per_unit: '1', usd_amount_minor: 100, proof_document_id: proof.id, source: 'web' });

  const e164 = (await one(`select e164 from phone_numbers where id = $1`, [f.phoneId])).e164 as string;
  const sids = (await c.query(`select provider_id from outbox_messages where provider_id is not null and (household_id = $1 or invitation_id = $2)`, [f.householdId, f.invitationId])).rows.map((r: Row) => r.provider_id as string);
  // one reply that was linked to the family, and one from its number that nobody linked
  for (const household_id of [f.householdId, null]) {
    const sid = `SM${randomBytes(16).toString('hex')}`;
    const m = await add('inbound_messages', { sid, country_id, channel: 'whatsapp', from_e164: e164, body: mark, household_id, person_id: household_id ? f.headId : null });
    const s3_key = `inbound/${country_id}/${n}-${m.id}`;
    await add('inbound_media', { inbound_id: m.id, n: 0, country_id, s3_key, content_type: 'image/jpeg', size_bytes: 10 });
    sids.push(sid);
    files.push(s3_key);
  }
  return { distributionId: recipient.distribution_id, collectionId: collection.id, submissionId: submission.id, files, kept, sids, proofId: proof.id, eventId: event.id };
}
