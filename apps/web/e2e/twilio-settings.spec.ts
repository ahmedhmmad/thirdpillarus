import { expect, test } from '@playwright/test';
import ar from '../../../packages/shared/src/i18n/ar.json' with { type: 'json' };
import en from '../../../packages/shared/src/i18n/en.json' with { type: 'json' };
import { adminMe, caseWorkerMe, GZ, mockApi } from './helpers';
import { FIXED_NOW, expectNoClippedText, expectNoPageOverflow, snap, withLang, type Lang } from './visual/visual';
import { expectContrast } from './visual/a11y';

const sysAdmin = { ...adminMe, countries: [{ countryId: GZ, code: 'GZ', roles: ['system_admin'], permissions: ['dashboard', 'users', 'messaging_settings'] }] };
const T = en.messaging;

const settings = {
  configVersion: 3, accountSid: `AC${'a'.repeat(32)}`, apiKeySid: `SK${'b'.repeat(32)}`,
  apiKeySecretMask: '1234', authTokenMask: '5678', turnstileSiteKey: null, turnstileSecretMask: null,
  globalPaused: true, lastValidatedAt: '2026-12-12T09:00:00.000Z', lastSyncedAt: '2026-12-12T09:01:00.000Z', lastError: null,
  history: [{ id: '7', configVersion: 2, activatedAt: '2026-12-11T09:00:00.000Z', activatedByName: 'Sara' }],
  senders: [
    { sid: 'MGaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', kind: 'whatsapp', address: 'whatsapp:+970500000000', state: 'available', lastSeenAt: '2026-12-12T09:01:00.000Z' },
    { sid: 'PNbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', kind: 'sms_number', address: '+970500000001', state: 'available', lastSeenAt: '2026-12-12T09:01:00.000Z' },
  ],
  templates: [
    { contentSid: 'HXaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', name: 'invitation_en', language: 'en', variables: ['1'], body: 'Hello', whatsappState: 'approved', lastSeenAt: '2026-12-12T09:01:00.000Z' },
    { contentSid: 'HXbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', name: 'received_en', language: 'en', variables: [], body: null, whatsappState: 'rejected', lastSeenAt: '2026-12-12T09:01:00.000Z' },
    { contentSid: 'HXcccccccccccccccccccccccccccccccc', name: 'invitation_ar', language: 'ar', variables: ['1'], body: 'مرحبا', whatsappState: 'approved', lastSeenAt: '2026-12-12T09:01:00.000Z' },
  ],
  countries: [{ countryId: GZ, code: 'GZ', whatsappSenderSid: 'MGaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', smsSenderSid: 'PNbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', mappings: [
    { purpose: 'invitation', language: 'en', contentSid: 'HXaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' },
    { purpose: 'invitation', language: 'ar', contentSid: 'HXcccccccccccccccccccccccccccccccc' },
    { purpose: 'application_received', language: 'en', contentSid: 'HXbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' },
  ] }],
  flags: [{ countryId: GZ, purpose: 'application_received', language: 'en', kind: 'template', ref: 'HXbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', state: 'rejected' }],
};
const routes = { 'GET /api/messaging/settings': settings };

test('a Case Worker has no Messaging tab and /settings/messaging names the missing permission', async ({ page }) => {
  const seen = await mockApi(page, caseWorkerMe, routes);
  await page.goto('/countries');
  await expect(page.getByRole('navigation', { name: 'Admin and settings' }).getByRole('link', { name: T.title })).toHaveCount(0);
  await page.goto('/settings/messaging');
  await expect(page.getByRole('alert')).toBeVisible();
  expect(seen.filter((r) => r.path.startsWith('/api/messaging'))).toHaveLength(0);
});

