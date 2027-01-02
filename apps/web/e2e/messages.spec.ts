import { expect, test, type Request } from '@playwright/test';
import ar from '../../../packages/shared/src/i18n/ar.json' with { type: 'json' };
import en from '../../../packages/shared/src/i18n/en.json' with { type: 'json' };
import { adminMe, caseWorkerMe, GZ, mockApi } from './helpers';
import { expectContrast } from './visual/a11y';
import { expectNoClippedText, expectNoPageOverflow, FIXED_NOW, snap, withLang, type Lang } from './visual/visual';

const manager = { ...adminMe, name_en: 'Manager', countries: [{ countryId: GZ, code: 'GZ', roles: ['country_manager'], permissions: ['dashboard', 'messages', 'messaging_settings'] }] };
const T = en.messages;

const m = (id: string, over: Record<string, unknown> = {}) => ({
  id, maskedPhone: '+970 59 ••• 4412', purpose: 'application_received', channel: 'whatsapp', status: 'delivered', suppressReason: null, holdReason: null, notBefore: null,
  outcomeUnknown: false, costMicros: 5000, estCostMicros: null, language: 'ar', invitation: false, householdRef: 'TP-GZ-00418', fallbackOf: null,
  createdAt: '2026-12-11T08:00:00.000Z', sentAt: '2026-12-11T08:00:05.000Z', final: true, canResend: true, canSendOtherChannel: true, ...over,
});
const SENT = [
  m('s1', { status: 'read', purpose: 'approval_digital_id', maskedPhone: '+970 59 ••• 1180', householdRef: 'TP-GZ-00502', costMicros: 6200 }),
  m('s2', { status: 'delivered', channel: 'sms', purpose: 'distribution_reminder', maskedPhone: '+970 56 ••• 2297', householdRef: 'TP-GZ-00377', language: 'en', costMicros: 38000 }),
  m('s3', { status: 'sent', purpose: 'invitation', invitation: true, householdRef: null, maskedPhone: '+970 59 ••• 7731', costMicros: null }),
];
const ATTENTION = [
  m('a1', { status: 'failed', purpose: 'approval_digital_id', maskedPhone: '+970 59 ••• 4412', costMicros: 0 }),
  m('a2', { status: 'awaiting_investigation', outcomeUnknown: true, final: false, canResend: false, canSendOtherChannel: false, purpose: 'additional_document', maskedPhone: '+970 59 ••• 9054', householdRef: 'TP-GZ-00119' }),
  m('a3', { status: 'suppressed', suppressReason: 'duplicate_recent', canResend: false, canSendOtherChannel: false, purpose: 'distribution_reminder', maskedPhone: '+970 56 ••• 0312', householdRef: 'TP-GZ-00266', costMicros: null, sentAt: null }),
];
const detailOf = (row: ReturnType<typeof m>) => ({ ...row, lastError: null, timeline: [
  { at: row.createdAt, kind: 'queued' },
  ...(row.sentAt ? [{ at: row.sentAt, kind: 'handed_over', channel: row.channel }, { at: '2026-12-11T08:00:12.000Z', kind: 'status', status: row.status === 'awaiting_investigation' ? 'accepted' : row.status }] : []),
] });
const TEMPLATES = [
  { contentSid: 'HXa', name: 'invitation_ar', language: 'ar', variables: ['1'], whatsappState: 'approved', usedFor: [{ purpose: 'invitation', language: 'ar' }] },
  { contentSid: 'HXb', name: 'invitation_en', language: 'en', variables: ['1'], whatsappState: 'pending', usedFor: [{ purpose: 'invitation', language: 'en' }] },
  { contentSid: 'HXc', name: 'received_en', language: 'en', variables: [], whatsappState: 'rejected', usedFor: [] },
];
const REPLIES = [
  { id: '9', maskedPhone: '+970 59 ••• 4412', channel: 'whatsapp', body: 'شكرا لكم', receivedAt: '2026-12-11T09:00:00.000Z', unknownNumber: false, assignable: true, earlierIds: ['7'] },
  { id: '8', maskedPhone: '+970 59 ••• 6620', channel: 'sms', body: 'Who is this?', receivedAt: '2026-12-10T09:00:00.000Z', unknownNumber: true, assignable: true, earlierIds: [] },
  { id: '7', maskedPhone: '+970 59 ••• 4412', channel: 'whatsapp', body: 'متى التوزيع القادم؟', receivedAt: '2026-12-09T09:00:00.000Z', unknownNumber: false, assignable: true, earlierIds: [] },
  { id: '6', maskedPhone: '+970 56 ••• 2297', channel: 'sms', body: 'Received, thank you', receivedAt: '2026-12-08T09:00:00.000Z', unknownNumber: false, assignable: false, earlierIds: [] },
];
const HOUSEHOLDS = [
  { id: 'hh1', refCode: 'TP-GZ-00418', head: { nameAr: 'سارة علي', nameEn: 'Sara Ali' }, familyType: null, dependents: 3, programs: [], zakat: null, status: 'active', approvedAt: null },
  { id: 'hh2', refCode: 'TP-GZ-00502', head: { nameAr: 'منى حسن', nameEn: 'Mona Hassan' }, familyType: null, dependents: 2, programs: [], zakat: null, status: 'active', approvedAt: null },
];
const TYPES = [
  { purpose: 'invitation', enabled: true, timing: 'immediate', templateMapped: true },
  { purpose: 'application_received', enabled: true, timing: 'immediate', templateMapped: true },
  { purpose: 'approval_digital_id', enabled: true, timing: 'next_morning', templateMapped: true },
  { purpose: 'distribution_reminder', enabled: false, timing: 'd2', repeat: 'day', templateMapped: true },
  { purpose: 'waiting_list', enabled: false, timing: 'immediate', templateMapped: false },
  { purpose: 'not_approved', enabled: false, timing: 'next_morning', templateMapped: true },
  { purpose: 'additional_document', enabled: false, timing: 'immediate', templateMapped: true },
];
const SUMMARY = { sent: 1486, delivered: 1397, failed: 89, whatsapp: 1055, sms: 431, costMicros: 86_400_000, sentByPurpose: { application_received: 31, approval_digital_id: 142, distribution_reminder: 360, invitation: 27 }, quietStart: '21:00', quietEnd: '07:00', paused: false, providers: { whatsapp: 'connected', sms: 'connected' } };
const byTab = (r: Request) => {
  const tab = new URL(r.url()).searchParams.get('tab');
  return { items: tab === 'attention' ? ATTENTION : tab === 'queued' ? [] : SENT, nextCursor: null };
};
/** An email a System Admin made, which staff send by hand. */
const OWN = {
  id: 'e1111111-1111-4111-8111-111111111111', name: 'Office hours', hidden: false,
  texts: {
    en: { subject: 'New office hours', heading: 'New office hours', body: 'Our office is open from 9:00 to 14:00, Sunday to Thursday.\n\nIf you have questions, message us on WhatsApp[ or call {phone}].' },
    ar: { subject: 'مواعيد المكتب الجديدة', heading: 'مواعيد المكتب الجديدة', body: 'المكتب مفتوح من 9:00 إلى 14:00، من الأحد إلى الخميس.\n\nللاستفسار راسلونا عبر واتساب[ أو اتصلوا على {phone}].' },
  },
};
const routes = {
  'GET /api/messages': byTab,
  'GET /api/messages/summary': SUMMARY,
  'GET /api/messages/replies': { items: REPLIES, nextCursor: null },
  'GET /api/messaging/templates': TEMPLATES,
  'GET /api/messaging/email-texts': [{ id: 'w1', purpose: 'custom', templateId: OWN.id, version: 2, texts: OWN.texts, editedByName: { nameEn: 'Mona Adel', nameAr: 'منى عادل' }, editedAt: '2026-12-10T09:00:00.000Z', approvedByName: { nameEn: 'Mona Adel', nameAr: 'منى عادل' }, inUseFrom: '2026-12-10T10:00:00.000Z' }],
  'GET /api/messaging/email-templates': [OWN],
  'GET /api/messaging/types': TYPES,
  'GET /api/households': { items: HOUSEHOLDS, nextCursor: null },
  ...Object.fromEntries([...SENT, ...ATTENTION].map((row) => [`GET /api/messages/${row.id}`, detailOf(row)])),
};

