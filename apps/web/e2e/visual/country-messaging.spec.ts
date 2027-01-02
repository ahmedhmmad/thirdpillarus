import { expect } from '@playwright/test';
import ar from '../../../../packages/shared/src/i18n/ar.json' with { type: 'json' };
import en from '../../../../packages/shared/src/i18n/en.json' with { type: 'json' };
import { dashboard, figures, fullMe, RECENT } from '../dashboard-fixtures';
import { adminMe, countries, GZ, mockApi } from '../helpers';
import { expectContrast } from './a11y';
import { expectNoClippedText, expectNoPageOverflow, forEachLook, snap, withLang } from './visual';

// The Phase 4b screens of Task 17: the Messaging & public section of a country's settings, the Messaging view of Needs review, and the
// dashboard's messaging tiles. They follow the staff screens (cards, tiles, pills, tokens); checked in en and ar at desktop and mobile widths.
const gaza = { ...countries.items[0]!, settings: { applicationsOpen: true, helpline: '+970 59 000 0000', quietStart: '21:00', quietEnd: '07:00', messagingPaused: false, monthlyBudgetUsd: 40 } };

forEachLook('country-messaging', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  await mockApi(page, withLang(adminMe, lang), { 'GET /api/countries': { items: [gaza], nextCursor: null } });
  await page.goto('/countries');
  await page.getByRole('button', { name: T.countries.one.messages, exact: true }).click();
  const form = page.getByRole('form', { name: T.countries.reach.title });
  await expect(form).toBeVisible();
  await expect(form.getByLabel(T.countries.reach.messagingPaused)).not.toBeChecked();
  await expect(form.getByRole('button', { name: T.countries.reach.save })).toHaveCSS('min-height', '44px');
  await expect(form.locator('.ct-group')).toHaveCount(3);
  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.ct-reach h2, .ct-reach legend, .ct-reach label, .ct-reach .ct-hint, .ct-reach button');
  await expectContrast(page, 'main.app-main *');
  await snap(page, `country-messaging-${lang}-${vp}`, { fullPage: true });

  await page.getByRole('button', { name: T.countries.one.safety, exact: true }).click();
  const alerts = page.getByRole('form', { name: T.countries.alerts.title });
  await expect(alerts.getByLabel(T.countries.alerts.alertOpensPerHour)).toHaveValue('60');
  await expect(alerts.locator('.field .ct-hint')).toHaveCount(7);
  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.ct-section:not([hidden]) h2, .ct-section:not([hidden]) label, .ct-section:not([hidden]) .ct-hint');
  await expectContrast(page, 'main.app-main *');
  await snap(page, `country-safety-${lang}-${vp}`, { fullPage: true });
});

const manager = { ...adminMe, countries: [{ countryId: GZ, code: 'GZ', roles: ['country_manager'], permissions: ['dashboard', 'beneficiaries', 'records', 'messages', 'approve_overrides'] }] };
const items = [
  { kind: 'template_not_approved', key: 'invitation/ar', action: 'open_messaging_settings', actionAllowed: false, params: { purpose: 'invitation', language: 'ar', state: 'rejected' } },
  { kind: 'sender_missing', key: 'whatsapp', action: 'open_messaging_settings', actionAllowed: false, params: { channel: 'whatsapp', sender: 'XE0a1b2c', state: 'removed' } },
  { kind: 'awaiting_investigation', key: 'm1', action: 'open_messages', actionAllowed: true, params: { channel: 'sms', purpose: 'invitation', recipient: 'invitation', reason: 'ambiguous_candidates' } },
  { kind: 'consent_exception', key: 'shared_across_households', action: 'open_consent_followup', actionAllowed: true, params: { exceptionKind: 'shared_across_households', count: 3 } },
  { kind: 'budget_warning', key: '2026-12', action: 'open_country_settings', actionAllowed: false, params: { usedUsd: 34.2, budgetUsd: 40, percent: 85, exhausted: false } },
];

forEachLook('review-messaging', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  await mockApi(page, withLang(manager, lang), { 'GET /api/review/messaging': { items, moreMessages: false } });
  await page.goto(`/review?view=messaging&country=${GZ}`);
  await expect(page.getByTestId('messaging-review-item')).toHaveCount(5);
  await expect(page.getByTestId('messaging-consent_exception').getByRole('link', { name: T.review.messaging.actions.open_consent_followup })).toHaveAttribute('href', '/consent-exceptions');
  await expect(page.getByTestId('messaging-template_not_approved')).toContainText(T.review.messaging.askAdmin.open_messaging_settings);
  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.rv-page h1, .rv-page h2, .rv-page h3, .rv-page .badge, .rv-page a, .rv-page .rv-meta');
  await expectContrast(page, 'main.app-main *');
  await snap(page, `review-messaging-${lang}-${vp}`, { fullPage: true });
});

forEachLook('dashboard-messaging', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  const reach = { month: '2026-12', countries: [], combined: { messagesSent: 1284, messagesFailed: 37, spendUsd: 18.65, invitationsSent: 212, invitationsSubmitted: 96, publicApplicationsAwaiting: 14 } };
  await mockApi(page, withLang(fullMe, lang), { 'GET /api/dashboard': dashboard({ figures: figures({}) }), 'GET /api/dashboard/recent': RECENT, 'GET /api/dashboard/messaging': reach });
  await page.goto('/');
  await expect(page.getByTestId('reach-tiles').locator('.dash-kpi')).toHaveCount(6);
  await expect(page.getByTestId('reach-tiles')).toContainText(T.dashboard.reach.publicAwaiting);
  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '[data-testid="reach-tiles"] *');
  await expectContrast(page, 'main.app-main *');
  await snap(page, `dashboard-messaging-${lang}-${vp}`, { fullPage: true });
});
