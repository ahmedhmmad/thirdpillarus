import { nameParts, whole } from '../../../test/named';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { startHarness } from '../../../test/harness';
import { completeApplication, type H } from './public-fixtures';

const ORIGIN = 'http://localhost:5173';
const TOKEN = 'XXXX.DUMMY.TOKEN.XXXX';

/** A phone's visit: its address, its CSRF pair and the draft cookie once one is set. */
interface Visit { ip: string; csrf: string; draft?: string }

/** The answers of a complete application: a mother with two children in Gaza. */
const answers = (over: Record<string, unknown> = {}) => completeApplication({
  lang: 'ar',
  familyType: 'single_mother',
  governorate: 'Gaza City',
  area: 'Al-Rimal',
  housing: 'renting',
  otherParentStatus: 'deceased',
  members: [
    { key: 'm1', nameParts: nameParts('فاطمة أبو حسن'), dob: '1990-03-04', gender: 'female', role: 'head' },
    { key: 'm2', nameParts: nameParts('عمر أبو حسن'), dob: '2015-05-06', gender: 'male', role: 'child', schooling: 'in_school' },
    { key: 'm3', nameParts: nameParts('Salma Abu Hasan'), dob: '2018-07-08', gender: 'female', role: 'child' },
  ],
  phone: '0599 123 456',
  privacyAccepted: true,
  ...over,
});

