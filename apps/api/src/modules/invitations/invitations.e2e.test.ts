import { nameParts } from '../../../test/named';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startHarness } from '../../../test/harness';
import { INVITATION_WORDING_VERSION } from '@bms/shared';
import { completeApplication } from '../public/public-fixtures';

type H = Awaited<ReturnType<typeof startHarness>>;
type Session = Awaited<ReturnType<H['login']>>;

const ORIGIN = 'http://localhost:5173';
const TOKEN = 'XXXX.DUMMY.TOKEN.XXXX';

/** The family's phone: its address and the cookies it holds. */
interface Visit { ip: string; csrf: string; draft?: string }

const answers = (phone: string, over: Record<string, unknown> = {}) => completeApplication({
  lang: 'ar', familyType: 'single_mother', governorate: 'Gaza City', area: 'Al-Rimal', housing: 'renting', otherParentStatus: 'deceased',
  members: [
    { key: 'invited', nameParts: nameParts('Mona Saleh'), dob: '1990-03-04', gender: 'female', role: 'head' },
    { key: 'm2', nameParts: nameParts('عمر'), dob: '2015-05-06', gender: 'male', role: 'child', schooling: 'in_school' },
  ],
  phone, privacyAccepted: true, ...over,
});

describe('invitations', () => {
  let h: H;
  let gz: string;
  let worker: Session;
  let intake: Session;
  let workerId: string;
  let ipSeq = 0;
  let phoneSeq = 0;
  const freshIp = () => `198.51.100.${(++ipSeq % 250) + 1}`;
  const nextPhone = () => `+9705995${String(++phoneSeq).padStart(5, '0')}`;
  const staff = (s: Session) => ({
    get: (p: string) => h.get(p, s).set('x-country-id', gz),
    post: (p: string, b?: object) => h.post(p, s, b).set('x-country-id', gz).set('Idempotency-Key', randomUUID()),
  });
  const invite = (over: Record<string, unknown> = {}, s: Session = worker) =>
    staff(s).post('/api/invitations', { name: 'Mona Saleh', phone: nextPhone(), language: 'ar', consentLevel: 'full', ...over });
  const linkOf = async (id: string, s: Session = worker): Promise<string> => {
    const r = await staff(s).post(`/api/invitations/${id}/link`).expect(200);
    return (r.body.link as string).split('#')[1]!;
  };
  const row = async (id: string) =>
    (await h.admin<{ status: string; draft_id: string | null; opened_count: number; last_step: number | null; household_ids: string[] }>(
      `select status, draft_id, opened_count, last_step, household_ids from invitations where id = $1`, [id]))[0]!;

  /** A family opening its link: the page's POST with the fragment's token in the body. */
  const open = (token: string, v: Visit, o: { origin?: string | null; url?: string } = {}) => {
    let r = h.withOrigin(h.http().post(o.url ?? '/api/public/apply/invitation/open')).set('x-bms-client-ip', v.ip).set('Cookie', v.draft ? `bms_draft=${v.draft}` : '');
    const origin = o.origin === undefined ? ORIGIN : o.origin;
    if (origin) r = r.set('Origin', origin);
    return r.send({ token });
  };
  const drafted = (res: { headers: Record<string, unknown> }, v: Visit) => {
    const c = ([] as string[]).concat((res.headers['set-cookie'] as string[] | undefined) ?? []).find((x) => x.startsWith('bms_draft='));
    if (c) v.draft = c.split(';')[0]!.split('=')[1]!;
  };
  const family = async (): Promise<Visit> => {
    const ip = freshIp();
    const res = await h.withOrigin(h.http().get('/api/public/apply/GZ/config')).set('x-bms-client-ip', ip).expect(200);
    return { ip, csrf: res.body.csrfToken as string };
  };
  const call = (method: 'get' | 'post', path: string, v: Visit, body?: object) => {
    const r = h.withOrigin(h.http()[method](path)).set('x-bms-client-ip', v.ip).set('Origin', ORIGIN).set('x-bms-csrf', v.csrf)
      .set('Cookie', [`bms_csrf=${v.csrf}`, ...(v.draft ? [`bms_draft=${v.draft}`] : [])].join('; '));
    return body ? r.send(body) : r;
  };
  const saveDraft = (v: Visit, body: object) => call('post', '/api/public/apply/GZ/draft', v, body);
  const submit = (v: Visit) => call('post', '/api/public/apply/GZ/submit', v, { submitKey: randomUUID(), turnstileToken: TOKEN, wakalahVersion: 'v0.1' });
  const drafts = async () => (await h.admin<{ n: number }>(`select count(*)::int as n from public_drafts`))[0]!.n;

  beforeAll(async () => {
    h = await startHarness();
    gz = h.country('GZ');
    const u = await h.newUser([[gz, 'case_worker']]);
    workerId = u.id;
    worker = await h.login(u);
    intake = await h.login(await h.newUser([[gz, 'intake_only']]));
    // the country's approved invitation template; messaging ships paused, so every message is held (queued with hold_reason paused)
    await h.admin(`insert into twilio_templates (content_sid, name, language, variables, whatsapp_state) values ('HXinv','invite','ar','{}','approved')`);
    await h.admin(`insert into messaging_mappings (country_id, purpose, language, content_sid) values ($1,'invitation','ar','HXinv'), ($1,'invitation','en','HXinv')`, [gz]);
  });
  afterAll(() => h?.stop());
  beforeEach(async () => {
    await h.admin(`update countries set settings = settings || '{"applicationsOpen": true, "familyEmailAllowed": false, "invitationExpiryDays": 30}'::jsonb where id = $1`, [gz]);
  });

  it('creates an invitation: queued with a sealed token, its consent, and a message held in the outbox', async () => {
    const res = await invite({ phone: '0599 000 111' }).expect(201);
    expect(res.body.status).toBe('queued');
    const [inv] = await h.admin<{ token_ciphertext: Buffer; expires_at: Date; sent_by: string; created_at: Date; e164: string }>(
      `select i.token_ciphertext, i.expires_at, i.sent_by, i.created_at, n.e164 from invitations i join phone_numbers n on n.id = i.phone_number_id where i.id = $1`, [res.body.id]);
    expect(inv!.e164).toBe('+970599000111');
    expect(inv!.sent_by).toBe(workerId);
    expect(inv!.token_ciphertext.length).toBeGreaterThan(0);
    expect(Math.round((inv!.expires_at.getTime() - inv!.created_at.getTime()) / 86400_000)).toBe(30);
    const [c] = await h.admin<{ purposes: string[]; channels: string[]; source: string; wording_version: string; recorded_by: string }>(`select * from invitation_consents where invitation_id = $1`, [res.body.id]);
    expect(c).toMatchObject({ source: 'invitation_full', channels: ['whatsapp'], wording_version: INVITATION_WORDING_VERSION, recorded_by: workerId });
    expect(c!.purposes).toContain('distribution_reminders');
    const msgs = await h.admin<{ purpose: string; person_id: string | null; household_id: string | null; status: string; hold_reason: string | null }>(`select purpose, person_id, household_id, status, hold_reason from outbox_messages where invitation_id = $1`, [res.body.id]);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toMatchObject({ purpose: 'invitation', person_id: null, household_id: null, status: 'queued', hold_reason: 'paused' });
    // the link reaches the page by its fragment
    const link = (await staff(worker).post(`/api/invitations/${res.body.id}/link`).expect(200)).body.link as string;
    expect(link).toMatch(/\/apply\/i#tp1\.[A-Za-z0-9_-]{43}$/);
  });

  it('R13: the outbox holds a reference to the token, never the token or the link; the Messages API returns neither', async () => {
    const id = (await invite().expect(201)).body.id as string;
    await staff(worker).post(`/api/invitations/${id}/resend`, {}).expect(201);
    const rows = await h.admin<{ vars: Record<string, string> }>(`select vars from outbox_messages where invitation_id is not null`);
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) expect(Object.keys(r.vars)).toEqual(['linkRef']);
    expect(JSON.stringify(await h.admin(`select * from outbox_messages`))).not.toContain('tp1.');
    expect((await h.admin<{ vars: Record<string, string> }>(`select vars from outbox_messages where invitation_id = $1`, [id]))[0]!.vars.linkRef).toBe(`invitation:${id}`);
    const manager = await h.login(await h.newUser([[gz, 'country_manager']]));
    const list = await h.get('/api/messages?limit=200', manager).set('x-country-id', gz).expect(200);
    const first = list.body.items.find((m: { invitation: boolean }) => m.invitation) as { id: string };
    const detail = await h.get(`/api/messages/${first.id}`, manager).set('x-country-id', gz).expect(200);
    for (const body of [JSON.stringify(list.body), JSON.stringify(detail.body)]) {
      expect(body).not.toContain('linkRef');
      expect(body).not.toContain('tp1.');
      expect(body).not.toContain('/apply/i');
    }
  });

  it('the same phone invited twice while the first is live is refused invitation_exists, naming who sent it and when', async () => {
    const phone = nextPhone();
    await invite({ phone }).expect(201);
    const second = await invite({ phone: phone.replace('+970', '0') }, intake).expect(409);
    expect(second.body.error).toBe('invitation_exists');
    expect(second.body.params.byName).toBeTruthy();
    expect(second.body.params.at).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d UTC$/);
  });

  it('refuses a number that already belongs to a registered family, a bad number, a missing name, and an email-only invitation where family email is off', async () => {
    const [hh] = await h.admin<{ id: string }>(`insert into households (country_id, status, family_type, intake_source, preferred_language) values ($1,'active','single_mother','staff','ar') returning id`, [gz]);
    const [p] = await h.admin<{ id: string }>(`insert into persons (country_id, household_id, role_in_household, name_en) values ($1,$2,'head','Registered Head') returning id`, [gz, hh!.id]);
    const [ph] = await h.admin<{ id: string }>(`insert into phone_numbers (e164) values ('+970599888777') returning id`);
    await h.admin(`insert into person_contacts (country_id, person_id, phone_number_id, contact_role) values ($1,$2,$3,'own')`, [gz, p!.id, ph!.id]);
    expect((await invite({ phone: '0599 888 777' }).expect(409)).body.error).toBe('invitation_already_registered');
    expect((await invite({ phone: '12' }).expect(422)).body.error).toBe('invitation_bad_phone');
    expect((await invite({ name: '  ' }).expect(422)).body.error).toBe('invitation_missing_name');
    expect((await invite({ phone: undefined, email: 'a@example.org' }).expect(422)).body.error).toBe('invitation_email_not_allowed');
    expect((await invite({ phone: undefined, email: undefined }).expect(422)).body.error).toBe('invitation_needs_contact');
  });

  it('by email: an email-only invitation is one email; with a phone it is one of each; before the wording is approved, an email-only one says it could not go', async () => {
    const settings = (s: object) => h.admin(`update countries set settings = settings || $2::jsonb where id = $1`, [gz, JSON.stringify(s)]);
    const rows = (id: string) => h.admin<{ channel: string; status: string; email: string | null; suppress_reason: string | null; vars: object }>(`select channel, status, email, suppress_reason, vars from outbox_messages where invitation_id = $1 order by channel`, [id]);
    try {
      await settings({ familyEmailAllowed: true, familyEmailWordingApproved: true });
      const only = (await invite({ phone: undefined, email: 'only@example.org' }).expect(201)).body;
      expect(only.status).toBe('queued');
      expect(await rows(only.id)).toEqual([{ channel: 'email', status: 'queued', email: 'only@example.org', suppress_reason: null, vars: { linkRef: `invitation:${only.id}` } }]);
      const both = (await invite({ phone: nextPhone(), email: 'both@example.org' }).expect(201)).body;
      expect((await rows(both.id)).map((r) => [r.channel, r.status])).toEqual([['email', 'queued'], ['whatsapp', 'queued']]);
      await settings({ familyEmailWordingApproved: false });
      const early = (await invite({ phone: undefined, email: 'early@example.org' }).expect(201)).body;
      expect(await rows(early.id)).toMatchObject([{ channel: 'whatsapp', status: 'suppressed', suppress_reason: 'no_contact' }]);
    } finally {
      await settings({ familyEmailAllowed: false, familyEmailWordingApproved: false });
    }
  });

  it('is blocked, with the reason, while the country is not taking applications', async () => {
    await h.admin(`update countries set settings = settings || '{"applicationsOpen": false}'::jsonb where id = $1`, [gz]);
    const r = await invite().expect(409);
    expect(r.body.error).toBe('applications_off');
  });

  it('needs the invitations permission', async () => {
    const finance = await h.login(await h.newUser([[gz, 'finance']]));
    await staff(finance).get('/api/invitations').expect(403);
  });

  it('Intake Only sees and acts on their own invitations only', async () => {
    const mine = (await invite({}, intake).expect(201)).body.id as string;
    const others = (await invite({}, worker).expect(201)).body.id as string;
    const list = (await staff(intake).get('/api/invitations').expect(200)).body.items as Array<{ id: string }>;
    expect(list.map((r) => r.id)).toContain(mine);
    expect(list.map((r) => r.id)).not.toContain(others);
    await staff(intake).post(`/api/invitations/${others}/cancel`, { reason: 'x' }).expect(404);
    const all = (await staff(worker).get('/api/invitations?limit=200').expect(200)).body.items as Array<{ id: string }>;
    expect(all.map((r) => r.id)).toEqual(expect.arrayContaining([mine, others]));
  });

  it('a double-clicked Resend (same Idempotency-Key) makes one new invitation', async () => {
    const id = (await invite().expect(201)).body.id as string;
    const key = randomUUID();
    const go = () => h.post(`/api/invitations/${id}/resend`, worker, {}).set('x-country-id', gz).set('Idempotency-Key', key);
    const a = await go().expect(201);
    const b = await go().expect(201);
    expect(b.body.id).toBe(a.body.id);
    expect((await h.admin<{ n: number }>(`select count(*)::int as n from invitations where replaced_by is not null and id = $1`, [id]))[0]!.n).toBe(1);
    expect((await h.admin<{ n: number }>(`select count(*)::int as n from invitations where name = 'Mona Saleh' and status <> 'cancelled' and id = $1`, [a.body.id]))[0]!.n).toBe(1);
  });

  describe('the family opens the link', () => {
    it('answers generically for an unknown token; a token in the URL is refused; a wrong origin is refused', async () => {
      const v = await family();
      const before = await drafts();
      const bad = await open(`tp1.${'A'.repeat(43)}`, v).expect(404);
      expect(bad.body.code).toBe('link_not_valid');
      expect((await open(`tp1.${'A'.repeat(43)}`, v, { url: '/api/public/apply/invitation/open?token=tp1.abc' }).expect(400)).body.code).toBe('token_in_url');
      const inv = (await invite().expect(201)).body.id as string;
      const token = await linkOf(inv);
      expect((await open(token, v, { origin: 'https://evil.example' }).expect(403)).body.code).toBe('bad_origin');
      expect((await open(token, v, { origin: null }).expect(403)).body.code).toBe('bad_origin');
      expect(await drafts()).toBe(before);
      expect((await row(inv)).opened_count).toBe(0);
    });

    it('opens: sets the draft cookie, pre-fills name and phone, and the statuses follow the family: opened, started, submitted', async () => {
      const phone = nextPhone();
      const id = (await invite({ phone, name: 'Mona Saleh' }).expect(201)).body.id as string;
      const token = await linkOf(id);
      expect((await row(id)).status).toBe('queued');
      const v = await family();
      const res = await open(token, v).expect(200);
      expect(res.body).toMatchObject({ countryCode: 'GZ', language: 'ar', earlierAnswersExpired: false, resumed: false });
      expect(res.headers['cache-control']).toBe('no-store');
      drafted(res, v);
      expect(v.draft).toMatch(/^[0-9a-f-]{36}$/);
      expect(await row(id)).toMatchObject({ status: 'opened', opened_count: 1, draft_id: v.draft });
      const resume = (await call('get', '/api/public/apply/GZ/draft', v).expect(200)).body as { draft: { members: Array<{ name: string; role: string }>; phone: string; lang: string } };
      expect(resume.draft.members[0]).toMatchObject({ name: 'Mona Saleh', role: 'head' });
      expect(resume.draft).toMatchObject({ phone, lang: 'ar' });

      await saveDraft(v, { ...resume.draft, step: 2 }).expect(200);
      expect(await row(id)).toMatchObject({ status: 'started', last_step: 2 });
      await saveDraft(v, answers(phone, { step: 3 })).expect(200);
      expect((await row(id)).last_step).toBe(3);

      await submit(v).expect(200);
      const done = await row(id);
      expect(done.status).toBe('submitted');
      expect(done.household_ids).toHaveLength(1);
      // the same link now says the application was sent, and creates nothing
      const before = await drafts();
      expect((await open(token, await family()).expect(409)).body.code).toBe('invitation_submitted');
      expect(await drafts()).toBe(before);
    });

    it('a reopened link resumes the same draft; a second open adds a count only', async () => {
      const id = (await invite().expect(201)).body.id as string;
      const token = await linkOf(id);
      const a = await family();
      drafted(await open(token, a).expect(200), a);
      await saveDraft(a, { lang: 'ar', familyType: 'two_parents', phone: '0599', step: 1 }).expect(200);
      const b = await family(); // another phone, same link
      const res = await open(token, b).expect(200);
      drafted(res, b);
      expect(b.draft).toBe(a.draft);
      expect(res.body.resumed).toBe(true);
      const kept = (await call('get', '/api/public/apply/GZ/draft', b).expect(200)).body.draft as { familyType: string };
      expect(kept.familyType).toBe('two_parents');
      expect((await row(id)).opened_count).toBe(2);
    });

    it('Review Focus #5: expired link -> "This invitation expired. Ask the office for a new one." and no draft is created', async () => {
      const id = (await invite().expect(201)).body.id as string;
      const token = await linkOf(id);
      await h.admin(`update invitations set expires_at = now() - interval '1 minute' where id = $1`, [id]);
      const before = await drafts();
      const res = await open(token, await family()).expect(410);
      expect(res.body).toMatchObject({ code: 'invitation_expired', message: { en: 'This invitation expired. Ask the office for a new one.' } });
      expect(await drafts()).toBe(before);
      expect((await row(id)).opened_count).toBe(0);
    });

    it('Review Focus #5: resend after the family started: old link shows "replaced" and the new link opens with the draft intact', async () => {
      const id = (await invite().expect(201)).body.id as string;
      const oldToken = await linkOf(id);
      const v = await family();
      drafted(await open(oldToken, v).expect(200), v);
      await saveDraft(v, { lang: 'ar', familyType: 'single_mother', governorate: 'Rafah', phone: '0599', step: 1 }).expect(200);

      const re = (await staff(worker).post(`/api/invitations/${id}/resend`, {}).expect(201)).body as { id: string };
      const replaced = await open(oldToken, await family()).expect(410);
      expect(replaced.body).toMatchObject({ code: 'invitation_replaced', message: { en: 'This link was replaced. Use the newest message we sent you.' } });

      const other = await family(); // the family's phone has no cookie any more: the new link brings the draft back
      const res = await open(await linkOf(re.id), other).expect(200);
      drafted(res, other);
      expect(other.draft).toBe(v.draft);
      expect(res.body.resumed).toBe(true);
      const kept = (await call('get', '/api/public/apply/GZ/draft', other).expect(200)).body.draft as { governorate: string };
      expect(kept.governorate).toBe('Rafah');
      expect(await row(id)).toMatchObject({ status: 'cancelled', draft_id: null });
      const [o] = await h.admin<{ replaced_by: string; cancel_reason: string }>(`select replaced_by, cancel_reason from invitations where id = $1`, [id]);
      expect(o).toEqual({ replaced_by: re.id, cancel_reason: 'replaced' });
      // the old link can no longer be copied
      await staff(worker).post(`/api/invitations/${id}/link`).expect(409);
    });

    it('Review Focus #5: resend to the same phone carries the draft; resend to a new phone does not', async () => {
      const a = (await invite().expect(201)).body.id as string;
      const va = await family();
      drafted(await open(await linkOf(a), va).expect(200), va);
      const same = (await staff(worker).post(`/api/invitations/${a}/resend`, {}).expect(201)).body.id as string;
      expect((await row(same)).draft_id).toBe(va.draft);

      const b = (await invite().expect(201)).body.id as string;
      const vb = await family();
      drafted(await open(await linkOf(b), vb).expect(200), vb);
      const moved = (await staff(worker).post(`/api/invitations/${b}/resend`, { phone: nextPhone() }).expect(201)).body.id as string;
      expect((await row(moved)).draft_id).toBeNull();
      const fresh = await family();
      const res = await open(await linkOf(moved), fresh).expect(200);
      drafted(res, fresh);
      expect(fresh.draft).not.toBe(vb.draft);
      expect(res.body.resumed).toBe(false);
    });

    it('a draft that expired does not invalidate the invitation: the same link starts a new draft and says the earlier answers expired', async () => {
      const id = (await invite().expect(201)).body.id as string;
      const token = await linkOf(id);
      const v = await family();
      drafted(await open(token, v).expect(200), v);
      await h.admin(`update public_drafts set last_saved_at = now() - interval '8 days' where id = $1`, [v.draft]);
      const w = await family();
      const res = await open(token, w).expect(200);
      drafted(res, w);
      expect(res.body.earlierAnswersExpired).toBe(true);
      expect(w.draft).not.toBe(v.draft);
      expect((await row(id)).draft_id).toBe(w.draft);
    });

    it('a cancelled link answers like an unknown one; paused applications answer applications_closed and create no draft', async () => {
      const id = (await invite().expect(201)).body.id as string;
      const token = await linkOf(id);
      await staff(worker).post(`/api/invitations/${id}/cancel`, { reason: 'wrong person' }).expect(200);
      expect((await open(token, await family()).expect(404)).body.code).toBe('link_not_valid');
      await staff(worker).post(`/api/invitations/${id}/cancel`, { reason: 'again' }).expect(409);

      const live = (await invite().expect(201)).body.id as string;
      const t2 = await linkOf(live);
      await h.admin(`update countries set settings = settings || '{"applicationsOpen": false}'::jsonb where id = $1`, [gz]);
      const before = await drafts();
      expect((await open(t2, await family()).expect(409)).body.code).toBe('applications_closed');
      expect(await drafts()).toBe(before);
      expect(await row(live)).toMatchObject({ opened_count: 0, status: 'queued' }); // a refused visit is not counted
    });

    it('an invitation link of a locked country answers applications_closed, creates no draft and is not counted', async () => {
      const id = (await invite().expect(201)).body.id as string;
      const token = await linkOf(id);
      const v = await family();
      const before = await drafts();
      await h.admin(`update countries set locked_at = now() where id = $1`, [gz]);
      try {
        expect((await open(token, v).expect(409)).body.code).toBe('applications_closed');
        expect(await drafts()).toBe(before);
        expect(await row(id)).toMatchObject({ opened_count: 0, status: 'queued' });
        await h.admin(`update countries set locked_at = null where id = $1`, [gz]);
        await open(token, v).expect(200);
      } finally {
        await h.admin(`update countries set locked_at = null where id = $1`, [gz]);
      }
    });
  });

  describe('consent', () => {
    it('invitation_only consent -> after submit the person has the invitation purpose only, with the original recorded_at', async () => {
      const phone = nextPhone();
      const id = (await invite({ phone, consentLevel: 'invitation_only' }).expect(201)).body.id as string;
      const [stored] = await h.admin<{ recorded_at: Date }>(`select recorded_at from invitation_consents where invitation_id = $1`, [id]);
      await h.admin(`update invitation_consents set recorded_at = recorded_at - interval '3 days' where invitation_id = $1`, [id]);
      const [original] = await h.admin<{ recorded_at: Date }>(`select recorded_at from invitation_consents where invitation_id = $1`, [id]);
      expect(original!.recorded_at.getTime()).toBeLessThan(stored!.recorded_at.getTime());

      const v = await family();
      drafted(await open(await linkOf(id), v).expect(200), v);
      await saveDraft(v, answers(phone)).expect(200);
      await submit(v).expect(200);

      const events = await h.admin<{ purposes: string[]; channels: string[]; source: string; recorded_at: Date; recorded_by: string; status: string; role: string }>(
        `select c.purposes, c.channels, c.source, c.recorded_at, c.recorded_by, c.status, p.role_in_household as role
         from messaging_consents c join persons p on p.id = c.person_id where c.invitation_id = $1`, [id]);
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({ purposes: ['invitation'], channels: ['whatsapp'], source: 'invitation_only', recorded_by: workerId, status: 'granted', role: 'head' });
      expect(events[0]!.recorded_at.getTime()).toBe(original!.recorded_at.getTime());
      expect(await h.admin(`select 1 from consent_exceptions where kind = 'invitation_unmatched' and detail->>'invitationId' = $1`, [id])).toHaveLength(0);
    });

    it('full consent copies every purpose; when nobody in the application has the number, nothing is copied and an exception is opened', async () => {
      const id = (await invite({ phone: nextPhone(), consentLevel: 'full' }).expect(201)).body.id as string;
      const v = await family();
      drafted(await open(await linkOf(id), v).expect(200), v);
      await saveDraft(v, answers('0599 777 666')).expect(200); // the family gave another number
      await submit(v).expect(200);
      expect(await h.admin(`select 1 from messaging_consents where invitation_id = $1`, [id])).toHaveLength(0);
      const ex = await h.admin<{ status: string }>(`select status from consent_exceptions where kind = 'invitation_unmatched' and detail->>'invitationId' = $1`, [id]);
      expect(ex).toEqual([{ status: 'open' }]);
      expect((await row(id)).status).toBe('submitted');

      const id2 = (await invite({ phone: nextPhone(), consentLevel: 'full' }).expect(201)).body.id as string;
      const phone2 = (await h.admin<{ e164: string }>(`select n.e164 from invitations i join phone_numbers n on n.id = i.phone_number_id where i.id = $1`, [id2]))[0]!.e164;
      const w = await family();
      drafted(await open(await linkOf(id2), w).expect(200), w);
      await saveDraft(w, answers(phone2)).expect(200);
      await submit(w).expect(200);
      const [c] = await h.admin<{ purposes: string[] }>(`select purposes from messaging_consents where invitation_id = $1`, [id2]);
      expect([...c!.purposes].sort()).toEqual(['application_updates', 'assistance_notifications', 'digital_id', 'distribution_reminders', 'invitation']);
    });

    it('resend with the same number keeps the original consent time and staff; a new number records the consent again, now', async () => {
      const id = (await invite({ consentLevel: 'invitation_only' }).expect(201)).body.id as string;
      await h.admin(`update invitation_consents set recorded_at = recorded_at - interval '5 days' where invitation_id = $1`, [id]);
      const [orig] = await h.admin<{ recorded_at: Date }>(`select recorded_at from invitation_consents where invitation_id = $1`, [id]);
      const same = (await staff(worker).post(`/api/invitations/${id}/resend`, {}).expect(201)).body.id as string;
      const [k1] = await h.admin<{ recorded_at: Date; source: string; recorded_by: string }>(`select recorded_at, source, recorded_by from invitation_consents where invitation_id = $1`, [same]);
      expect(k1!.recorded_at.getTime()).toBe(orig!.recorded_at.getTime());
      expect(k1).toMatchObject({ source: 'invitation_only', recorded_by: workerId });
      const moved = (await staff(worker).post(`/api/invitations/${same}/resend`, { phone: nextPhone() }).expect(201)).body.id as string;
      const [k2] = await h.admin<{ recorded_at: Date; source: string }>(`select recorded_at, source from invitation_consents where invitation_id = $1`, [moved]);
      expect(Date.now() - k2!.recorded_at.getTime()).toBeLessThan(60_000);
      expect(k2!.source).toBe('invitation_only');
    });
  });

  describe('STOP on an invitation number (final review C1)', () => {
    const stop = (phone: string, channel = 'whatsapp') => h.admin(`select * from app.messaging_stop($1, $2)`, [phone, channel]);
    const start = (phone: string, channel = 'whatsapp') => h.admin(`select * from app.messaging_start($1, $2)`, [phone, channel]);
    const invitedAndStopped = async (): Promise<{ id: string; phone: string }> => {
      const phone = nextPhone();
      const id = (await invite({ phone }).expect(201)).body.id as string;
      await stop(phone);
      return { id, phone };
    };

    it('a STOP with nobody on the number is recorded once on the number; a START lifts it', async () => {
      const { phone } = await invitedAndStopped();
      await stop(phone);
      const events = await h.admin<{ person_id: string | null; status: string; source: string }>(
        `select c.person_id, c.status, c.source from messaging_consents c join phone_numbers n on n.id = c.phone_number_id where n.e164 = $1 order by c.id`, [phone]);
      expect(events).toEqual([{ person_id: null, status: 'withdrawn', source: 'stop_reply' }]);
      await start(phone);
      expect((await h.admin<{ s: boolean }>(`select app.messaging_number_stopped((select id from phone_numbers where e164 = $1), 'whatsapp') as s`, [phone]))[0]!.s).toBe(false);
    });

    it('create refuses a stopped number and says why and who can act; the other channel and a later START go through', async () => {
      const { phone } = await invitedAndStopped();
      const live = (await h.admin<{ id: string }>(`select i.id from invitations i join phone_numbers n on n.id = i.phone_number_id where n.e164 = $1`, [phone]))[0]!.id;
      await staff(worker).post(`/api/invitations/${live}/cancel`, { reason: 'test' }).expect(200);
      const refused = await invite({ phone }).expect(409);
      expect(refused.body.error).toBe('invitation_number_stopped');
      expect(refused.body.message).toMatch(/STOP/);
      await invite({ phone, channel: 'sms' }).expect(201);
      const phone2 = nextPhone();
      await invite({ phone: phone2 }).expect(201);
      await stop(phone2);
      await staff(worker).post(`/api/invitations/${(await h.admin<{ id: string }>(`select i.id from invitations i join phone_numbers n on n.id = i.phone_number_id where n.e164 = $1`, [phone2]))[0]!.id}/cancel`, { reason: 'test' }).expect(200);
      await start(phone2);
      await invite({ phone: phone2 }).expect(201);
    });

    it('resend refuses a stopped number and creates nothing', async () => {
      const { id } = await invitedAndStopped();
      const before = (await h.admin<{ n: number }>(`select count(*)::int as n from invitations`))[0]!.n;
      const res = await staff(worker).post(`/api/invitations/${id}/resend`, {}).expect(409);
      expect(res.body.error).toBe('invitation_number_stopped');
      expect((await h.admin<{ n: number }>(`select count(*)::int as n from invitations`))[0]!.n).toBe(before);
      expect((await row(id)).status).not.toBe('cancelled');
    });

    it('check and bulk skip a stopped number with the row problem number_stopped; the other rows go through', async () => {
      const { id, phone } = await invitedAndStopped();
      await staff(worker).post(`/api/invitations/${id}/cancel`, { reason: 'test' }).expect(200);
      const batch = [
        { name: 'Stopped', phone, language: 'ar', consentLevel: 'full' },
        { name: 'Fine', phone: nextPhone(), language: 'ar', consentLevel: 'full' },
      ];
      const check = (await staff(worker).post('/api/invitations/check', { rows: batch }).expect(200)).body as Array<{ problem: string | null }>;
      expect(check.map((c) => c.problem)).toEqual(['number_stopped', null]);
      const res = await staff(worker).post('/api/invitations/bulk', { rows: batch }).expect(201);
      expect(res.body.accepted).toBe(1);
      expect(res.body.refused).toEqual([{ row: 1, reason: 'number_stopped' }]);
    });

    it('a family that submits after the STOP gets no consent on that number (the invitation never overrides a STOP); a START afterwards still grants nothing by itself', async () => {
      const phone = nextPhone();
      const id = (await invite({ phone, consentLevel: 'full' }).expect(201)).body.id as string;
      const v = await family();
      drafted(await open(await linkOf(id), v).expect(200), v);
      await saveDraft(v, answers(phone)).expect(200);
      await stop(phone);
      await submit(v).expect(200);
      expect(await h.admin(`select 1 from messaging_consents where invitation_id = $1`, [id])).toHaveLength(0);
      expect(await h.admin(`select 1 from consent_exceptions where kind = 'invitation_unmatched' and detail->>'invitationId' = $1`, [id])).toHaveLength(0);
      expect((await row(id)).status).toBe('submitted');
      await start(phone);
      expect(await h.admin(`select 1 from current_messaging_consent where person_id is not null and status = 'granted' and contact_key = (select 'p:' || id::text from phone_numbers where e164 = $1)`, [phone])).toHaveLength(0);
    });
  });

  describe('status follows the message', () => {
    it('sent, delivered and failed move an invitation that is still waiting; a family that opened the link is not moved back', async () => {
      const id = (await invite().expect(201)).body.id as string;
      const [m] = await h.admin<{ id: string }>(`select id from outbox_messages where invitation_id = $1`, [id]);
      await h.admin(`update outbox_messages set status = 'sent', sent_at = now() where id = $1`, [m!.id]);
      expect((await row(id)).status).toBe('sent');
      await h.admin(`update outbox_messages set status = 'delivered' where id = $1`, [m!.id]);
      expect((await row(id)).status).toBe('delivered');
      await open(await linkOf(id), await family()).expect(200);
      await h.admin(`update outbox_messages set status = 'failed' where id = $1`, [m!.id]);
      expect((await row(id)).status).toBe('opened');

      const f = (await invite().expect(201)).body.id as string;
      const [fm] = await h.admin<{ id: string }>(`select id from outbox_messages where invitation_id = $1`, [f]);
      await h.admin(`update outbox_messages set status = 'failed' where id = $1`, [fm!.id]);
      expect((await row(f)).status).toBe('failed');
      const list = (await staff(worker).get('/api/invitations?status=failed').expect(200)).body.items as Array<{ id: string; message: { status: string } }>;
      expect(list.find((r) => r.id === f)?.message.status).toBe('failed');
    });

    it('the list filters, searches and counts; an expired invitation reads as expired before the sweep', async () => {
      const id = (await invite({ name: 'Zainab Counting' }).expect(201)).body.id as string;
      await h.admin(`update invitations set expires_at = now() - interval '1 day' where id = $1`, [id]);
      const found = (await staff(worker).get('/api/invitations?q=Counting').expect(200)).body.items as Array<{ id: string; status: string }>;
      expect(found).toHaveLength(1);
      expect(found[0]).toMatchObject({ id, status: 'expired' });
      const counts = (await staff(worker).get('/api/invitations/counts').expect(200)).body as Record<string, number>;
      expect(counts.expired).toBeGreaterThanOrEqual(1);
      expect((await staff(worker).get('/api/invitations?status=expired').expect(200)).body.items.map((r: { id: string }) => r.id)).toContain(id);
    });
  });

  describe('bulk', () => {
    const rows = (n: number, from = 0) => Array.from({ length: n }, (_, i) => ({ name: `Bulk ${from + i}`, phone: `+9705977${String(from + i).padStart(5, '0')}`, language: 'ar', consentLevel: 'invitation_only' }));

    it('201 rows -> refused too_many_rows; nothing is written', async () => {
      const before = (await h.admin<{ n: number }>(`select count(*)::int as n from invitations`))[0]!.n;
      const r = await staff(worker).post('/api/invitations/bulk', { rows: rows(201) }).expect(422);
      expect(r.body.error).toBe('too_many_rows');
      expect(r.body.params.max).toBe(200);
      expect((await h.admin<{ n: number }>(`select count(*)::int as n from invitations`))[0]!.n).toBe(before);
    });

    it('200 rows -> accepted, each queued through the outbox (held by the pause or the hourly cap, never sent by this request), each row keeping its own consent level', async () => {
      const batch = rows(200, 10000);
      batch[1] = { ...batch[1]!, consentLevel: 'full' };
      const res = await staff(worker).post('/api/invitations/bulk', { rows: batch }).expect(201);
      expect(res.body.accepted).toBe(200);
      expect(res.body.refused).toEqual([]);
      const msgs = await h.admin<{ n: number; sent: number }>(
        `select count(*)::int as n, count(*) filter (where status in ('sent','delivered'))::int as sent from outbox_messages where invitation_id in (select id from invitations where name like 'Bulk 1%')`);
      expect(msgs[0]!.n).toBe(200);
      expect(msgs[0]!.sent).toBe(0);
      const levels = await h.admin<{ source: string; n: number }>(
        `select c.source, count(*)::int as n from invitation_consents c join invitations i on i.id = c.invitation_id where i.name like 'Bulk 1%' group by 1 order by 1`);
      expect(levels).toEqual([{ source: 'invitation_full', n: 1 }, { source: 'invitation_only', n: 199 }]);
    });

    it('validates each row: missing name, no contact, bad number, bad email, already invited, duplicate rows; the good rows go through', async () => {
      const dup = nextPhone();
      const live = nextPhone();
      await invite({ phone: live }).expect(201);
      const batch = [
        { name: '', phone: nextPhone(), language: 'ar', consentLevel: 'full' },
        { name: 'No contact', language: 'ar', consentLevel: 'full' },
        { name: 'Bad number', phone: '12', language: 'ar', consentLevel: 'full' },
        { name: 'Bad email', phone: nextPhone(), email: 'nope', language: 'ar', consentLevel: 'full' },
        { name: 'Already invited', phone: live, language: 'en', consentLevel: 'full' },
        { name: 'First', phone: dup, language: 'en', consentLevel: 'full' },
        { name: 'Second same number', phone: dup, language: 'en', consentLevel: 'full' },
        { name: 'Fine', phone: nextPhone(), language: 'en', consentLevel: 'invitation_only' },
      ];
      const check = (await staff(worker).post('/api/invitations/check', { rows: batch }).expect(200)).body as Array<{ row: number; problem: string | null }>;
      expect(check.map((c) => c.problem)).toEqual(['missing_name', 'needs_contact', 'bad_phone', 'bad_email', 'invitation_exists', null, 'duplicate_row', null]);
      const res = await staff(worker).post('/api/invitations/bulk', { rows: batch }).expect(201);
      expect(res.body.accepted).toBe(2);
      expect(res.body.refused.map((r: { row: number; reason: string }) => `${r.row}:${r.reason}`)).toEqual(['1:missing_name', '2:needs_contact', '3:bad_phone', '4:bad_email', '5:invitation_exists', '7:duplicate_row']);
    });
  });
});
