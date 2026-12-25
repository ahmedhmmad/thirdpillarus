import { expect } from '@playwright/test';
import ar from '../../../../packages/shared/src/i18n/ar.json' with { type: 'json' };
import en from '../../../../packages/shared/src/i18n/en.json' with { type: 'json' };
import { adminMe, countries, GZ, mockApi } from '../helpers';
import { expectContrast, expectFocusVisible } from './a11y';
import { expectNoClippedText, expectNoPageOverflow, expectReadsInOrder, forEachLook, snap, withLang } from './visual';

const base = { before: null, after: null, userId: null, requestId: null, rowId: null, reason: null, context: null };
const AUDIT = {
  items: [
    { ...base, id: '5', at: '2026-12-10T10:00:00Z', tableName: 'countries', rowId: GZ, action: 'UPDATE', after: { settings: '***' }, changedFields: ['settings', 'locked_at'], userId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', kind: 'row', reason: 'Rate change' },
    { ...base, id: '4', at: '2026-12-10T09:00:00Z', tableName: 'users', action: 'INSERT', changedFields: ['email'], kind: 'row' },
    { ...base, id: '3', at: '2026-12-10T08:00:00Z', tableName: 'users', action: 'DELETE', changedFields: null, kind: 'row' },
    { ...base, id: '2', at: '2026-12-10T07:00:00Z', tableName: null, action: 'override', changedFields: null, kind: 'business', context: { token: '***' } },
  ],
  nextCursor: 'next',
};

forEachLook('audit', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  await mockApi(page, withLang(adminMe, lang), { 'GET /api/audit': AUDIT, 'GET /api/countries': countries });
  await page.goto('/audit');
  await expect(page.locator('.page-header h1')).toHaveText(T.audit.title);
  await expect(page.locator('.page-header .eyebrow')).toHaveText(T.nav.admin);

  // The table sits in a card, scrolling inside its wrapper on phones.
  const wrap = page.locator('.card .table-wrap');
  await expect(wrap).toHaveCSS('overflow-x', 'auto');
  const rows = wrap.locator('tbody tr');
  await expect(rows).toHaveCount(4);
  if (vp === 'mobile') {
    const { scroll, client } = await wrap.evaluate((e) => ({ scroll: e.scrollWidth, client: e.clientWidth }));
    expect(scroll, 'the table scrolls inside its wrapper').toBeGreaterThan(client);
  }

  // The time never wraps and keeps its language's order: in Arabic the day, month, year, time and zone label read
  // right to left (Latin digits inside), not forced into one LTR run. The action is a badge by kind; changed fields are chips.
  await expect(rows.first().locator('.au-when')).toHaveCSS('white-space', 'nowrap');
  const when = rows.first().locator('.au-when bdi');
  await expect(when).toHaveCSS('direction', lang === 'ar' ? 'rtl' : 'ltr');
  // 10:00Z is 12:00 in Gaza; the zone label follows when the viewer's zone differs.
  const zone = (await when.textContent())?.includes('(') ? [lang === 'ar' ? 'بتوقيت غزة' : 'Gaza time'] : [];
  await expectReadsInOrder(page, when, [...(lang === 'ar' ? ['10', 'ديسمبر', '2026', '12:00'] : ['10', 'Dec', '2026', '12:00']), ...zone]);
  const update = rows.first().locator('.badge');
  await expect(update).toHaveText('UPDATE');
  await expect(update).toHaveClass(/tone-warn/);
  await expect(update).toHaveCSS('background-color', 'rgb(251, 235, 211)');
  await expect(rows.nth(1).locator('.badge')).toHaveClass(/tone-info/);
  await expect(rows.nth(2).locator('.badge')).toHaveClass(/tone-danger/);
  await expect(rows.nth(3).locator('.badge')).toHaveClass(/tone-neutral/);
  await expect(rows.first().locator('.chip')).toHaveText(['settings', 'locked_at']);
  // Masked values keep their asterisks and read slate.
  const masked = rows.nth(3).locator('.au-masked');
  await expect(masked).toContainText('***');
  await expect(masked).toHaveCSS('color', 'rgb(74, 80, 104)');

  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.table td, .badge, .chip');
  await expectContrast(page, 'main.app-main *');
  await expectFocusVisible(page, page.getByRole('button', { name: T.common.loadMore, exact: true }));
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `audit-${lang}-${vp}`);
});

