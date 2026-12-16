import { expect } from '@playwright/test';
import ar from '../../../../packages/shared/src/i18n/ar.json' with { type: 'json' };
import en from '../../../../packages/shared/src/i18n/en.json' with { type: 'json' };
import { dashboard, EG_ROW, exportRow, figures, fullMe, GZ_ROW, PARTNERS, PROGRAMS, REACH, RECENT } from '../dashboard-fixtures';
import { mockApi } from '../helpers';
import { expectContrast, expectFocusVisible } from './a11y';
import { expectNoClippedText, expectNoPageOverflow, forEachLook, snap, withLang } from './visual';

forEachLook('dashboard', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  const me = withLang(fullMe, lang);
  const full = figures({ reach: REACH, partners: PARTNERS, assistance: { byProgram: PROGRAMS } });
  await mockApi(page, me, { 'GET /api/dashboard': dashboard({ figures: full }), 'GET /api/dashboard/recent': RECENT });
  await page.goto('/');
  await expect(page.locator('.page-header h1')).toHaveText(T.dashboard.title);
  await expect(page.locator('.dash-kpi')).toHaveCount(4);
  await expect(page.locator('.dash-pending-row')).toHaveCount(2);
  await expect(page.locator('.dash-program')).toHaveCount(3);
  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.dash-kpis *, .dash-apps *, .page-header *, .dash-countries .pill-choice, .dash-block *, .dash-attention *');
  await expectContrast(page, 'main.app-main *');
  await expectFocusVisible(page, page.getByRole('button', { name: T.dashboard.pills.quarter }));
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `dashboard-${lang}-${vp}`, { fullPage: true });

  // Different ranges, a stale warning, a reversal, pending-rate events, adults without a date of birth, a custom range.
  const busy = figures({ ageUnknown: 12, assistance: { grossUsdMinor: '9000000', reversedUsdMinor: '358000', pendingRateEvents: 3 }, applications: { approved: 0, waitingList: 0, denied: 0, secondsApproved: 0, secondsWaitingList: 0, secondsDenied: 0 } });
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await mockApi(page, me, { 'GET /api/dashboard/recent': { events: [], pendingApplications: [] }, 'GET /api/dashboard': dashboard({ sameRange: false, stale: true, figures: busy, countries: [EG_ROW, { ...GZ_ROW, to: '2026-12-11' }] }) });
  await page.goto('/?from=2026-11-01&to=2026-11-30');
  await expect(page.locator('.dash-stale')).toBeVisible();
  await expect(page.getByLabel(T.dashboard.from)).toBeVisible();
  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.dash-kpis *, .dash-apps *, .dash-ranges *, .dash-stale, .dash-block *, .dash-attention *');
  await expectContrast(page, 'main.app-main *');
  await snap(page, `dashboard-busy-${lang}-${vp}`, { fullPage: true });
});

// The export panel open: mockup parts, then a finished export and the recent list.
forEachLook('dashboard-export', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  const me = withLang({ ...fullMe, countries: fullMe.countries.map((c) => ({ ...c, permissions: [...c.permissions, 'export'] })) }, lang);
  const full = figures({ reach: REACH, partners: PARTNERS, assistance: { byProgram: PROGRAMS } });
  await mockApi(page, me, { 'GET /api/dashboard': dashboard({ figures: full }), 'GET /api/dashboard/recent': RECENT });
  const list = [
    exportRow('done'),
    exportRow('failed', { id: 'e0000000-0000-4000-8000-000000000002', fileName: 'third-pillar-metrics-2026-12-10.pdf', createdAt: '2026-12-10T09:00:00Z', error: 'pdf_failed' }),
    exportRow('queued', { id: 'e0000000-0000-4000-8000-000000000003', kind: 'statement', fileName: 'statement-ref-1042-2026-12-12.pdf', createdAt: '2026-12-12T09:59:00Z' }),
  ];
  await page.route('**/api/reports/exports', (r) => r.fulfill({ json: list }));
  await page.goto('/');
  await expect(page.locator('.dash-kpi')).toHaveCount(4);
  await page.getByRole('button', { name: T.exports.button }).click();
  const dialog = page.getByRole('dialog', { name: T.exports.title });
  await expect(dialog.locator('.exp-list li')).toHaveCount(3);
  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.exp-dialog *');
  await expectContrast(page, '.exp-dialog *');
  await snap(page, `dashboard-export-${lang}-${vp}`, { fullPage: vp === 'mobile' });

  // The disabled button with its hint.
  await dialog.getByRole('checkbox', { name: lang === 'ar' ? 'مصر' : 'Egypt' }).uncheck();
  await dialog.getByRole('checkbox', { name: lang === 'ar' ? 'غزة' : 'Gaza' }).uncheck();
  await expect(dialog.getByRole('button', { name: T.exports.create })).toBeDisabled();
  await expectNoClippedText(page, '.exp-dialog *');
  await expectContrast(page, '.exp-dialog *');
  await snap(page, `dashboard-export-empty-${lang}-${vp}`, { fullPage: vp === 'mobile' });
});