test('the System Admin opens Messaging from the tab row; the page starts Paused and masks secrets', async ({ page }) => {
  await mockApi(page, sysAdmin, routes);
  await page.goto('/users');
  await page.getByRole('navigation', { name: 'Admin and settings' }).getByRole('link', { name: en.nav.messaging }).click();
  await expect(page).toHaveURL(/\/settings\/messaging$/);
  await expect(page.getByRole('switch', { name: T.pause.switchLabel })).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByText('…1234')).toBeVisible();
  await expect(page.getByLabel(T.credentials.apiKeySecret)).toHaveValue('');
});

test('a 409 config_changed on save names the other admin and asks to reload', async ({ page }) => {
  await mockApi(page, sysAdmin, routes);
  await page.route('**/api/messaging/settings/credentials', (route) => route.fulfill({ status: 409, json: { error: 'config_changed', message: 'x', params: { at: '2026-12-12T09:30:00.000Z', byName: null } } }));
  await page.goto('/settings/messaging');
  await page.getByLabel(T.credentials.apiKeySecret).fill('new-secret-value');
  await page.getByRole('button', { name: T.credentials.save }).click();
  await expect(page.getByRole('alert')).toContainText(`${T.anotherAdmin} changed the messaging settings at`);
  await expect(page.getByRole('alert')).toContainText('Reload the page');
});

test('flagged mappings show their reason and stay selected; Test message asks before it sends', async ({ page }) => {
  const seen = await mockApi(page, sysAdmin, { ...routes, 'POST /api/messaging/settings/test-message': { ok: true } });
  await page.goto('/settings/messaging');
  await page.getByRole('tab', { name: T.tabs.mappings }).click();
  await expect(page.locator('.ms-flag')).toContainText(T.states.rejected);
  await expect(page.getByLabel(`${T.purposes.application_received} (${T.languages.en})`)).toHaveValue('HXbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
  await page.getByRole('button', { name: T.testMessage.open }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel(T.testMessage.number).fill('+970 599 123 456');
  await dialog.getByRole('button', { name: T.testMessage.review }).click();
  await expect(dialog).toContainText('+970599123456');
  await expect(dialog).toContainText('Twilio will charge');
  expect(seen.filter((r) => r.path.endsWith('/test-message'))).toHaveLength(0);
  await dialog.getByRole('button', { name: T.testMessage.send }).click();
  await expect(dialog).toContainText(T.testMessage.sent);
  expect(seen.find((r) => r.path.endsWith('/test-message'))?.body).toEqual({ number: '+970599123456', countryId: GZ, purpose: 'invitation', channel: 'whatsapp', confirm: true });
});

for (const lang of ['en', 'ar'] as const satisfies readonly Lang[]) {
  test.describe(`messaging settings ${lang} 1280`, () => {
    test.use({ viewport: { width: 1280, height: 900 }, locale: lang === 'ar' ? 'ar-EG' : 'en-US', timezoneId: 'UTC' });
    test(`messaging settings ${lang} 1280 @visual`, async ({ page }) => {
      const L = (lang === 'ar' ? ar : en) as typeof en;
      await page.clock.setFixedTime(new Date(FIXED_NOW));
      await page.addInitScript((l) => localStorage.setItem('bms.lang', l), lang);
      await mockApi(page, withLang(sysAdmin, lang), routes);
      await page.goto('/settings/messaging');
      await expect(page.locator('.page-header h1')).toHaveText(L.messaging.title);
      await expect(page.getByText('…1234')).toBeVisible();
      await expectNoPageOverflow(page);
      await expectNoClippedText(page, '.ms-page .card *, .ms-page .badge');
      await expectContrast(page, 'main.app-main *');
      await snap(page, `messaging-credentials-${lang}-1280`, { fullPage: true });
      await page.getByRole('tab', { name: L.messaging.tabs.mappings }).click();
      await expect(page.locator('.ms-flag')).toHaveCount(1);
      await expectNoPageOverflow(page);
      await expectNoClippedText(page, '.ms-page .card *, .ms-page .badge');
      await expectContrast(page, 'main.app-main *');
      await snap(page, `messaging-mappings-${lang}-1280`, { fullPage: true });
    });
  });
}
