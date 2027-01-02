import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ORIGINAL_EMAIL_TEXTS, type EmailTexts, type EmailTextVersion } from '@bms/shared/src/messaging/family-email-texts';
import { startHarness, type Session } from '../../../test/harness';

type H = Awaited<ReturnType<typeof startHarness>>;
const original = ORIGINAL_EMAIL_TEXTS.not_approved;
const texts = (mark: string): EmailTexts => ({ en: { ...original.en, intro: `News ${mark}` }, ar: { ...original.ar, intro: `خبر ${mark}` } });
const now = () => new Date().toISOString();

// The tests build on each other: no row, a draft, then versions 2 and 3.
describe('the words of the family emails', () => {
  let h: H;
  let adminId: string;
  let admin: Session;
  let manager: Session;
  let viewer: Session;
  const list = async (s: Session) => (await h.get('/api/messaging/email-texts', s).expect(200)).body as EmailTextVersion[];
  const save = (s: Session, body: object, purpose = 'not_approved') => h.put(`/api/messaging/email-texts/${purpose}/draft`, s, body);
  const approve = (s: Session, editedAt: string, purpose = 'not_approved') => h.post(`/api/messaging/email-texts/${purpose}/approve`, s, { editedAt });

  beforeAll(async () => {
    h = await startHarness();
    const gz = h.country('GZ');
    const a = await h.newUser([[gz, 'system_admin']]);
    adminId = a.id;
    admin = await h.login(a);
    manager = await h.login(await h.newUser([[gz, 'country_manager']]));
    viewer = await h.login(await h.newUser([[gz, 'view_only']]));
  });
  afterAll(() => h?.stop());

  it('starts empty: every email has its original words. Who sees messages reads them; others do not', async () => {
    expect(await list(admin)).toEqual([]);
    expect(await list(manager)).toEqual([]);
    await h.get('/api/messaging/email-texts', viewer).expect(403);
  });

  it('only a System Admin saves or approves', async () => {
    await save(manager, texts('x')).expect(403);
    await approve(manager, now()).expect(403);
  });

  it('refuses an unknown email, a missing language or field, a detail this email does not have, and an approval of nothing', async () => {
    await save(admin, texts('x'), 'newsletter').expect(422);
    await save(admin, { en: original.en }).expect(422);
    await save(admin, { ...texts('x'), en: { subject: 'x' } }).expect(422);
    await save(admin, { ...texts('x'), en: { ...original.en, intro: 'Dear {name}' } }).expect(422);
    await save(admin, { ...texts('x'), en: { ...original.en, subject: 'one\nBcc: two' } }).expect(422);
    expect((await approve(admin, now()).expect(409)).body.error).toBe('email_text_no_draft');
  });

  it('keeps one draft; approving needs the draft that was read, and makes it version 2', async () => {
    const first = (await save(admin, texts('one')).expect(200)).body as EmailTextVersion;
    const second = (await save(admin, texts('two')).expect(200)).body as EmailTextVersion;
    expect(second).toMatchObject({ id: first.id, version: null, inUseFrom: null, texts: { en: { intro: 'News two' } }, editedByName: { nameEn: expect.any(String) } });
    expect((await approve(admin, first.editedAt).expect(409)).body.error).toBe('email_text_changed');
    expect((await approve(admin, second.editedAt).expect(201)).body).toMatchObject({ version: 2, inUseFrom: expect.any(String), approvedByName: { nameEn: expect.any(String) } });
    const [audit] = await h.admin<{ user_id: string; context: object }>(`select user_id, context from audit_log where action = 'email_wording_approved'`);
    expect(audit).toMatchObject({ user_id: adminId, context: { purpose: 'not_approved', version: 2 } });
  });

  it('a next draft leaves version 2 in use; then 3 follows, and nothing in use can change or go', async () => {
    const draft = (await save(admin, texts('three')).expect(200)).body as EmailTextVersion;
    expect((await list(manager)).map((v) => v.version)).toEqual([null, 2]);
    await approve(admin, draft.editedAt).expect(201);
    expect((await list(manager)).map((v) => v.version)).toEqual([3, 2]);
    await expect(h.admin(`update email_wordings set texts = texts where version = 2`)).rejects.toThrow(/immutable/);
    await expect(h.admin(`delete from email_wordings`)).rejects.toThrow(/never deleted/);
  });
});