describe('public application form', () => {
  let h: H;
  let gz: string;
  let ipSeq = 0;
  const freshIp = () => `192.0.2.${(++ipSeq % 250) + 1}`;
  const headers = (v: Visit, o: { origin?: string | null; csrf?: string | null; cookieCsrf?: string } = {}) => {
    const origin = o.origin === undefined ? ORIGIN : o.origin;
    const csrf = o.csrf === undefined ? v.csrf : o.csrf;
    return { ip: v.ip, origin, csrf, cookie: [`bms_csrf=${o.cookieCsrf ?? v.csrf}`, ...(v.draft ? [`bms_draft=${v.draft}`] : [])].join('; ') };
  };
  const call = (method: 'get' | 'post', path: string, v: Visit, body?: object, o: Parameters<typeof headers>[1] = {}) => {
    const x = headers(v, o);
    let r = h.withOrigin(h.http()[method](path)).set('x-bms-client-ip', x.ip).set('Cookie', x.cookie);
    if (x.origin) r = r.set('Origin', x.origin);
    if (x.csrf) r = r.set('x-bms-csrf', x.csrf);
    return body ? r.send(body) : r;
  };
  /** Opens the page: the config answer carries the CSRF value (and sets its cookie). */
  const visit = async (ip = freshIp(), code = 'GZ'): Promise<Visit> => {
    const res = await h.withOrigin(h.http().get(`/api/public/apply/${code}/config`)).set('x-bms-client-ip', ip).expect(200);
    return { ip, csrf: res.body.csrfToken as string };
  };
  const save = async (v: Visit, body: object = answers(), expected = 200) => {
    const res = await call('post', '/api/public/apply/GZ/draft', v, body).expect(expected);
    const cookie = ([] as string[]).concat(res.headers['set-cookie'] ?? []).find((c) => c.startsWith('bms_draft='));
    if (cookie) v.draft = cookie.split(';')[0]!.split('=')[1]!;
    return res;
  };
  const submit = (v: Visit, o: { key?: string; token?: string; medical?: object; wakalah?: string } = {}, h2: Parameters<typeof headers>[1] = {}) =>
    call('post', '/api/public/apply/GZ/submit', v, { submitKey: o.key ?? randomUUID(), turnstileToken: o.token ?? TOKEN, wakalahVersion: o.wakalah ?? 'v0.1', ...(o.medical ? { medical: o.medical } : {}) }, h2);
  const households = async () => (await h.admin<{ n: number }>(`select count(*)::int as n from households where intake_source = 'public_link'`))[0]!.n;

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
  });
  afterAll(() => h?.stop());
  beforeEach(async () => {
    await h.admin(`update countries set settings = settings || '{"applicationsOpen": true, "familyEmailAllowed": false}'::jsonb where id = $1`, [gz]);
  });
  afterEach(() => vi.restoreAllMocks());

  const formVersion = async (version: number, status: string, overrides: object = {}) => {
    if (status === 'published') await h.admin(`update form_versions set status = 'archived' where country_id = $1 and status = 'published'`, [gz]);
    await h.admin(`insert into form_versions (country_id, version, status, overrides, created_by) values ($1, $2, $3, $4, (select id from users where is_system limit 1))`,
      [gz, version, status, JSON.stringify(overrides)]);
  };

  it('public submit stores the draft\'s form_version on the household even if a newer version was published meanwhile', async () => {
    await h.admin(`delete from form_versions where country_id = $1`, [gz]);
    await formVersion(1, 'published', { area: { required: false } });
    const v = await visit();
    await save(v, answers({ area: undefined, formVersion: 1 }));
    await formVersion(2, 'published'); // area required again in version 2
    const res = await submit(v).expect(200);
    const [hh] = await h.admin<{ form_version: number | null }>(`select form_version from households where 'TP-' || upper(substr(replace(id::text, '-', ''), 1, 8)) = $1`, [res.body.reference]);
    expect(hh!.form_version).toBe(1);
    await h.admin(`delete from form_versions where country_id = $1`, [gz]);
  });

  it('resumed draft returns its own version\'s overrides after a newer publish', async () => {
    await h.admin(`delete from form_versions where country_id = $1`, [gz]);
    await formVersion(1, 'published', { area: { labelAr: 'الحي القديم' } });
    const v = await visit();
    // a new application is offered the published version, which the page sends with its first save
    expect((await call('get', '/api/public/apply/GZ/draft', v).expect(200)).body).toEqual({ draft: null, formVersion: 1, overrides: { area: { labelAr: 'الحي القديم' } } });
    await save(v, answers({ formVersion: 1 }));
    const [d] = await h.admin<{ form_version: number | null; payload: { answers: Record<string, unknown> } }>(`select form_version, payload from public_drafts where id = $1`, [v.draft]);
    expect(d!.form_version).toBe(1);
    expect(d!.payload.answers.formVersion).toBeUndefined();
    await formVersion(2, 'published', { area: { labelAr: 'الحي الجديد' } });
    const res = await call('get', '/api/public/apply/GZ/draft', v).expect(200);
    expect(res.body).toMatchObject({ formVersion: 1, overrides: { area: { labelAr: 'الحي القديم' } } });
    await h.admin(`delete from form_versions where country_id = $1`, [gz]);
  });

  it('a draft save with a version this country does not have → 400 form_version_unknown; a draft from before versions has none', async () => {
    await h.admin(`delete from form_versions where country_id = $1`, [gz]);
    const v = await visit();
    const res = await save(v, answers({ formVersion: 3 }), 400);
    expect(res.body).toMatchObject({ code: 'form_version_unknown', message: { en: expect.stringContaining('Reload'), ar: expect.any(String) } });
    const w = await visit();
    await save(w);
    expect((await call('get', '/api/public/apply/GZ/draft', w).expect(200)).body).toMatchObject({ formVersion: null, overrides: {} });
  });

  it('double-tap submit (two requests with one submitKey) makes one household and both get the same reference', async () => {
    const v = await visit();
    await save(v);
    const before = await households();
    const key = randomUUID();
    // a real token verifies once: both taps carry the same one, so the second must be answered from the first's result, not re-verified
    const [a, b] = await Promise.all([submit(v, { key, token: `${TOKEN}#tap-${key}` }), submit(v, { key, token: `${TOKEN}#tap-${key}` })]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(a.body.reference).toMatch(/^TP-[0-9A-F]{8}$/);
    expect(b.body).toEqual(a.body);
    expect(await households()).toBe(before + 1);
    // and a later retry of the same key still answers the same
    expect((await submit(v, { key, token: `${TOKEN}#tap-${key}` })).body).toEqual(a.body);
    expect(await households()).toBe(before + 1);
    // the draft no longer holds the answers
    const [d] = await h.admin<{ payload: unknown; household_ids: string[] }>(`select payload, household_ids from public_drafts where id = $1`, [v.draft]);
    expect(d!.payload).toEqual({});
    expect(d!.household_ids).toHaveLength(1);
  });

  it('submits through the normal intake: pending_review, public_link, the system user, its application review item, people and zakat assessments', async () => {
    const v = await visit();
    await save(v, answers({ members: [{ key: 'm1', nameParts: nameParts('منى خليل'), dob: '1988-01-02', gender: 'female', role: 'head', idNumber: '801234567' }, { key: 'm2', nameParts: nameParts('يوسف'), dob: '2014-02-03', gender: 'male', role: 'child' }] }));
    const res = await submit(v).expect(200);
    const [hh] = await h.admin<{ id: string; status: string; intake_source: string; created_by: string; case_worker_id: string | null; preferred_language: string }>(
      `select id, status, intake_source, created_by, case_worker_id, preferred_language from households where 'TP-' || upper(substr(replace(id::text, '-', ''), 1, 8)) = $1`, [res.body.reference]);
    expect(hh).toMatchObject({ status: 'pending_review', intake_source: 'public_link', created_by: '00000000-0000-0000-0000-00000000b4b0', case_worker_id: null, preferred_language: 'ar' });
    const people = await h.admin<{ role_in_household: string; id_last4: string | null; sealed: boolean; name_ar: string | null }>(
      `select role_in_household, id_last4, id_number_enc is not null as sealed, name_ar from persons where household_id = $1 order by role_in_household`, [hh!.id]);
    expect(people).toEqual([
      { role_in_household: 'child', id_last4: null, sealed: false, name_ar: whole('يوسف') },
      { role_in_household: 'head', id_last4: '4567', sealed: true, name_ar: whole('منى خليل') },
    ]);
    const items = await h.admin<{ kind: string; status: string }>(`select kind, status from review_items where household_id = $1 and kind = 'application'`, [hh!.id]);
    expect(items).toEqual([{ kind: 'application', status: 'open' }]);
    const [n] = await h.admin<{ n: number }>(`select count(*)::int as n from zakat_assessments where person_id in (select id from persons where household_id = $1)`, [hh!.id]);
    expect(n!.n).toBe(2);
  });

  it('the household lands in the review queue with Source "Public link" (the dashboard row reads public_link)', async () => {
    const v = await visit();
    await save(v, answers({ members: [{ key: 'm1', nameParts: nameParts('Queue Applicant'), dob: '1990-01-01', gender: 'female', role: 'head' }, { key: 'm2', nameParts: nameParts('Kid'), dob: '2016-01-01', gender: 'male', role: 'child' }] }));
    await submit(v).expect(200);
    const manager = await h.login(await h.newUser([[gz, 'country_manager']]));
    const res = await h.get(`/api/dashboard/recent?countryIds=${gz}`, manager).set('x-country-id', gz).expect(200);
    const row = (res.body.pendingApplications as Array<{ name: string; source: string; people: number }>).find((r) => r.name === whole('Queue Applicant'));
    expect(row).toMatchObject({ source: 'public_link', people: 2 });
  });

  it.each([['kin', true, 'niece_nephew'], ['nonkin', false, 'not_related']] as const)('a %s caretaker applies: the caretaker is the guardian, the parents are kept, and an unrelated one needs the safeguarding visit', async (familyType, related, relation) => {
    const v = await visit();
    await save(v, answers({
      familyType, otherParentStatus: undefined,
      members: [{ key: 'm1', nameParts: nameParts('هدى سالم'), dob: '1988-01-02', gender: 'female', role: 'head' }, { key: 'm2', nameParts: nameParts('يوسف'), dob: '2014-02-03', gender: 'male', role: 'child', relation }],
    }));
    const res = await submit(v).expect(200);
    const [hh] = await h.admin<{ id: string; family_type: string; status: string }>(`select id, family_type, status from households where 'TP-' || upper(substr(replace(id::text, '-', ''), 1, 8)) = $1`, [res.body.reference]);
    expect(hh).toMatchObject({ family_type: familyType, status: 'pending_review' });
    const rels = await h.admin<{ relation: string; named: boolean; status: string | null; related: boolean | null }>(
      `select r.relation, r.related_person_id is not null as named, r.status, (r.details ->> 'related')::boolean as related from person_relations r join persons p on p.id = r.person_id where p.household_id = $1 order by r.relation`, [hh!.id]);
    expect(rels).toEqual([
      { relation: 'father', named: false, status: 'missing', related: null }, { relation: 'guardian', named: true, status: null, related }, { relation: 'mother', named: false, status: 'deceased', related: null },
    ]);
    const visits = await h.admin(`select 1 from review_items where household_id = $1 and kind = 'safeguarding_visit' and status = 'open'`, [hh!.id]);
    expect(visits).toHaveLength(related ? 0 : 1);
  });

  it('submit after the draft expired gives 410 draft_expired with the bilingual message; no household', async () => {
    const v = await visit();
    await save(v);
    await h.admin(`update public_drafts set last_saved_at = now() - interval '8 days' where id = $1`, [v.draft]);
    const before = await households();
    const res = await submit(v).expect(410);
    expect(res.body).toMatchObject({ code: 'draft_expired', message: { en: 'Your saved answers expired after 7 days. Please start again.', ar: expect.stringContaining('7') } });
    expect(await households()).toBe(before);
    // resuming says the same, and the cookie is cleared
    const resume = await call('get', '/api/public/apply/GZ/draft', v).expect(410);
    expect(([] as string[]).concat(resume.headers['set-cookie'] ?? []).join(' ')).toMatch(/bms_draft=;.*Max-Age=0/);
    // a save on an expired draft says so too (it does not silently start another)
    await save(v, answers(), 410);
  });

  it('a submit with no draft cookie at all is the same 410 (the cookie ran out with the draft)', async () => {
    const v = await visit();
    const res = await submit(v).expect(410);
    expect(res.body.code).toBe('draft_expired');
  });

  it('a draft deleted by the expiry job: the page gets draft_expired on submit and a fresh start on save', async () => {
    const v = await visit();
    await save(v);
    await h.admin(`delete from public_drafts where id = $1`, [v.draft]);
    await submit(v).expect(410);
    const again = await save(v);
    expect(v.draft).toBeDefined();
    expect(again.body.saved).toBe(true);
  });

  it('Review Focus 1: 20 drafts from one shared IP all submit (each with its own cookie)', async () => {
    const ip = '203.0.113.200';
    const before = await households();
    const visits = await Promise.all(Array.from({ length: 20 }, () => visit(ip)));
    for (let i = 0; i < visits.length; i += 5) {
      await Promise.all(visits.slice(i, i + 5).map((v, j) => save(v, answers({ members: [{ key: 'm1', nameParts: nameParts(`Shared ${i + j}`), dob: '1990-01-01', gender: 'female', role: 'head' }, { key: 'm2', nameParts: nameParts('Kid'), dob: '2016-01-01', gender: 'male', role: 'child' }] }))));
    }
    expect(new Set(visits.map((v) => v.draft)).size).toBe(20);
    const statuses: number[] = [];
    for (let i = 0; i < visits.length; i += 5) statuses.push(...(await Promise.all(visits.slice(i, i + 5).map(async (v) => (await submit(v)).status))));
    expect(statuses).toEqual(Array(20).fill(200));
    expect(await households()).toBe(before + 20);
  }, 120_000);

  it('Turnstile failure gives 403 human_check_failed and no household; the draft stays usable', async () => {
    const v = await visit();
    await save(v);
    const before = await households();
    const spy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const res = await submit(v, { token: 'not-a-token' }).expect(403);
    expect(res.body).toMatchObject({ code: 'human_check_failed', message: { en: expect.any(String), ar: expect.any(String) } });
    expect(spy.mock.calls.map((c) => String(c[0]))).toContain(JSON.stringify({ metric: 'PublicRefusals', reason: 'human_check_failed' }));
    expect(await households()).toBe(before);
    await submit(v).expect(200);
    expect(await households()).toBe(before + 1);
  });

  it('a single-use token is not spent by a submit that fails for another reason, and those failures do not count against the address', async () => {
    const v = await visit();
    await save(v, { lang: 'en', familyType: 'single_mother', members: [{ key: 'm1', nameParts: nameParts('Half'), role: 'head' }] });
    const token = `${TOKEN}#once-${randomUUID()}`;
    const before = await households();
    for (let i = 0; i < 32; i += 1) await submit(v, { token }).expect(422); // more than the 30 an hour that human-check failures may make
    await save(v, answers());
    await submit(v, { token }).expect(200); // the same token still works: it was never presented to Cloudflare
    expect(await households()).toBe(before + 1);
    // and it is spent now
    const w = await visit(v.ip);
    await save(w, answers());
    const reuse = await submit(w, { token }).expect(403);
    expect(reuse.body.code).toBe('human_check_failed');
  });

  it('an unavailable human check refuses with its own message, creates nothing and counts nothing', async () => {
    const v = await visit();
    await save(v);
    const before = await households();
    const spy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    for (let i = 0; i < 32; i += 1) {
      const res = await submit(v, { token: `${TOKEN}#unavailable` }).expect(503);
      expect(res.body).toMatchObject({ code: 'human_check_unavailable', message: { en: 'Applications cannot be sent right now. Please try again later.', ar: expect.any(String) } });
    }
    expect(spy.mock.calls.map((c) => String(c[0]))).toContain(JSON.stringify({ metric: 'PublicRefusals', reason: 'human_check_unavailable' }));
    expect(await households()).toBe(before);
    await submit(v).expect(200); // and the address is not slowed
  });

  it('missing or wrong Origin or CSRF gives 403 on submit and on draft saves; no household', async () => {
    const v = await visit();
    await save(v);
    const before = await households();
    const cases: Array<[string, Parameters<typeof headers>[1], string]> = [
      ['no Origin', { origin: null }, 'bad_origin'],
      ['another Origin', { origin: 'https://evil.example' }, 'bad_origin'],
      ['an Origin with a path-like suffix', { origin: `${ORIGIN}.evil.example` }, 'bad_origin'],
      ['no CSRF header', { csrf: null }, 'csrf_invalid'],
      ['a wrong CSRF header', { csrf: 'x'.repeat(43) }, 'csrf_invalid'],
      ['a CSRF header that does not match the cookie', { cookieCsrf: 'y'.repeat(43) }, 'csrf_invalid'],
      ['a short CSRF value on both sides', { csrf: 'abc', cookieCsrf: 'abc' }, 'csrf_invalid'],
    ];
    for (const [label, o, code] of cases) {
      const s = await submit(v, {}, o);
      expect([label, s.status, s.body.code]).toEqual([label, 403, code]);
      const d = await call('post', '/api/public/apply/GZ/draft', v, answers(), o);
      expect([label, d.status, d.body.code]).toEqual([label, 403, code]);
    }
    expect(await households()).toBe(before);
    // a staff-style bms_csrf cookie on another path does not matter: any bms_csrf cookie equal to the header passes
    const both = await h.withOrigin(h.http().post('/api/public/apply/GZ/draft')).set('x-bms-client-ip', v.ip).set('Origin', ORIGIN)
      .set('Cookie', `bms_csrf=${'s'.repeat(43)}; bms_csrf=${v.csrf}; bms_draft=${v.draft}`).set('x-bms-csrf', v.csrf).send(answers());
    expect(both.status).toBe(200);
  });

  it('applicationsOpen false: the config shows the paused message and draft saves and submits are refused 409 applications_closed', async () => {
    const v = await visit();
    await save(v);
    await h.admin(`update countries set settings = settings || '{"applicationsOpen": false, "applicationsPausedMessage": {"ar": "متوقف حتى الشهر القادم", "en": "Paused until next month"}}'::jsonb where id = $1`, [gz]);
    const cfg = await h.withOrigin(h.http().get('/api/public/apply/GZ/config')).set('x-bms-client-ip', freshIp()).expect(200);
    expect(cfg.body).toMatchObject({ applicationsOpen: false, pausedMessage: { en: 'Paused until next month', ar: 'متوقف حتى الشهر القادم' } });
    const before = await households();
    const s = await submit(v).expect(409);
    expect(s.body).toMatchObject({ code: 'applications_closed', message: { en: 'Paused until next month' } });
    await call('post', '/api/public/apply/GZ/draft', v, answers()).expect(409);
    expect(await households()).toBe(before);
    // with no message written the standard text is used
    await h.admin(`update countries set settings = settings || '{"applicationsPausedMessage": {"ar": "", "en": ""}}'::jsonb where id = $1`, [gz]);
    const plain = await h.withOrigin(h.http().get('/api/public/apply/GZ/config')).set('x-bms-client-ip', freshIp()).expect(200);
    expect(plain.body.pausedMessage.en).toMatch(/paused/i);
  });

  it('a locked country: the config says closed in the same neutral words, and draft saves and submits are refused 409 applications_closed', async () => {
    await h.admin(`update countries set settings = settings - 'applicationsPausedMessage' where id = $1`, [gz]);
    const config = () => h.withOrigin(h.http().get('/api/public/apply/GZ/config')).set('x-bms-client-ip', freshIp()).expect(200);
    const v = await visit();
    await save(v);
    const done = await visit();
    await save(done);
    const key = randomUUID();
    const sent = await submit(done, { key }).expect(200);
    // the setting is open: the lock alone closes the page
    expect((await config()).body.applicationsOpen).toBe(true);
    const before = await households();
    await h.admin(`update countries set locked_at = now() where id = $1`, [gz]);
    try {
      const cfg = { ...(await config()).body, csrfToken: null }; // the token is random text
      expect(cfg.applicationsOpen).toBe(false);
      expect(cfg.pausedMessage.en).toMatch(/paused/i);
      expect(JSON.stringify(cfg)).not.toMatch(/lock|مقفل/i);
      for (const r of [await save(await visit(), answers(), 409), await save(v, answers(), 409), await submit(v).expect(409)]) {
        expect(r.body).toMatchObject({ code: 'applications_closed' });
        expect(JSON.stringify(r.body)).not.toMatch(/lock|مقفل/i);
      }
      // an application already sent still answers its reference
      expect((await submit(done, { key }).expect(200)).body.reference).toBe(sent.body.reference);
      expect(await households()).toBe(before);
      await h.admin(`update countries set locked_at = null where id = $1`, [gz]);
      await submit(v).expect(200);
      expect(await households()).toBe(before + 1);
    } finally {
      await h.admin(`update countries set locked_at = null where id = $1`, [gz]);
    }
  });

  it('ID numbers in the draft are sealed at rest: the raw value is absent from public_drafts.payload', async () => {
    const v = await visit();
    const plain = '801234567';
    await save(v, answers({ members: [{ key: 'm1', nameParts: nameParts('Sealed Head'), dob: '1990-01-01', gender: 'female', role: 'head', idNumber: plain }, { key: 'm2', nameParts: nameParts('Kid'), dob: '2016-01-01', gender: 'male', role: 'child' }] }));
    const [row] = await h.admin<{ text: string; payload: { answers: { members: Array<Record<string, unknown>> }; _ids: Record<string, { enc: string; last4: string; hmac: string; personId: string }> } }>(
      `select payload::text as text, payload from public_drafts where id = $1`, [v.draft]);
    expect(row!.text).not.toContain(plain);
    expect(row!.text).not.toContain('idNumber');
    expect(row!.payload._ids.m1).toMatchObject({ last4: '4567', enc: expect.any(String), hmac: expect.any(String) });
    expect(row!.payload.answers.members[0]).toMatchObject({ idLast4: '4567' });
    // resuming shows the last four, never the number
    const resume = await call('get', '/api/public/apply/GZ/draft', v).expect(200);
    expect(JSON.stringify(resume.body)).not.toContain(plain);
    expect(resume.body.draft.members[0]).toMatchObject({ nameParts: nameParts('Sealed Head'), idLast4: '4567' });
    // a later save that leaves the field out keeps the sealed number; an empty string clears it
    const keep = answers({ members: [{ key: 'm1', nameParts: nameParts('Sealed Head'), dob: '1990-01-01', gender: 'female', role: 'head' }, { key: 'm2', nameParts: nameParts('Kid'), dob: '2016-01-01', gender: 'male', role: 'child' }] });
    await save(v, keep);
    const [kept] = await h.admin<{ payload: { _ids: Record<string, unknown> } }>(`select payload from public_drafts where id = $1`, [v.draft]);
    expect(Object.keys(kept!.payload._ids)).toEqual(['m1']);
    await save(v, answers({ members: [{ key: 'm1', nameParts: nameParts('Sealed Head'), dob: '1990-01-01', gender: 'female', role: 'head', idNumber: '' }, { key: 'm2', nameParts: nameParts('Kid'), dob: '2016-01-01', gender: 'male', role: 'child' }] }));
    const [cleared] = await h.admin<{ payload: { _ids: Record<string, unknown> } }>(`select payload from public_drafts where id = $1`, [v.draft]);
    expect(cleared!.payload._ids).toEqual({});
    // a number that cannot be one is refused with the member named
    const bad = await save(v, answers({ members: [{ key: 'm1', nameParts: nameParts('X'), dob: '1990-01-01', gender: 'female', role: 'head', idNumber: '12' }] }), 422);
    expect(bad.body).toMatchObject({ code: 'invalid_id_number', memberKey: 'm1' });
  });

  it('the draft cookie is HttpOnly, Secure, SameSite=Strict on /api/public; the CSRF cookie is Secure, Strict on /api/public; every answer is no-store', async () => {
    const ip = freshIp();
    const cfg = await h.withOrigin(h.http().get('/api/public/apply/GZ/config')).set('x-bms-client-ip', ip).expect(200);
    const csrfCookie = ([] as string[]).concat(cfg.headers['set-cookie'] ?? []).find((c) => c.startsWith('bms_csrf='))!;
    expect(csrfCookie).toMatch(/Path=\/api\/public/);
    expect(csrfCookie).toMatch(/HttpOnly/);
    expect(csrfCookie).toMatch(/Secure/);
    expect(csrfCookie).toMatch(/SameSite=Strict/);
    expect(csrfCookie).toContain(cfg.body.csrfToken);
    expect(cfg.headers['cache-control']).toBe('no-store');
    expect(cfg.headers['x-robots-tag']).toMatch(/noindex/);
    const v: Visit = { ip, csrf: cfg.body.csrfToken };
    const res = await save(v);
    const cookie = ([] as string[]).concat(res.headers['set-cookie'] ?? []).find((c) => c.startsWith('bms_draft='))!;
    expect(cookie).toMatch(/^bms_draft=[0-9a-f-]{36}; Path=\/api\/public; HttpOnly; Secure; SameSite=Strict; Max-Age=604800$/);
    expect(res.headers['cache-control']).toBe('no-store');
    // a second visit of the same browser keeps its CSRF value
    const again = await h.withOrigin(h.http().get('/api/public/apply/GZ/config')).set('x-bms-client-ip', ip).set('Cookie', `bms_csrf=${v.csrf}`).expect(200);
    expect(again.body.csrfToken).toBe(v.csrf);
  });

  it('config: country, languages, the human-check site key and the consent wording with its version', async () => {
    await h.admin(`update messaging_config set turnstile_site_key = '0x4AAA-site-key' where id = 1`);
    const res = await h.withOrigin(h.http().get('/api/public/apply/gz/config')).set('x-bms-client-ip', freshIp()).expect(200);
    expect(res.body).toMatchObject({
      country: { code: 'GZ', nameEn: 'Gaza', nameAr: 'غزة', phoneCode: '+970', currency: 'ILS' },
      languages: ['ar', 'en'],
      applicationsOpen: true,
      turnstileSiteKey: '0x4AAA-site-key',
      familyEmailAllowed: false,
      wakalah: { version: 'v0.1', en: expect.stringContaining('wakil'), ar: expect.any(String) },
      consent: { version: '2026-12-v1', whatsapp: { en: expect.any(String), ar: expect.any(String) }, sms: expect.anything(), email: expect.anything(), privacy: expect.anything() },
    });
    await h.withOrigin(h.http().get('/api/public/apply/ZZ/config')).set('x-bms-client-ip', freshIp()).expect(404);
    await h.withOrigin(h.http().get('/api/public/apply/not-a-code/config')).set('x-bms-client-ip', freshIp()).expect(404);
  });

  describe('consent', () => {
    const events = async (reference: string) => h.admin<{ channels: string[]; purposes: string[]; source: string; wording_version: string; email: string | null; status: string }>(
      `select c.channels, c.purposes, c.source, c.wording_version, c.email::text as email, c.status
         from messaging_consents c join persons p on p.id = c.person_id
        where 'TP-' || upper(substr(replace(p.household_id::text, '-', ''), 1, 8)) = $1 order by c.id`, [reference]);

    it('unticked messaging boxes write no consent events', async () => {
      const v = await visit();
      await save(v, answers({ whatsapp: false, sms: false, emailOptIn: false }));
      const res = await submit(v).expect(200);
      expect(await events(res.body.reference)).toEqual([]);
    });

    it('ticked WhatsApp and SMS write one public_form event on the head’s phone naming the wording version; nothing else', async () => {
      const v = await visit();
      await save(v, answers({ whatsapp: true, sms: true }));
      const res = await submit(v).expect(200);
      const ev = await events(res.body.reference);
      expect(ev).toHaveLength(1);
      expect(ev[0]).toMatchObject({ source: 'public_form', status: 'granted', wording_version: '2026-12-v1', channels: expect.arrayContaining(['whatsapp', 'sms']) });
      expect(ev[0]!.channels).toHaveLength(2);
      expect(ev[0]!.purposes).not.toContain('invitation');
    });

    const received = (reference: string) => h.admin<{ status: string; idempotency_key: string; person_id: string }>(
      `select o.status, o.idempotency_key, o.person_id from outbox_messages o join households hh on hh.id = o.household_id
        where 'TP-' || upper(substr(replace(hh.id::text, '-', ''), 1, 8)) = $1 and o.purpose = 'application_received'`, [reference]);

    it('"application received" is queued once for the head after submit when the WhatsApp or SMS box is ticked, and not otherwise', async () => {
      const none = await visit();
      await save(none, answers({ whatsapp: false, sms: false }));
      expect(await received((await submit(none).expect(200)).body.reference)).toEqual([]);
      const v = await visit();
      await save(v, answers({ whatsapp: true }));
      const res = await submit(v).expect(200);
      const rows = await received(res.body.reference);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.idempotency_key).toMatch(/^application_received:/);
    });

    it('only WhatsApp ticked: only WhatsApp is granted', async () => {
      const v = await visit();
      await save(v, answers({ whatsapp: true }));
      const res = await submit(v).expect(200);
      expect((await events(res.body.reference)).map((e) => e.channels)).toEqual([['whatsapp']]);
    });

    it('the email box counts only where the country allows family email, and writes one event on that address', async () => {
      const v = await visit();
      await save(v, answers({ email: 'family@example.org', emailOptIn: true }));
      const closed = await submit(v).expect(200);
      expect(await events(closed.body.reference)).toEqual([]); // GZ does not allow it
      await h.admin(`update countries set settings = settings || '{"familyEmailAllowed": true}'::jsonb where id = $1`, [gz]);
      const w = await visit();
      await save(w, answers({ email: 'family@example.org', emailOptIn: true }));
      const ok = await submit(w).expect(200);
      expect(await events(ok.body.reference)).toMatchObject([{ channels: ['email'], email: 'family@example.org', source: 'public_form' }]);
      const w2 = await visit();
      await save(w2, answers({ email: 'family@example.org', emailOptIn: false }));
      expect(await events((await submit(w2).expect(200)).body.reference)).toEqual([]);
    });
  });

  describe('what the family can get wrong', () => {
    it('an incomplete application is 422 application_incomplete naming the fields; no household', async () => {
      const v = await visit();
      await save(v, { lang: 'en', familyType: 'single_mother', members: [{ key: 'm1', nameParts: nameParts('Half Done'), role: 'head' }] });
      const before = await households();
      const res = await submit(v).expect(422);
      expect(res.body).toMatchObject({ code: 'application_incomplete', message: { en: expect.any(String), ar: expect.any(String) } });
      expect(res.body.fields).toEqual(expect.arrayContaining(['governorate', 'area', 'housing', 'otherParentStatus', 'members', 'members.0.dob', 'members.0.idNumber', 'members.0.hasWealth', 'phone', 'privacyAccepted',
        'answers.family.adultsInHome', 'answers.family.medicalNeed', 'documents.m1.photo', 'documents.m1.idDocument']));
      expect(res.body.problems).toContainEqual({ field: 'privacyAccepted', code: 'mustAccept' });
      expect(await households()).toBe(before);
    });

    it('answers the staff rules refuse (a child older than the mother) are 422 application_invalid naming the field', async () => {
      const v = await visit();
      await save(v, answers({ members: [{ key: 'm1', nameParts: nameParts('Young Head'), dob: '1990-01-01', gender: 'female', role: 'head' }, { key: 'm2', nameParts: nameParts('Kid'), dob: '1985-01-01', gender: 'male', role: 'child' }] }));
      const res = await submit(v).expect(422);
      expect(res.body).toMatchObject({ code: 'application_invalid' });
      expect(res.body.fields).toEqual(['members.1.dob']);
    });

    it('a phone number that is not valid in the country is named as phone', async () => {
      const v = await visit();
      await save(v, answers({ phone: 'abc' }));
      const res = await submit(v).expect(422);
      expect(res.body.fields).toContain('phone');
    });

    it('the same family applying twice makes two households, and the second family sees the same confirmation (no duplicate leak)', async () => {
      const members = [{ key: 'm1', nameParts: nameParts('Twice Applicant'), dob: '1990-01-01', gender: 'female', role: 'head', idNumber: '900111222' }, { key: 'm2', nameParts: nameParts('Kid'), dob: '2016-01-01', gender: 'male', role: 'child' }];
      const a = await visit();
      await save(a, answers({ members }));
      const first = await submit(a).expect(200);
      const b = await visit();
      await save(b, answers({ members }));
      const second = await submit(b).expect(200);
      expect(Object.keys(second.body).sort()).toEqual(Object.keys(first.body).sort());
      expect(second.body.reference).not.toBe(first.body.reference);
    });

    it('the reviewer sees that a public application matches a registered family', async () => {
      const members = [{ key: 'm1', nameParts: nameParts('Reviewer Match'), dob: '1991-02-03', gender: 'female', role: 'head', idNumber: '900111222' }, { key: 'm2', nameParts: nameParts('Kid Match'), dob: '2016-02-03', gender: 'male', role: 'child' }];
      const send = async () => {
        const v = await visit();
        await save(v, answers({ members, phone: '0599 765 432' }));
        const res = await submit(v).expect(200);
        const [item] = await h.admin<{ id: string; household_id: string }>(`select id, household_id from review_items where kind = 'application' order by created_at desc, id limit 1`);
        return { keys: Object.keys(res.body).sort(), ...item! };
      };
      const first = await send();
      const second = await send();
      expect(second.household_id).not.toBe(first.household_id);
      expect(second.keys).toEqual(first.keys);
      const manager = await h.login(await h.newUser([[gz, 'country_manager']]));
      const res = await h.get(`/api/review/${second.id}/duplicates`, manager).set('x-country-id', gz).expect(200);
      const hits = (res.body.items as Array<Record<string, unknown>>).filter((x) => x.householdId === first.household_id);
      expect(new Set(hits.map((x) => x.matchedOn))).toEqual(new Set(['id', 'phone', 'name_dob']));
      expect(hits[0]).toMatchObject({ countryId: gz, refCode: null, status: 'pending_review', personName: whole('Reviewer Match') });
      for (const x of res.body.items) expect(Object.keys(x).sort()).toEqual(['countryId', 'householdId', 'matchedOn', 'personName', 'refCode', 'status']);
      expect(JSON.stringify(res.body)).not.toContain('900111222');
      expect((res.body.items as Array<{ householdId: string }>).some((x) => x.householdId === second.household_id)).toBe(false);
    });

    it('unknown draft fields, too many members and an oversize draft are refused; nothing unbounded is stored', async () => {
      const v = await visit();
      await save(v, { ...answers(), isAdmin: true }, 422);
      await save(v, { ...answers(), members: Array.from({ length: 21 }, (_, i) => ({ key: `k${i}` })) }, 422);
      await save(v, { ...answers(), details: 'x'.repeat(501) }, 422);
    });

    it('a submit key that is not a UUID is 422', async () => {
      const v = await visit();
      await save(v);
      await call('post', '/api/public/apply/GZ/submit', v, { submitKey: 'again', turnstileToken: TOKEN, wakalahVersion: 'v0.1' }).expect(422);
    });

    it('a second submit with another key for an application that was already sent is 409', async () => {
      const v = await visit();
      await save(v);
      await submit(v).expect(200);
      // the response cleared the cookie, as a browser would: a client that kept it still cannot make a second household from it
      const res = await submit(v).expect(409);
      expect(res.body.code).toBe('already_submitted');
    });
  });

  describe('the wakalah wording and the medical answers', () => {
    const familyOf = async (reference: string) => (await h.admin<{ id: string }>(`select id from households where 'TP-' || upper(substr(replace(id::text, '-', ''), 1, 8)) = $1`, [reference]))[0]!.id;

    it('a submit that shows another wording than the one in use is 409 with the text in use; nothing is made', async () => {
      const v = await visit();
      await save(v);
      const before = await households();
      const res = await submit(v, { wakalah: 'v0.0' }).expect(409);
      expect(res.body).toMatchObject({ code: 'wakalah_wording_changed', message: { en: expect.stringContaining('Read the new text'), ar: expect.any(String) }, wakalah: { version: 'v0.1', en: expect.any(String), ar: expect.any(String) } });
      expect(await households()).toBe(before);
      await submit(v).expect(200);
    });

    it('records the version the family accepted, and that staff still take the wakalah of each person', async () => {
      const v = await visit();
      await save(v);
      const hh = await familyOf((await submit(v).expect(200)).body.reference);
      const [s] = await h.admin<{ consent: Record<string, unknown> }>(`select payload -> 'consent' as consent from intake_submissions where $1::uuid = any (household_ids)`, [hh]);
      expect(s!.consent).toMatchObject({ wakalahWordingVersion: 'v0.1', wakalahAcknowledged: true, wakalahDeferred: true });
    });

    it('medical answers go straight to the medical records: not into the draft, not into the submission', async () => {
      const v = await visit();
      const sick = answers();
      (sick.answers as { family: Record<string, string> }).family.medicalNeed = 'yes';
      await save(v, { ...sick, medical: { persons: [] } }, 422);
      await save(v, sick);
      expect((await submit(v).expect(422)).body).toMatchObject({ code: 'application_incomplete', fields: ['medical'] });
      const medical = { persons: [{ personKey: 'm2', condition: 'Asthma-e2e', answers: { conditions: ['chronic'], treatment: 'yes', doctor: 'Dr Test' } }] };
      const hh = await familyOf((await submit(v, { medical }).expect(200)).body.reference);
      const rows = await h.admin<{ diagnosis: string; conditions: string[]; treatment: string }>(`select m.diagnosis, m.conditions, m.treatment from medical_needs m join persons p on p.id = m.person_id where p.household_id = $1`, [hh]);
      expect(rows).toEqual([{ diagnosis: 'Asthma-e2e', conditions: ['chronic'], treatment: 'yes' }]);
      const [kept] = await h.admin<{ n: number }>(`select (select count(*) from intake_submissions where payload::text like '%Asthma-e2e%')::int + (select count(*) from public_drafts where payload::text like '%Asthma-e2e%')::int as n`);
      expect(kept!.n).toBe(0);
    });

    it('the email is kept for the approval email even when the email box is not ticked, and only where family email is allowed', async () => {
      const send = async () => {
        const v = await visit();
        await save(v, answers({ email: 'approval@example.org', emailOptIn: false }));
        const hh = await familyOf((await submit(v).expect(200)).body.reference);
        return (await h.admin<{ email: string | null }>(`select details ->> 'email' as email from persons where household_id = $1 and role_in_household = 'head'`, [hh]))[0]!.email;
      };
      expect(await send()).toBeNull();
      await h.admin(`update countries set settings = settings || '{"familyEmailAllowed": true}'::jsonb where id = $1`, [gz]);
      expect(await send()).toBe('approval@example.org');
    });
  });

  describe('the files of an application', () => {
    const PNG = Buffer.from('not really a picture');
    const withFiles = (...files: Array<[string, string]>) => {
      const a = answers({ housing: 'damaged' }) as { documents: Array<{ personKey: string; question: string; state: string; reason?: string }> };
      a.documents = [...a.documents.filter((d) => !files.some(([k, q]) => d.personKey === k && d.question === q)), ...files.map(([personKey, question]) => ({ personKey, question, state: 'file' }))];
      return a;
    };
    /** Sends an application that promises files; the visit keeps its cookie and submit key. */
    const sent = async (...files: Array<[string, string]>) => {
      const v = await visit();
      await save(v, withFiles(...files));
      const key = randomUUID();
      const res = await submit(v, { key }).expect(200);
      return { v, key, res };
    };
    const ask = (v: Visit, body: object) => call('post', '/api/public/apply/GZ/upload', v, { contentType: 'image/png', size: PNG.length, ...body });
    const confirm = (v: Visit, body: object) => call('post', '/api/public/apply/GZ/upload/confirm', v, body);
    const put = (uploadUrl: string, body = PNG) => h.files.put(decodeURIComponent(uploadUrl.replace('memory://put/', '').split('?')[0]!), body, 'image/png');
    const status = async (id: string) => (await h.admin<{ status: string }>(`select status from documents where id = $1`, [id]))[0]!.status;

    it('the submit names the files to send and keeps the cookie for two hours; each file fills its slot; the last one clears the cookie', async () => {
      const { v, key, res } = await sent(['m1', 'photo'], ['m2', 'birthCertificate']);
      expect(res.body.uploads).toEqual(expect.arrayContaining([{ personKey: 'm1', question: 'photo' }, { personKey: 'm2', question: 'birthCertificate' }]));
      expect(res.body.uploads).toHaveLength(2);
      expect(JSON.stringify(res.body)).not.toMatch(/personId|documentTypeId|documentId/);
      expect(String(res.headers['set-cookie'])).toMatch(/bms_draft=[0-9a-f-]{36};.*Max-Age=7200/);
      expect((await submit(v, { key }).expect(200)).body).toEqual(res.body); // a repeated submit names them too
      const a = (await ask(v, { submitKey: key, personKey: 'm1', question: 'photo' }).expect(200)).body as { documentId: string; uploadUrl: string };
      expect((await confirm(v, { submitKey: key, documentId: a.documentId }).expect(409)).body).toMatchObject({ code: 'upload_not_arrived', message: { en: expect.any(String), ar: expect.any(String) } });
      put(a.uploadUrl);
      await confirm(v, { submitKey: key, documentId: a.documentId }).expect(200);
      expect(await status(a.documentId)).toBe('uploaded');
      expect((await ask(v, { submitKey: key, personKey: 'm1', question: 'photo' }).expect(409)).body.code).toBe('upload_complete');
      const b = (await ask(v, { submitKey: key, personKey: 'm2', question: 'birthCertificate' }).expect(200)).body as { documentId: string; uploadUrl: string };
      put(b.uploadUrl);
      const last = await confirm(v, { submitKey: key, documentId: b.documentId, last: true }).expect(200);
      expect(String(last.headers['set-cookie'])).toMatch(/bms_draft=;.*Max-Age=0/);
    });

    it('several photos of the damage, up to five; an application without files clears the cookie at once', async () => {
      const { v, key } = await sent(['m1', 'damagePhotos']);
      const ids = new Set<string>();
      for (let i = 0; i < 5; i += 1) {
        const a = (await ask(v, { submitKey: key, personKey: 'm1', question: 'damagePhotos' }).expect(200)).body as { documentId: string; uploadUrl: string };
        put(a.uploadUrl);
        await confirm(v, { submitKey: key, documentId: a.documentId }).expect(200);
        ids.add(a.documentId);
      }
      expect(ids.size).toBe(5);
      await ask(v, { submitKey: key, personKey: 'm1', question: 'damagePhotos' }).expect(409);
      const none = await visit();
      await save(none);
      const res = await submit(none).expect(200);
      expect(res.body.uploads).toEqual([]);
      expect(String(res.headers['set-cookie'])).toMatch(/Max-Age=0/);
    });

    it('nothing else can be written: not another question or person, another key or browser, another kind of file, or after two hours', async () => {
      const { v, key } = await sent(['m1', 'photo']);
      const other = await sent(['m1', 'photo']);
      const good = { submitKey: key, personKey: 'm1', question: 'photo' };
      expect((await ask(v, { ...good, question: 'idDocument' }).expect(404)).body.code).toBe('upload_not_expected');
      await ask(v, { ...good, personKey: 'm2' }).expect(404);
      expect((await ask(v, { ...good, submitKey: randomUUID() }).expect(410)).body.code).toBe('upload_closed');
      await ask({ ...v, draft: other.v.draft! }, good).expect(410);
      const noCookie = { ...v };
      delete noCookie.draft;
      await ask(noCookie, good).expect(410);
      await ask(v, { ...good, contentType: 'text/html' }).expect(422);
      await ask(v, { ...good, size: 11 * 1024 * 1024 }).expect(422);
      await ask(v, { ...good, documentTypeId: randomUUID() }).expect(422);
      for (const o of [{ origin: 'https://evil.example' }, { csrf: null }]) await call('post', '/api/public/apply/GZ/upload', v, { ...good, contentType: 'image/png', size: 5 }, o).expect(403);
      const theirs = (await ask(other.v, { submitKey: other.key, personKey: 'm1', question: 'photo' }).expect(200)).body as { documentId: string };
      await confirm(v, { submitKey: key, documentId: theirs.documentId }).expect(404);
      await h.admin(`update public_drafts set submitted_at = now() - interval '121 minutes' where id = $1`, [v.draft]);
      expect((await ask(v, good).expect(410)).body.message.en).toContain('Your application was sent');
      await confirm(v, { submitKey: key }).expect(410);
    });

    it('opening the page again after sending starts a new application', async () => {
      const { v } = await sent(['m1', 'photo']);
      const res = await call('get', '/api/public/apply/GZ/draft', v).expect(200);
      expect(res.body.draft).toBeNull();
      expect(String(res.headers['set-cookie'])).toMatch(/bms_draft=;/);
    });
  });

  describe('limits (design 12.9)', () => {
    it('a draft saved more than 60 times in a minute is slowed (per draft), with Retry-After and the bilingual message', async () => {
      const v = await visit();
      await save(v);
      let last = 200;
      let body: { code?: string; message?: { en?: string } } = {};
      let retry = '';
      for (let i = 0; i < 62 && last === 200; i += 1) {
        const r = await call('post', '/api/public/apply/GZ/draft', v, answers());
        last = r.status;
        body = r.body;
        retry = String(r.headers['retry-after'] ?? '');
      }
      expect(last).toBe(429);
      expect(body).toMatchObject({ code: 'too_many_requests', message: { en: expect.stringContaining('Too many') } });
      expect(Number(retry)).toBeGreaterThan(0);
      // another phone on the same address is not affected
      const other = await visit(v.ip);
      await save(other);
    }, 120_000);
  });

  it('no address, token, name or ID number reaches a log line', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const v = await visit('198.51.100.99');
    await save(v, answers({ members: [{ key: 'm1', nameParts: nameParts('Logged Applicant'), dob: '1990-01-01', gender: 'female', role: 'head', idNumber: '700555444' }, { key: 'm2', nameParts: nameParts('Kid'), dob: '2016-01-01', gender: 'male', role: 'child' }] }));
    await submit(v, { token: 'wrong' }, {}).expect(403);
    await submit(v, {}, { origin: 'https://evil.example' }).expect(403);
    const logged = spy.mock.calls.map((c) => String(c[0])).join('\n');
    for (const secret of ['198.51.100.99', 'Applicant', '700555444', v.csrf, v.draft!, 'wrong']) expect(logged).not.toContain(secret);
  });
});