test('a user without the messages permission has no Messages link and the page names the missing permission', async ({ page }) => {
  const seen = await mockApi(page, caseWorkerMe, routes);
  await page.goto('/');
  await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: en.nav.messages })).toHaveCount(0);
  await page.goto('/messages');
  await expect(page.getByRole('alert')).toBeVisible();
  expect(seen.filter((r) => r.path.startsWith('/api/messages'))).toHaveLength(0);
});

test('Messages opens from the sidebar; each tab asks the API for its own list in the working country', async ({ page }) => {
  const seen = await mockApi(page, manager, routes);
  await page.goto('/');
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: en.nav.messages }).click();
  await expect(page).toHaveURL(/\/messages$/);
  await expect(page.getByRole('row').filter({ hasText: 'TP-GZ-00502' })).toContainText(T.status.read);
  await page.getByRole('tab', { name: T.tabs.attention }).click();
  await expect(page.getByRole('row').filter({ hasText: 'TP-GZ-00119' })).toContainText(T.awaiting);
  const list = seen.filter((r) => r.path.startsWith('/api/messages?'));
  expect(list.map((r) => new URL(r.path, 'http://x').searchParams.get('tab'))).toEqual(['sent', 'attention']);
  expect(list.every((r) => r.headers['x-country-id'] === GZ)).toBe(true);
});