// Misuse alerts: the second tab of the same page, for a System Admin only.
const person = { nameEn: 'Rana Saleh', nameAr: 'رنا صالح' };
const admin = { nameEn: 'Omar Nasser', nameAr: 'عمر ناصر' };
const alert = { id: 'a1', countryId: GZ, person, aboutYou: false, signal: 'opens', count: 61, limit: 60, from: '2026-12-10T10:00:00Z', to: '2026-12-10T11:00:00Z', createdAt: '2026-12-10T10:30:00Z', reviewedAt: null, reviewedBy: null, note: null };
const ALERTS = {
  items: [
    alert,
    { ...alert, id: 'a2', person: admin, aboutYou: true, signal: 'export_rows', count: 1240, limit: 500, from: '2026-12-08T09:15:00Z', to: '2026-12-09T09:15:00Z', createdAt: '2026-12-09T09:15:00Z' },
    { ...alert, id: 'a3', signal: 'off_hours', count: 7, limit: 5, from: '2026-12-07T20:00:00Z', to: '2026-12-08T04:00:00Z', createdAt: '2026-12-08T00:15:00Z', reviewedAt: '2026-12-08T08:00:00Z', reviewedBy: admin, note: 'Evening before a distribution' },
  ],
  nextCursor: null,
};
const DETAIL = {
  ...ALERTS.items[2], more: false, opensKept: true,
  events: [
    { at: '2026-12-08T00:10:00Z', kind: 'csv_families', refCode: null, rows: 12 },
    { at: '2026-12-08T00:05:00Z', kind: 'id', refCode: 'TP-GZ-01482', rows: null },
    { at: '2026-12-07T23:50:00Z', kind: 'open', refCode: 'TP-GZ-01482', rows: null },
    { at: '2026-12-07T23:40:00Z', kind: 'open', refCode: null, rows: null },
  ],
};

forEachLook('audit-alerts', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  await mockApi(page, withLang(adminMe, lang), { 'GET /api/audit': AUDIT, 'GET /api/alerts': ALERTS, 'GET /api/alerts/a1': { ...DETAIL, ...alert }, 'GET /api/alerts/a3': DETAIL, 'GET /api/countries': countries });
  await page.goto('/audit');
  await page.getByRole('tab', { name: T.audit.tabs.alerts }).click();
  const rows = page.locator('.table tbody tr');
  await expect(rows).toHaveCount(3);
  await expect(rows.first().locator('.badge')).toHaveClass(/tone-warn/);
  await expect(rows.nth(2).locator('.badge')).toHaveClass(/tone-neutral/);
  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.table td, .badge, [role="tab"]');
  await expectContrast(page, 'main.app-main *');
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `audit-alerts-${lang}-${vp}`);

  await rows.first().getByRole('button', { name: T.audit.alerts.open, exact: true }).click();
  await expect(page.getByRole('button', { name: T.audit.alerts.review })).toHaveCSS('min-height', '44px');
  await expect(page.locator('.table tbody tr')).toHaveCount(4);
  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.au-alert p, .au-alert h2, .au-alert h3, .au-alert button, .table td');
  await expectContrast(page, 'main.app-main *');
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `audit-alert-${lang}-${vp}`, { fullPage: true });

  await page.goto('/audit?tab=alerts&alert=a3');
  await expect(page.getByText('Evening before a distribution')).toBeVisible();
  await expect(page.getByRole('button', { name: T.audit.alerts.review })).toHaveCount(0);
});
