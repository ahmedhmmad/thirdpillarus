import { expect } from '@playwright/test';
import ar from '../../../../packages/shared/src/i18n/ar.json' with { type: 'json' };
import en from '../../../../packages/shared/src/i18n/en.json' with { type: 'json' };
import { caseWorkerMe, countries, GZ, mockApi } from '../helpers';
import { expectFocusVisible } from './a11y';
import { LONG_AR_NAME, REF } from './fixtures';
import { expectNoClippedText, expectNoPageOverflow, forEachLook, snap, withLang } from './visual';

// The messages and digital ID tab of the household record (Profile.dc.html "Digital ID", "Communications", "Privacy and messages").
const STAFF = ['dashboard', 'beneficiaries', 'records', 'records_edit'];
const me = { ...caseWorkerMe, countries: [{ countryId: GZ, code: 'GZ', roles: ['case_worker'], permissions: STAFF }] };
const HH = 'a1111111-1111-4111-8111-111111111111';
const HEAD = 'f1111111-1111-4111-8111-111111111111';
const SPOUSE = 'f2222222-2222-4222-8222-222222222222';
const D1 = 'd1111111-1111-4111-8111-111111111111';
const D2 = 'd2222222-2222-4222-8222-222222222222';

const member = (id: string, over: Record<string, unknown>) => ({
  id, roleInHousehold: 'child', nameAr: null, nameEn: 'Child', dob: '1990-01-01', gender: 'female', maritalStatus: null, idLast4: null, deceased: false,
  relationToHead: null, schooling: null, phones: [], determination: null, wakalahScopes: [], ...over,
});
const household = {
  id: HH, refCode: REF, status: 'active', familyType: 'two_parents', intakeSource: 'staff', approvedAt: '2026-12-01T00:00:00Z', createdAt: '2026-11-01T00:00:00Z',
  members: [member(HEAD, { roleInHousehold: 'head', nameAr: LONG_AR_NAME, nameEn: null, phones: ['+970591234412'] }), member(SPOUSE, { roleInHousehold: 'spouse', nameAr: 'سمير', nameEn: 'Samir', gender: 'male' })],
  links: [], notes: [], documents: [],
};
const reach = {
  language: 'ar', familyEmailAllowed: true, spouseCards: true, digitalIdOnApproval: true,
  persons: [
    { id: HEAD, nameAr: LONG_AR_NAME, nameEn: null, role: 'head', deceased: false, contacts: [{ kind: 'phone', key: 'p:1', masked: '+970 59 ••• 4412' }, { kind: 'email', key: 'e:f@example.org', masked: 'f•••@example.org' }] },
    { id: SPOUSE, nameAr: 'سمير', nameEn: 'Samir', role: 'spouse', deceased: false, contacts: [{ kind: 'phone', key: 'p:2', masked: '+970 59 ••• 7731' }] },
  ],
  consent: [
    { personId: HEAD, contactKey: 'p:1', channel: 'whatsapp', purpose: 'application_updates', status: 'granted', source: 'staff_intake', recordedAt: '2026-12-01T08:00:00.000Z' },
    { personId: HEAD, contactKey: 'p:1', channel: 'whatsapp', purpose: 'digital_id', status: 'granted', source: 'staff_intake', recordedAt: '2026-12-01T08:00:00.000Z' },
    { personId: HEAD, contactKey: 'p:1', channel: 'sms', purpose: 'digital_id', status: 'withdrawn', source: 'staff_withdrawal', recordedAt: '2026-12-05T08:00:00.000Z' },
    { personId: HEAD, contactKey: 'e:f@example.org', channel: 'email', purpose: 'digital_id', status: 'granted', source: 'public_form', recordedAt: '2026-12-01T08:00:00.000Z' },
    { personId: HEAD, contactKey: 'e:f@example.org', channel: 'email', purpose: 'assistance_notifications', status: 'granted', source: 'public_form', recordedAt: '2026-12-01T08:00:00.000Z' },
  ],
  digitalIds: [
    { id: D1, holderPersonId: HEAD, holderRole: 'head', issuedAt: '2026-12-01T09:00:00.000Z', revokedAt: null, revokeReason: null, lastMessage: { status: 'delivered', suppressReason: null, channel: 'whatsapp', createdAt: '2026-12-01T09:00:01.000Z' } },
    { id: D2, holderPersonId: SPOUSE, holderRole: 'spouse', issuedAt: '2026-12-01T09:00:00.000Z', revokedAt: null, revokeReason: null, lastMessage: { status: 'suppressed', suppressReason: 'no_consent', channel: 'whatsapp', createdAt: '2026-12-01T09:00:01.000Z' } },
  ],
  thread: {
    items: [
      { id: 'i:0000000000000000012', direction: 'in', at: '2026-12-02T08:15:00.000000Z', personId: HEAD, channel: 'whatsapp', purpose: null, status: null, suppressReason: null, digitalIdId: null, sentAt: null, body: 'شكرًا لكم، وصلتني البطاقة. متى موعد التوزيع القادم؟', freeText: false },
      // a reply with a picture (opens on click) and a video, which is not kept
      { id: 'i:0000000000000000011', direction: 'in', at: '2026-12-01T10:00:00.000000Z', personId: HEAD, channel: 'whatsapp', purpose: null, status: null, suppressReason: null, digitalIdId: null, sentAt: null, body: '', freeText: false, media: [{ id: '5', contentType: 'image/jpeg' }, { refused: 'type', contentType: 'video/mp4' }] },
      { id: 'o:m1', direction: 'out', at: '2026-12-01T09:00:01.000000Z', personId: SPOUSE, purpose: 'approval_digital_id', channel: 'whatsapp', status: 'suppressed', suppressReason: 'no_consent', digitalIdId: D2, sentAt: null, body: null, freeText: false },
      { id: 'o:m2', direction: 'out', at: '2026-12-01T09:00:01.000000Z', personId: HEAD, purpose: 'approval_digital_id', channel: 'email', status: 'sent', suppressReason: null, digitalIdId: D1, sentAt: '2026-12-01T09:00:04.000Z', body: null, freeText: false },
      { id: 'o:m3', direction: 'out', at: '2026-12-01T09:00:01.000000Z', personId: HEAD, purpose: 'approval_digital_id', channel: 'whatsapp', status: 'read', suppressReason: null, digitalIdId: D1, sentAt: '2026-12-01T09:00:03.000Z', body: null, freeText: false },
      { id: 'o:m4', direction: 'out', at: '2026-11-01T09:00:01.000000Z', personId: HEAD, purpose: 'application_received', channel: 'whatsapp', status: 'delivered', suppressReason: null, digitalIdId: null, sentAt: '2026-11-01T09:00:03.000Z', body: null, freeText: false },
    ],
    nextCursor: null,
  },
  // the page warns above Send in quiet hours (a staff reply still goes at once)
  quietHoursNow: true,
};