test('on a phone the page does not scroll sideways; the table scrolls in its own box', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockApi(page, manager, routes);
  await page.goto('/messages');
  await expect(page.locator('.msg-row')).toHaveCount(3);
  await expectNoPageOverflow(page);
});

test('a failed message opens with its timeline and can be sent again; an unconfirmed one offers no resend', async ({ page }) => {
  const seen = await mockApi(page, manager, { ...routes, 'POST /api/messages/a1/resend': { outboxId: 'n1', status: 'queued' } });
  await page.goto('/messages');
  await page.getByRole('tab', { name: T.tabs.attention }).click();
  await page.getByRole('row').filter({ hasText: 'TP-GZ-00119' }).getByRole('button', { name: new RegExp(T.detail.open) }).click();
  await expect(page.getByText(T.actions.notFinal)).toBeVisible();
  await expect(page.getByRole('button', { name: T.actions.resend })).toHaveCount(0);
  await page.getByRole('row').filter({ hasText: 'TP-GZ-00418' }).getByRole('button', { name: new RegExp(T.detail.open) }).click();
  await page.getByRole('button', { name: T.actions.resend }).click();
  await expect(page.getByText(T.actions.queued)).toBeVisible();
  expect(seen.find((r) => r.path === '/api/messages/a1/resend')?.body).toMatchObject({ actionId: expect.stringMatching(/^[0-9a-f-]{36}$/) });
});

test('templates show the WhatsApp approval state with an Edit in Twilio link that leaves the app, and the email beside it', async ({ page }) => {
  await mockApi(page, manager, routes);
  await page.goto('/messages');
  await page.getByRole('link', { name: T.editTemplates }).click();
  await expect(page).toHaveURL(/\/messages\?tab=templates$/);
  const whatsapp = page.getByRole('region', { name: T.templates.whatsapp });
  await expect(whatsapp.locator('.tp-tile').filter({ hasText: 'invitation_en' })).toContainText(T.templates.states.pending);
  await expect(page.getByRole('region', { name: en.emailTemplates.card })).toContainText('Apply For Assistance with Third Pillar Charity');
  const link = page.getByRole('link', { name: T.templates.edit }).first();
  await expect(link).toHaveAttribute('href', 'https://console.twilio.com/us1/develop/sms/content-template-builder');
  await expect(link).toHaveAttribute('rel', /noopener/);
});

