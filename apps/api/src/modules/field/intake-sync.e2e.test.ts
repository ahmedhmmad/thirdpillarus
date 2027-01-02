import { named } from '../../../test/named';
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { SyncResultSchema } from '@bms/shared';
import { startHarness, type Session } from '../../../test/harness';
import { completeIntake } from '../../../test/complete';
import { fileOf, intakeItem, intakePhone, motherForm, type IntakeItem, type IntakePhone } from '../../../test/intake-phone';

type H = Awaited<ReturnType<typeof startHarness>>;
const MIN = 60_000;
const SIGNATURE = { scopes: ['rent'], consentMethod: 'signature' };

/** Family registrations in a phone's sync. */
describe('field sync of registrations', () => {
  let h: H;
  let gz: string, wb: string, admin: Session, medicalType: string;
  let n = 510000000;
  const idNo = () => String(++n);
  const phone = async (roles: Array<[string, string]> = [[gz, 'intake_only']]) => { const p = await intakePhone(h, gz, roles); await p.kit(); return p; };
  const item = (over: Parameters<typeof intakeItem>[2] = {}, country = gz) => intakeItem(country, motherForm(idNo()), over);
  /** The one answer of a batch with one item, read with the contract. */
  const answer = async (p: Pick<IntakePhone, 'send'>, x: IntakeItem) => {
    const r = await p.send(x);
    expect(r.status).toBe(201);
    const { items } = SyncResultSchema.parse(r.body);
    expect(items).toEqual(r.body.items); // nothing beside the contract
    expect(items).toHaveLength(1);
    const { id, ...rest } = items[0]!;
    expect(id).toBe(x.intake.id);
    return rest;
  };
  const counts = async () => (await h.admin(`select ${['intake_submissions', 'intake_files', 'households', 'persons', 'phone_numbers', 'wakalah_authorizations', 'review_items', 'documents', 'medical_needs']
    .map((t) => `(select count(*)::int from ${t}) as ${t}`).join(', ')}`))[0]!;
  const refused = async (p: Pick<IntakePhone, 'send'>, x: IntakeItem) => {
    const before = await counts();
    const r = await answer(p, x);
    expect(await counts()).toEqual(before);
    return r;
  };
  const stored = async (x: IntakeItem) =>
    (await h.admin<{ status: string; flags: string[]; signed_at: Date; device_id: string; created_by: string; household_ids: string[] }>(`select status, flags, signed_at, device_id, created_by, household_ids from intake_submissions where id = $1`, [x.intake.id]))[0];
  const locked = async (run: () => Promise<void>) => {
    await h.post(`/api/countries/${gz}/lock`, admin, { reason: 'drill' }).expect(201);
    try { await run(); } finally { await h.post(`/api/countries/${gz}/unlock`, admin, {}).expect(201); }
  };

  beforeAll(async () => {
    h = await startHarness();
    [gz, wb] = [h.country('GZ'), h.country('WB')];
    admin = await h.login(await h.newUser([[wb, 'system_admin']]));
    medicalType = (await h.admin<{ id: string }>(`select id from document_types where name_en = 'Surgical Records'`))[0]!.id;
  }, 120_000);
  afterAll(() => h?.stop());
  afterEach(() => { delete process.env.FIELD_APP_MIN_VERSION; });

  it('a registration is accepted, and the same one again is a replay; the phone hears nothing about the family', async () => {
    const p = await phone();
    const x = item();
    expect(await answer(p, x)).toEqual({ status: 'accepted' });
    const s = (await stored(x))!;
    expect(s).toMatchObject({ status: 'submitted', flags: [], signed_at: new Date(x.intake.signedAt), device_id: p.device, created_by: p.u.id });
    expect(await h.admin(`select status, intake_source, case_worker_id from households where id = any($1)`, [s.household_ids])).toEqual([{ status: 'pending_review', intake_source: 'staff', case_worker_id: p.u.id }]);
    const before = await counts();
    expect(await answer(p, x)).toEqual({ status: 'replay' });
    expect(await counts()).toEqual(before);
  });

  it('every refusal has its code, only the params of the contract, and saves nothing', async () => {
    const p = await phone();
    const form = (change: (f: ReturnType<typeof motherForm>) => object) => { const x = item(); x.intake.payload = change(x.intake.payload as ReturnType<typeof motherForm>); return x; };
    expect(await refused(p, form((f) => ({ ...f, familyType: 'Secret answer' })))).toEqual({ status: 'rejected', error: 'intake_answers_invalid', params: { problem: 'familyType: invalid_enum_value' } });
    expect(await refused(p, form((f) => ({ ...f, consent: { ...f.consent, privacyAcknowledged: false } })))).toEqual({ status: 'rejected', error: 'intake_answers_invalid', params: { problem: 'consent.privacyAcknowledged: custom' } });
    expect(await refused(p, form(() => ({})))).toMatchObject({ error: 'intake_answers_invalid' });
    expect(await refused(p, intakeItem(gz, motherForm(idNo(), { wakalah: { mother: SIGNATURE, elder: SIGNATURE } })))).toEqual({ status: 'rejected', error: 'intake_evidence_missing', params: { count: 1 } });
    expect(await refused(p, item({ formVersion: 999 }))).toEqual({ status: 'rejected', error: 'form_version_unknown', params: { version: 999 } });
    expect(await refused(p, form((f) => ({ ...f, consent: { ...f.consent, perPerson: f.consent.perPerson.map((c) => ({ ...c, agreed: false })) } })))).toEqual({ status: 'rejected', error: 'consent_missing', params: {} });
    expect(await refused(p, intakeItem(gz, motherForm('12')))).toEqual({ status: 'rejected', error: 'invalid_id_number', params: {} });
    expect(await refused(p, item({ files: [fileOf('mother', 'document', Buffer.from('x'), medicalType)] }))).toEqual({ status: 'rejected', error: 'invalid_document_type', params: {} });
    // the app built these wrongly: nothing the worker could correct
    expect(await refused(p, item({ files: [{ ...fileOf('mother', 'document', Buffer.from('x')), size: 0 }] }))).toEqual({ status: 'rejected', error: 'sync_item_invalid', params: { problem: 'intake.files.0.size: too_small' } });
    const taken = item();
    expect(await answer(await phone(), taken)).toEqual({ status: 'accepted' });
    expect(await refused(p, item({ id: taken.intake.id }))).toEqual({ status: 'rejected', error: 'sync_item_invalid', params: { problem: 'intake.id: not_usable' } });
  });

  it('a phone without a kit for the country is refused; another phone of the same person does not count', async () => {
    const none = await intakePhone(h, gz, [[gz, 'intake_only'], [wb, 'intake_only']]);
    const unknown = { status: 'rejected', error: 'intake_kit_unknown', params: {} };
    expect(await refused(none, item())).toEqual(unknown);
    await none.kit(wb);
    expect(await refused(none, item())).toEqual(unknown);
    expect(await refused(none, item({}, randomUUID()))).toEqual(unknown);
    expect(await answer(none, item({}, wb))).toEqual({ status: 'accepted' });
  });

  it('a sender who lost the intake permission, or every role, gets permission_denied naming it', async () => {
    const [p, gone] = [await phone(), await phone()];
    await p.override(gz, 'intake', 'revoke');
    const denied = { status: 'rejected', error: 'permission_denied', params: { missingPermission: 'intake', needsRole: expect.stringContaining('intake_only') } };
    expect(await refused(p, item())).toEqual(denied);
    await h.admin('delete from user_country_roles where user_id = $1', [gone.u.id]);
    expect(await refused(await gone.signIn(), item())).toEqual(denied);
  });

  it('a registration accepted before, resent after the permission was lost or with a changed body, is a replay and changes nothing', async () => {
    const p = await phone();
    const x = item({ signedAt: new Date(Date.now() + 60 * MIN).toISOString() });
    expect(await answer(p, x)).toEqual({ status: 'accepted', flags: ['clock_gap'] });
    const before = [await counts(), await stored(x)];
    const again = { status: 'replay', flags: ['clock_gap'] };
    const changed = (intake: object) => ({ ...x, intake: { id: x.intake.id, ...intake } }) as IntakeItem;
    expect(await answer(p, changed({ ...item().intake, id: x.intake.id, formVersion: 999 }))).toEqual(again);
    expect(await answer(p, changed({ payload: 'cannot be read' }))).toEqual(again);
    await p.override(gz, 'intake', 'revoke');
    expect(await answer(p, x)).toEqual(again);
    expect([await counts(), await stored(x)]).toEqual(before);
  });

  it('a sender who holds medical gets the answers saved through this route, with no flag; without it they are left out and flagged', async () => {
    const medical = { persons: [{ personKey: 'elder', condition: 'Asthma probe', urgency: 'urgent', evacuated: false }] };
    const withMedical = () => intakeItem(gz, motherForm(idNo(), { medical }));
    const p = await phone([[gz, 'case_worker']]);
    await p.override(gz, 'medical', 'grant');
    const saved = withMedical();
    expect(await answer(p, saved)).toEqual({ status: 'accepted' });
    const needs = async (x: IntakeItem) => h.admin(`select m.diagnosis from medical_needs m join persons q on q.id = m.person_id where q.household_id = any($1)`, [(await stored(x))!.household_ids]);
    expect(await needs(saved)).toEqual([{ diagnosis: 'Asthma probe' }]);
    await h.admin(`delete from user_permission_overrides where user_id = $1`, [p.u.id]);
    const left = withMedical();
    expect(await answer(p, left)).toEqual({ status: 'accepted', flags: ['medical_not_saved'] });
    expect(await answer(p, left)).toEqual({ status: 'replay', flags: ['medical_not_saved'] });
    expect(await needs(left)).toEqual([]);
  });

  it('one refused registration leaves the other items of the batch applied', async () => {
    const p = await phone();
    const [a, bad, b] = [item(), intakeItem(gz, motherForm('12')), item()];
    const handover = { type: 'collection', distributionId: randomUUID(), collection: { id: randomUUID() } };
    const r = await p.send(a, bad, handover, b);
    expect(r.body.items.map((x: { id: string; status: string; error?: string }) => [x.id, x.status, x.error])).toEqual([
      [a.intake.id, 'accepted', undefined], [bad.intake.id, 'rejected', 'invalid_id_number'], [handover.collection.id, 'rejected', 'sync_item_invalid'], [b.intake.id, 'accepted', undefined],
    ]);
    // an item without its id or its country fails the batch, as for the other kinds: there is nothing to answer by
    for (const broken of [{ ...a, countryId: undefined }, { ...a, intake: {} }]) expect((await p.send(broken)).status).toBe(422);
  });

  it('a signing time outside what is possible is moved to the nearest possible moment and flagged; ten minutes are allowed', async () => {
    const p = await phone();
    const first = (await h.admin<{ at: Date }>(`select first_issued_at as at from field_intake_kits where device_id = $1`, [p.device]))[0]!.at;
    const at = async (ms: number) => { const x = item({ signedAt: new Date(ms).toISOString() }); return [await answer(p, x), (await stored(x))!] as const; };
    for (const ms of [Date.now() + 9 * MIN, first.getTime() - 9 * MIN]) {
      const [r, s] = await at(ms);
      expect([r, s.signed_at.getTime(), s.flags]).toEqual([{ status: 'accepted' }, ms, []]);
    }
    const [ahead, a] = await at(Date.now() + 365 * 1440 * MIN);
    expect([ahead, a.flags]).toEqual([{ status: 'accepted', flags: ['clock_gap'] }, ['clock_gap']]);
    expect(Math.abs(a.signed_at.getTime() - Date.now())).toBeLessThan(MIN);
    const [behind, b] = await at(first.getTime() - 365 * 1440 * MIN);
    expect([behind, b.signed_at]).toEqual([{ status: 'accepted', flags: ['clock_gap'] }, first]);
  });

  it.each([['revoked', 'revoke'], ['ordered wiped', 'wipe']] as const)('a %s phone still hands in what it holds, flagged for the reviewer', async (_, order) => {
    const p = await phone();
    const x = item();
    expect((await h.post(`/api/devices/${p.device}/${order}`, admin, { reason: 'lost' })).status).toBe(200);
    expect(await answer(p, x)).toEqual({ status: 'accepted', flags: ['needs_review'] });
    expect((await stored(x))!.flags).toEqual(['device_revoked']);
  });

  it('a locked country: what the phone holds is accepted and flagged, with the medical answers of a sender who holds medical', async () => {
    const p = await phone([[gz, 'case_worker'], [wb, 'intake_only']]);
    await p.override(gz, 'medical', 'grant');
    const x = intakeItem(gz, motherForm(idNo(), { medical: { persons: [{ personKey: 'elder', condition: 'Locked probe', urgency: 'urgent', evacuated: false }] } }));
    await locked(async () => {
      expect(await answer(await p.signIn(), x)).toEqual({ status: 'accepted', flags: ['needs_review'] });
    });
    const s = (await stored(x))!;
    expect(s.flags).toEqual(['country_locked']);
    expect(await h.admin(`select m.diagnosis from medical_needs m join persons q on q.id = m.person_id where q.household_id = any($1)`, [s.household_ids])).toEqual([{ diagnosis: 'Locked probe' }]);
  });

  it('what a phone took before the forms of the country were changed is accepted: staff intake off, and questions it never asked', async () => {
    const p = await phone();
    await h.patch(`/api/countries/${gz}/settings`, admin, { settings: { staffIntakeOpen: false, askGazaArrival: true } }).expect(200);
    try {
      expect((await p.get('/api/field/intake/kit')).body).toMatchObject({ staffIntakeOpen: false, gazaArrival: true, displacedHousing: true });
      expect(await answer(p, item())).toEqual({ status: 'accepted' });
    } finally {
      await h.patch(`/api/countries/${gz}/settings`, admin, { settings: { staffIntakeOpen: true, askGazaArrival: false } }).expect(200);
    }
  });

  it('an ended sign-in sends only registrations of locked countries; the others answer retry', async () => {
    const p = await phone([[gz, 'intake_only'], [wb, 'intake_only']]);
    await p.kit(wb);
    const [held, waits, never] = [item(), item({}, wb), item({}, h.country('EG'))];
    await p.expire();
    expect((await p.send(held)).status).toBe(401);
    await locked(async () => {
      const later = { status: 'retry', error: 'queue_signin_denied', params: {} };
      const before = await counts();
      const r = await p.send(waits, never);
      expect(r.body.items).toEqual([{ id: waits.intake.id, ...later }, { id: never.intake.id, ...later }]);
      expect(await counts()).toEqual(before);
      expect(await answer(p, held)).toEqual({ status: 'accepted', flags: ['needs_review'] });
      expect((await refused(p, intakeItem(gz, motherForm('12'))))).toEqual({ status: 'rejected', error: 'invalid_id_number', params: {} });
    });
    expect(await answer(await p.signIn(), waits)).toEqual({ status: 'accepted' });
  });

  it('a queue-only sign-in sends the listed registrations only and sees no params', async () => {
    const p = await phone();
    const [x, bad, other] = [item(), item({ formVersion: 999 }), item()];
    await h.admin('update users set deactivated_at = now() where id = $1', [p.u.id]);
    const queue = await p.queueSignIn(x.intake.id, bad.intake.id);
    const r = await queue.send(other);
    expect([r.status, r.body.error]).toEqual([403, 'queue_signin_denied']);
    expect((await queue.send(x, other)).status).toBe(403);
    expect(await stored(x)).toBeUndefined();
    expect(await answer(queue, x)).toEqual({ status: 'accepted', flags: ['needs_review'] });
    expect((await stored(x))!.flags).toEqual(['staff_deactivated']);
    expect(await answer(queue, bad)).toEqual({ status: 'rejected', error: 'form_version_unknown', params: {} });
  });

  it('stays open below the minimum app version', async () => {
    const p = await phone();
    process.env.FIELD_APP_MIN_VERSION = '9.0.0';
    expect(await answer(p, item())).toEqual({ status: 'accepted' });
  });

  it('a database failure answers retry and saves nothing; no log line or param holds a name, an ID number or an answer', async () => {
    const p = await phone();
    const x = item();
    const logged = (['error', 'warn', 'log', 'debug'] as const).map((m) => vi.spyOn(Logger.prototype, m));
    const seen: unknown[] = [];
    // the family is written before its review items, so the failure comes after most of it
    await h.admin(`create function public.test_poison() returns trigger language plpgsql as $$ begin raise exception 'Private Name' using errcode = 'XX000'; end $$`);
    await h.admin(`create trigger test_poison before insert on review_items for each row execute function public.test_poison()`);
    try {
      const r = await refused(p, x);
      expect(r).toEqual({ status: 'retry', error: 'sync_item_failed', params: {} });
      seen.push(r);
    } finally {
      await h.admin(`drop trigger test_poison on review_items`);
      await h.admin(`drop function public.test_poison()`);
    }
    try {
      const f = motherForm('519999999');
      const broken = [
        { ...f, address: { governorate: 'Hidden place', area: 7 } }, { ...f, units: [{ ...f.units[0]!, headKey: 'nobody' }] }, { ...f, housing: 'Hidden answer' },
        { ...f, consent: { ...f.consent, perPerson: f.consent.perPerson.slice(1) } }, { ...f, 'Hidden key': 1, units: 'Hidden units' }, motherForm('Hidden'.repeat(6)),
      ];
      for (const payload of broken) seen.push(await refused(p, intakeItem(gz, payload)));
      expect(seen.every((s) => (s as { error?: string }).error)).toBe(true);
      const said = JSON.stringify([logged.flatMap((s) => s.mock.calls), seen]);
      expect(said).toContain(x.intake.id);
      for (const secret of ['Private Name', 'Hidden', 'Probe', '519999999', x.intake.payload.units[0]!.members[0]!.key, 'nobody']) expect(said).not.toContain(secret);
    } finally {
      logged.forEach((s) => s.mockRestore());
    }
    expect(await answer(p, x)).toEqual({ status: 'accepted' });
  });

  it('a form with 20 people and full notes fits the body limit', async () => {
    const p = await phone();
    const f = motherForm(idNo());
    const name = 'اسم طويل جدًا لأحد أفراد الأسرة';
    const kids = Array.from({ length: 19 }, (_, i) => named({ key: randomUUID(), nameAr: `${name} ${i}`, nameEn: `A rather long family member name ${i}`, dob: '2014-01-01', gender: 'male', muslim: 'yes', sayyid: 'no', roleInHousehold: 'child', idNumber: String(520000000 + i),
      wealth: { currency: 'ILS', monthlyIncome: '100.00', cash: '100.00', gold: '100.00', silver: '100.00', otherAssets: '100.00', owedToThem: '100.00', debts: '100.00' } }));
    const everyone = [f.units[0]!.members[0]!, ...kids];
    const general = (await h.admin<{ id: string }>(`select id from document_types where name_en = 'Birth Certificate'`))[0]!.id;
    const files = Array.from({ length: 60 }, (_, i) => fileOf(everyone[i % 20]!.key, i < 20 ? 'consent_strokes' : 'document', Buffer.from(String(i)), i < 20 ? undefined : general));
    const x = intakeItem(gz, completeIntake({
      ...f, answers: undefined, documents: undefined, units: [{ ...f.units[0]!, members: everyone }], children: kids.map((k) => ({ personKey: k.key, schooling: 'in_school' })), caseWorkerNotes: 'ملاحظة '.repeat(714), // 4998 of the 5000 characters
      medical: { persons: everyone.map((m) => ({ personKey: m.key, condition: 'حالة '.repeat(100).trim(), urgency: 'urgent', evacuated: false })) },
      consent: { ...f.consent, perPerson: everyone.map((m) => ({ personKey: m.key, agreed: true, messaging: { whatsapp: true, sms: true, email: false, wordingVersion: '2026-12-v1' },
        wakalah: { scopes: ['orphan', 'rent', 'school', 'other'], otherProject: name, consentMethod: 'verbal_witness', witnessName: name, witnessName2: name } })) },
    }, { country: 'GZ' }), { files });
    expect(await answer(p, x)).toEqual({ status: 'accepted', flags: ['medical_not_saved'] });
    expect(await h.admin(`select count(*)::int as n from intake_files where submission_id = $1`, [x.intake.id])).toEqual([{ n: 60 }]);
  });

  // last: from here on v0.1 is no longer the text in use
  it('a consent on a replaced text is refused when it was signed after the change, and accepted when it was signed before', async () => {
    const p = await phone();
    const now = await h.get('/api/wakalah/wording', admin).expect(200);
    const draft = await h.put('/api/wakalah/wording/draft', admin, { textEn: { ...now.body.textEn, outro: 'A new text.' }, textAr: now.body.textAr }).expect(200);
    const before = item();
    const approved = await h.post('/api/wakalah/wording/approve', admin, { editedAt: draft.body.editedAt, reference: 'Test fatwa' });
    const after = item({ signedAt: new Date(Date.parse(approved.body.approvedAt) + 1).toISOString() });
    expect(await refused(p, after)).toEqual({ status: 'rejected', error: 'wakalah_wording_changed', params: { current: 'v1.0', sent: 'v0.1' } });
    expect(await answer(p, before)).toEqual({ status: 'accepted' });
  });
});
