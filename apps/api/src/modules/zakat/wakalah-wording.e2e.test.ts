import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { WakalahText, WakalahWordingVersion } from '@bms/shared';
import { completeIntake } from '../../../test/complete';
import { named } from '../../../test/named';
import { startHarness, type Session } from '../../../test/harness';
import { withTx } from '../../platform/tx';
import { requireWordingInUse } from './wakalah-wording.service';

type H = Awaited<ReturnType<typeof startHarness>>;

const text = (mark: string): WakalahText => ({
  statement: `Statement ${mark}`, introSelf: `I, {name}, ${mark}`, introGuardian: `I, {name}, and my children, ${mark}`,
  orphan: 'stipend', rent: 'rent', school: 'fees', other: 'the project {project}', outro: 'I may cancel',
});

// The tests build on each other: v0.1, then a draft, then v1.0.
describe('the wakalah wording', () => {
  let h: H;
  let gz: string;
  let workerId: string;
  let reviewerId: string;
  let worker: Session;
  let intakeOnly: Session;
  let reviewer: Session;
  let manager: Session;
  let viewer: Session;
  const inGz = <T extends { set(k: string, v: string): T }>(r: T) => r.set('x-country-id', gz);
  const current = async (s: Session) => (await inGz(h.get('/api/wakalah/wording', s)).expect(200)).body as WakalahWordingVersion;
  const save = (s: Session, mark: string) => inGz(h.put('/api/wakalah/wording/draft', s, { textEn: text(mark), textAr: text(`${mark}-ar`) }));
  const approve = (s: Session, body: object) => inGz(h.post('/api/wakalah/wording/approve', s, body));
  const record = (s: Session, person: string, wordingVersion: string) =>
    inGz(h.post(`/api/persons/${person}/wakalah`, s, { scopes: ['rent'], consentMethod: 'signature', wordingVersion }));

  async function adult(): Promise<string> {
    const [hh] = await h.admin<{ id: string }>(`insert into households (country_id, status, family_type, intake_source, preferred_language) values ($1,'active','no_children','staff','ar') returning id`, [gz]);
    const [p] = await h.admin<{ id: string }>(`insert into persons (country_id, household_id, role_in_household, name_en, dob, gender) values ($1,$2,'head',$3,'1985-01-01','female') returning id`, [gz, hh!.id, `P-${randomUUID().slice(0, 6)}`]);
    return p!.id;
  }

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    const w = await h.newUser([[gz, 'case_worker']]);
    const r = await h.newUser([[gz, 'sharia_reviewer']]);
    [workerId, reviewerId] = [w.id, r.id];
    worker = await h.login(w);
    reviewer = await h.login(r);
    intakeOnly = await h.login(await h.newUser([[gz, 'intake_only']]));
    manager = await h.login(await h.newUser([[gz, 'country_manager']]));
    viewer = await h.login(await h.newUser([[gz, 'view_only']]));
  });
  afterAll(() => h?.stop());

  it('shows the present text, v0.1, as in use and not approved, to everyone who fills in a form', async () => {
    for (const s of [worker, intakeOnly, reviewer]) {
      expect(await current(s)).toMatchObject({ label: 'v0.1', inUseFrom: null, approvedBy: null, approvedAt: null, reference: null });
    }
    await inGz(h.get('/api/wakalah/wording', viewer)).expect(403);
  });

  it('only a holder of zakat_settings opens the versions, saves or approves', async () => {
    for (const s of [worker, manager]) {
      await inGz(h.get('/api/wakalah/wording/versions', s)).expect(403);
      await save(s, 'x').expect(403);
      await approve(s, { reference: 'F', editedAt: new Date().toISOString() }).expect(403);
    }
  });

  it('refuses a text without a language, a part or its placeholder, and an approval with nothing to approve', async () => {
    const put = (body: object) => inGz(h.put('/api/wakalah/wording/draft', reviewer, body));
    await put({ textEn: text('a') }).expect(422);
    await put({ textEn: text('a'), textAr: { ...text('a'), outro: ' ' } }).expect(422);
    await put({ textEn: { ...text('a'), introSelf: 'no name' }, textAr: text('a') }).expect(422);
    await put({ textEn: { ...text('a'), statement: 'I, {name}, agree' }, textAr: text('a') }).expect(422);
    expect((await approve(reviewer, { reference: 'F', editedAt: new Date().toISOString() }).expect(409)).body.error).toBe('wakalah_no_draft');
  });

  it('a draft changes nothing for the forms; saving again keeps one draft', async () => {
    await save(reviewer, 'one').expect(200);
    const draft = (await save(reviewer, 'two').expect(200)).body as WakalahWordingVersion;
    expect(draft).toMatchObject({ label: null, editedBy: reviewerId, textEn: { statement: 'Statement two' }, textAr: { statement: 'Statement two-ar' } });
    expect((await current(worker)).label).toBe('v0.1');
    const all = (await inGz(h.get('/api/wakalah/wording/versions', reviewer)).expect(200)).body;
    expect(all).toMatchObject({ current: { label: 'v0.1' }, draft: { id: draft.id }, versions: [{ label: 'v0.1' }] });
  });

  it('approving needs a reference and the draft that was read; then the forms show the new version', async () => {
    const read = (await save(reviewer, 'three').expect(200)).body as WakalahWordingVersion;
    const latest = (await save(reviewer, 'four').expect(200)).body as WakalahWordingVersion;
    await approve(reviewer, { reference: ' ', editedAt: latest.editedAt }).expect(422);
    expect((await approve(reviewer, { reference: 'Fatwa 12', editedAt: read.editedAt }).expect(409)).body.error).toBe('wakalah_draft_changed');

    const before = await adult();
    await record(worker, before, 'v0.1').expect(201);
    const done = (await approve(reviewer, { reference: 'Fatwa 12', editedAt: latest.editedAt }).expect(201)).body as WakalahWordingVersion;
    expect(done).toMatchObject({ label: 'v1.0', approvedBy: reviewerId, approvedByName: { nameEn: expect.any(String) }, editedByName: { nameEn: expect.any(String) }, reference: 'Fatwa 12' });
    expect(done.inUseFrom).toBe(done.approvedAt);
    expect(await current(worker)).toMatchObject({ label: 'v1.0', textEn: { statement: 'Statement four' } });

    // The consent given on the earlier text stays as it was, and valid.
    const kept = (await inGz(h.get(`/api/persons/${before}/wakalah`, worker)).expect(200)).body;
    expect(kept).toMatchObject([{ wordingVersion: 'v0.1', active: true, newerWording: 'v1.0', signedAsGuardian: false, signedByName: { nameEn: expect.stringMatching(/^P-/) } }]);
    expect(kept[0].acceptedText.textEn.statement).toMatch(/^I appoint Third Pillar as my authorized agent/); // the exact text of v0.1
    const [audit] = await h.admin<{ context: object; user_id: string }>(`select context, user_id from audit_log where action = 'wakalah_wording_approved'`);
    expect(audit).toMatchObject({ user_id: reviewerId, context: { label: 'v1.0', reference: 'Fatwa 12' } });
  });

  it('a form still showing the earlier text is refused, says why, and writes nothing', async () => {
    const p = await adult();
    const res = await record(worker, p, 'v0.1').expect(409);
    expect(res.body).toMatchObject({ error: 'wakalah_wording_changed', params: { current: 'v1.0', sent: 'v0.1' }, message: expect.stringMatching(/read it to the person/) });
    expect(await h.admin(`select 1 from wakalah_authorizations where person_id = $1`, [p])).toHaveLength(0);
    await record(worker, p, 'v1.0').expect(201);
    const [row] = (await inGz(h.get(`/api/persons/${p}/wakalah`, viewer)).expect(200)).body;
    expect(row).toMatchObject({ newerWording: null, acceptedText: { textEn: { statement: 'Statement four' }, textAr: { statement: 'Statement four-ar' } } });
  });

  it('a row stored under a label before that version existed never shows its text as the accepted one', async () => {
    const p = await adult();
    await h.admin(`insert into wakalah_authorizations (country_id, person_id, signed_by_person_id, scopes, wording_version, consent_method, staff_user_id, valid_from, created_at)
      select $1, $2, $2, '{rent}', 'v1.0', 'signature', $3, '2026-01-01', in_use_from - interval '1 day' from wakalah_wordings where label = 'v1.0'`, [gz, p, workerId]);
    const [row] = (await inGz(h.get(`/api/persons/${p}/wakalah`, viewer)).expect(200)).body;
    expect(row).toMatchObject({ wordingVersion: 'v1.0', active: true, acceptedText: null });
  });

  it('an intake form that shows the earlier text is refused with the draft kept; with the new text it goes through', async () => {
    const form = (wakalahWordingVersion: string) => completeIntake({
      familyType: 'elderly',
      units: [{ key: 'u1', headKey: 'a', members: [named({ key: 'a', nameEn: `Elder ${randomUUID().slice(0, 6)}`, dob: '1940-01-01', gender: 'female', muslim: 'yes', sayyid: 'no', roleInHousehold: 'head' })] }],
      address: { governorate: 'Gaza', area: 'Rimal' }, housing: 'renting', children: [],
      consent: {
        privacyNoticeVersion: 'v1.0', wakalahWordingVersion, wakalahAcknowledged: true, privacyAcknowledged: true,
        perPerson: [{ personKey: 'a', agreed: true, wakalah: { scopes: ['rent'], consentMethod: 'signature' } }],
      },
    }, { country: 'GZ' });
    const { id } = (await inGz(h.post('/api/intake/drafts', intakeOnly, { payload: form('v0.1') })).expect(201)).body as { id: string };
    const submit = () => inGz(h.post(`/api/intake/drafts/${id}/submit`, intakeOnly, {})).set('Idempotency-Key', randomUUID());
    expect((await submit().expect(409)).body).toMatchObject({ error: 'wakalah_wording_changed', params: { current: 'v1.0', sent: 'v0.1' } });
    expect(await h.admin(`select status from intake_submissions where id = $1`, [id])).toEqual([{ status: 'draft' }]);
    await inGz(h.put(`/api/intake/drafts/${id}`, intakeOnly, { payload: form('v1.0') })).expect(200);
    const done = (await submit().expect(201)).body as { householdIds: string[] };
    expect(await h.admin(`select w.wording_version from wakalah_authorizations w join persons p on p.id = w.person_id where p.household_id = any($1)`, [done.householdIds])).toEqual([{ wording_version: 'v1.0' }]);
  });

  it('a wakalah signed offline is checked against the text in use when the person signed', async () => {
    const [v1] = await h.admin<{ at: Date }>(`select in_use_from as at from wakalah_wordings where label = 'v1.0'`);
    const [earlier, later] = [new Date(v1!.at.getTime() - 60_000), new Date(v1!.at.getTime() + 1000)];
    const ctx = { userId: workerId, countryIds: [gz], requestId: randomUUID() };
    const check = (label: string, at: Date) => withTx(ctx, (tx) => requireWordingInUse(tx, label, at));
    await check('v0.1', earlier);
    await check('v1.0', later);
    await expect(check('v0.1', later)).rejects.toMatchObject({ response: { error: 'wakalah_wording_changed', params: { current: 'v1.0', sent: 'v0.1' } } });
    await check('v1.0', earlier); // a phone clock that runs behind: the text in use now always passes
    await expect(check('v9.0', earlier)).rejects.toMatchObject({ response: { error: 'wakalah_wording_changed', params: { current: 'v1.0', sent: 'v9.0' } } });
  });
});