for (const lang of ['en', 'ar'] as const satisfies readonly Lang[]) {
  test.describe(`messages ${lang} 1280`, () => {
    test.use({ viewport: { width: 1280, height: 900 }, locale: lang === 'ar' ? 'ar-EG' : 'en-US', timezoneId: 'UTC' });
    test(`messages ${lang} 1280 @visual`, async ({ page }) => {
      const L = (lang === 'ar' ? ar : en) as typeof en;
      await page.clock.setFixedTime(new Date(FIXED_NOW));
      await page.addInitScript((l) => localStorage.setItem('bms.lang', l), lang);
      await mockApi(page, withLang(manager, lang), routes);
      await page.goto('/messages');
      await expect(page.locator('.page-header h1')).toHaveText(L.messages.title);
      await expect(page.locator('.msg-row')).toHaveCount(3);
      await expect(page.locator('.msg-type')).toHaveCount(7);
      const check = async () => {
        await expectNoPageOverflow(page);
        await expectNoClippedText(page, '.msg-page .card *:not(.msg-sr), .msg-page .badge, .msg-filters *');
        await expectContrast(page, 'main.app-main *');
      };
      await check();
      await snap(page, `messages-sent-${lang}-1280`, { fullPage: true });
      await page.getByRole('tab', { name: L.messages.tabs.attention }).click();
      await expect(page.locator('.msg-row')).toHaveCount(3);
      await page.locator('.msg-row').first().getByRole('button').click();
      await expect(page.locator('.msg-detail .msg-timeline li')).toHaveCount(3);
      await check();
      await snap(page, `messages-attention-${lang}-1280`, { fullPage: true });
      await page.getByRole('link', { name: L.messages.editTemplates }).click();
      // the approval email: its code is drawn after the page, and the frames take the height of their email
      await page.getByRole('button', { name: L.messages.purpose.approval_digital_id }).click();
      await expect(page.locator('iframe[srcdoc*="data:image/png"]')).toHaveCount(2);
      await expect(page.frameLocator('iframe').first().locator('h1')).toBeVisible();
      await check();
      await snap(page, `messages-templates-${lang}-1280`, { fullPage: true });
      await page.getByRole('button', { name: L.messages.purpose.waiting_list }).click();
      await page.getByRole('button', { name: L.emailTemplates.edit }).click();
      await page.getByLabel(L.emailTemplates.f.end).first().fill('Call {phone}');
      await expect(page.getByRole('alert')).toBeVisible();
      await expect(page.frameLocator('iframe').first().getByText('Call')).toBeVisible();
      await check();
      await snap(page, `messages-templates-edit-${lang}-1280`, { fullPage: true });
      // an email made here: no WhatsApp card, and the form for another one
      await page.getByRole('button', { name: OWN.name }).click();
      await page.getByRole('button', { name: L.emailTemplates.own.new }).click();
      await expect(page.getByLabel(L.emailTemplates.own.name)).toBeFocused();
      await expect(page.getByRole('region', { name: L.messages.templates.whatsapp })).toHaveCount(0);
      await expect(page.frameLocator('iframe').first().locator('h1')).toBeVisible();
      await check();
      await snap(page, `messages-templates-own-${lang}-1280`, { fullPage: true });
      await page.getByRole('link', { name: L.messages.templates.back }).click();
      // Replies to assign (Task 9): a shared number's earlier reply is offered unticked
      await page.getByRole('tab', { name: L.messages.tabs.replies }).click();
      const assign = page.locator('.msg-assign');
      await expect(assign.locator('tbody > tr')).toHaveCount(3);
      await assign.getByRole('button', { name: L.messages.assign.open }).first().click();
      await assign.getByLabel(L.messages.assign.search).fill('TP-GZ');
      await assign.getByLabel(L.messages.assign.household, { exact: true }).selectOption('hh1');
      await expect(assign.getByRole('checkbox')).not.toBeChecked();
      await check();
      // The sidebar is sticky, so a full-page picture depends on where the clicks above left the scroll: start from the top.
      await page.evaluate(() => window.scrollTo(0, 0));
      await snap(page, `messages-replies-${lang}-1280`, { fullPage: true });
    });
  });
}