forEachLook('household-reach', async ({ page, lang }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  await mockApi(page, withLang(me, lang), {
    [`GET /api/households/${HH}`]: household, [`GET /api/persons/${HEAD}/wakalah`]: [], [`GET /api/households/${HH}/reach`]: reach,
    'GET /api/countries': { ...countries, items: countries.items.map((c) => ({ ...c, settings: { familyEmailAllowed: true, familyEmailWordingApproved: true, helpline: '+970 8 555 0100', contactEmail: 'office@example.org' } })) },
    'GET /api/messaging/email-templates': [{ id: 'e1111111-1111-4111-8111-111111111111', name: 'Office hours', hidden: false, texts: {
      en: { subject: 'New office hours', heading: 'New office hours', body: 'Our office is open from 9:00 to 14:00, Sunday to Thursday.' },
      ar: { subject: 'مواعيد المكتب الجديدة', heading: 'مواعيد المكتب الجديدة', body: 'المكتب مفتوح من 9:00 إلى 14:00، من الأحد إلى الخميس.\n\nللاستفسار راسلونا عبر واتساب[ أو اتصلوا على {phone}].' },
    } }],
  });
  // four hours after the family's reply: the free-text reply box is open under it
  await page.clock.setFixedTime(new Date('2026-12-02T12:15:00Z'));
  await page.goto(`/beneficiaries/${HH}?country=${GZ}`);
  await page.getByRole('tab', { name: T.beneficiaries.tabs.reach }).click();

  // Digital ID: a card per holder (tile), state chip, how the link went; actions are 44 px buttons.
  const head = page.locator(`[data-holder="${HEAD}"]`);
  await expect(head).toContainText(T.reach.id.active);
  await expect(head).toContainText(T.messages.status.delivered);
  const spouse = page.locator(`[data-holder="${SPOUSE}"]`);
  await expect(spouse).toContainText(T.reach.notSent.replace('{reason}', T.reach.reason.no_consent));
  await expect(page.getByRole('heading', { level: 2, name: T.reach.id.title })).toHaveCSS('color', 'rgb(2, 21, 90)');
  await expect(page.locator('.reach-block').first()).toHaveCSS('border-top-left-radius', '12px');
  await expect(head.getByRole('button', { name: T.reach.id.resend })).toHaveCSS('min-height', '44px');

  // Consent: one cell per channel and kind of message, Yes / No / not recorded.
  await expect(page.locator('[data-cell="whatsapp:digital_id"]').first()).toHaveText(T.reach.consent.yes);
  await expect(page.locator('[data-cell="sms:digital_id"]').first()).toHaveText(T.reach.consent.no);
  await expect(page.locator('[data-cell="sms:application_updates"]').first()).toHaveText(T.reach.consent.notRecorded);
  // Email only: staff stop it here, with a reason, on a 44 px button.
  await page.getByRole('button', { name: T.reach.consent.stop.button }).click();
  await expect(page.getByLabel(T.reach.consent.stop.reason)).toBeVisible();
  await expect(page.getByRole('button', { name: T.reach.consent.stop.confirm })).toHaveCSS('min-height', '44px');
  // Or record what the person agreed to: nothing is ticked beforehand.
  await page.getByRole('button', { name: T.reach.consent.grant.button }).click();
  const kinds = page.getByRole('group', { name: T.reach.consent.grant.what }).getByRole('checkbox');
  expect(await kinds.count()).toBeGreaterThan(0);
  for (const k of await kinds.all()) await expect(k).not.toBeChecked();
  await expect(page.getByRole('button', { name: T.reach.consent.grant.confirm })).toHaveCSS('min-height', '44px');
  // Messages: the masked number keeps its direction in Arabic.
  await expect(page.locator('.reach-contact bdi').first()).toHaveCSS('direction', 'ltr');
  // A reply from the family is an incoming bubble (tile colours, the start corner squared) with its own text direction.
  const bubble = page.locator('.reach-reply .reach-bubble').first();
  await expect(bubble).toContainText(T.reach.messages.reply);
  await expect(bubble).toHaveCSS('background-color', 'rgb(251, 247, 240)');
  await expect(bubble.locator('.reach-bubble-text')).toHaveCSS('direction', 'rtl');
  // An older reply's picture opens on click (a 44 px button); its video was not kept and says so.
  const media = page.locator('.reach-reply .reach-bubble').nth(1);
  await expect(media.getByRole('button', { name: T.reach.messages.mediaOpen })).toHaveCSS('min-height', '44px');
  await expect(media).toContainText(T.reach.messages.mediaRefused);
  // The staff reply box sits under it: hours left, the quiet hours warning above a 44 px Send.
  const box = page.locator('[data-reply-box]');
  await expect(box).toContainText(T.reach.messages.hoursLeft.replace('{hours}', '20'));
  await expect(box).toContainText(T.reach.messages.quietWarning);
  await box.getByLabel(T.reach.messages.replyLabel).fill(lang === 'ar' ? 'موعد التوزيع القادم يوم الأحد في المركز.' : 'The next distribution is on Sunday at the centre.');
  await expect(box.getByRole('button', { name: T.reach.messages.send })).toHaveCSS('min-height', '44px');

  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.reach-block h2, .reach-block h3, .reach-history li, .badge, .reach-why, [role="tab"], button');
  await expectFocusVisible(page, head.getByRole('button', { name: T.reach.id.resend }));
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `household-reach-${lang}-${vp(page)}`, { fullPage: true });

  // Send an email: staff see it as the family will, before they press Send.
  await page.getByRole('button', { name: T.reach.email.title }).click();
  const form = page.getByRole('form', { name: T.reach.email.title });
  await form.getByLabel(T.reach.email.which).selectOption('Office hours');
  await expect(form.frameLocator('iframe').locator('h1')).toBeVisible();
  await expect(form.getByRole('button', { name: T.reach.email.send })).toBeEnabled();
  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.reach-email label, .reach-email button, .reach-email p');
  // not snap(): Playwright never calls a page idle once this frame is in it, though every request is done; the snap above already froze the page
  if (process.platform === 'linux') await expect(form).toHaveScreenshot(`household-email-${lang}-${vp(page)}.png`);
});

function vp(page: { viewportSize(): { width: number } | null }): 'desktop' | 'mobile' {
  return (page.viewportSize()?.width ?? 1440) < 600 ? 'mobile' : 'desktop';
}
