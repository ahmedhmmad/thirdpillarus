import { expect, test, type Page, type Request } from '@playwright/test';
import ar from '../../../packages/shared/src/i18n/ar.json' with { type: 'json' };
import en from '../../../packages/shared/src/i18n/en.json' with { type: 'json' };
import { dashboard, EG_ROW, figures, GZ_ROW, oneCountryMe, twoCountryMe } from './dashboard-fixtures';
import { EG, GZ, mockApi, type Recorded } from './helpers';

const T = en as typeof en;

async function open(page: Page, me: unknown = twoCountryMe, route: unknown | ((r: Request) => unknown) = dashboard(), url = '/') {
  const seen = await mockApi(page, me, { 'GET /api/dashboard': route });
  await page.goto(url);
  return seen;
}
const dashCalls = (seen: Recorded[]) => seen.filter((r) => r.path.startsWith('/api/dashboard'));

test('the header, four key figures and the applications card draw from the response', async ({ page }) => {
  await open(page);
  await expect(page.locator('.page-header h1')).toHaveText(T.dashboard.title);
  await expect(page.locator('.page-header .eyebrow')).toContainText('Overview');
  const kpis = page.getByRole('region', { name: T.dashboard.kpi.title });
  await expect(kpis.locator('.dash-kpi')).toHaveCount(4);
  await expect(kpis).toContainText('1,284');
  await expect(kpis).toContainText('≈ $86,420');
  await expect(kpis).toContainText('in 1,176 families');
  await expect(kpis).toContainText('+38 new in this period');
  await expect(kpis).toContainText('by 14 staff members');
  const apps = page.getByRole('region', { name: T.dashboard.applications });
  await expect(apps).toContainText('46% of decisions');
  await expect(apps).toContainText('3.4 days');
  await expect(apps).toContainText('1.2 days');
});

test('choosing This quarter in the header presses the Quarter pill; pressing 30 days changes the select', async ({ page }) => {
  await open(page);
  const select = page.getByLabel(T.dashboard.period, { exact: true });
  await select.selectOption('quarter');
  await expect(page.getByRole('button', { name: T.dashboard.pills.quarter })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: T.dashboard.pills.month })).toHaveAttribute('aria-pressed', 'false');
  await page.getByRole('button', { name: T.dashboard.pills.d30 }).click();
  await expect(select).toHaveValue('d30');
  await expect(page).toHaveURL(/period=d30/);
});

test('the period survives a reload', async ({ page }) => {
  await open(page, twoCountryMe, dashboard(), '/?period=year');
  await expect(page.getByLabel(T.dashboard.period, { exact: true })).toHaveValue('year');
  await expect(page.getByRole('button', { name: T.dashboard.pills.year })).toHaveAttribute('aria-pressed', 'true');
});

test('Custom range opens from and to; a backwards range shows period_invalid and hides the figures', async ({ page }) => {
  const seen = await open(page);
  await expect(page.locator('.dash-kpi')).toHaveCount(4);
  await page.getByLabel(T.dashboard.period, { exact: true }).selectOption('custom');
  await page.getByLabel(T.dashboard.from).fill('2026-11-30');
  await page.getByLabel(T.dashboard.to).fill('2026-11-01');
  await expect(page.getByRole('alert')).toContainText(en.errors.period_invalid.replace('{maxDays}', '366'));
  await expect(page.locator('.dash-kpi')).toHaveCount(0);
  await expect(page.getByRole('region', { name: T.dashboard.applications })).toHaveCount(0);
  const before = dashCalls(seen).length;
  await page.getByLabel(T.dashboard.from).fill('2026-11-01');
  await page.getByLabel(T.dashboard.to).fill('2026-11-30');
  await expect(page).toHaveURL(/from=2026-11-01&to=2026-11-30/);
  await expect.poll(() => dashCalls(seen).length).toBeGreaterThan(before);
  expect(dashCalls(seen).at(-1)!.path).toContain('period=custom&from=2026-11-01&to=2026-11-30');
  await expect(page.locator('.dash-kpi')).toHaveCount(4);
  for (const k of ['month', 'd30', 'quarter', 'year'] as const) await expect(page.getByRole('button', { name: T.dashboard.pills[k] })).toHaveAttribute('aria-pressed', 'false');
});

test('a country switch with a slow response keeps the old figures labelled with the old scope, busy, never with the new country', async ({ page }) => {
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => { release = r; });
  await mockApi(page, twoCountryMe, {});
  let n = 0;
  await page.route('**/api/dashboard*', async (route) => {
    n += 1;
    if (n === 1) return route.fulfill({ json: dashboard() });
    await gate;
    return route.fulfill({ json: dashboard({ countries: [GZ_ROW] }) });
  });
  await page.goto('/');
  const apps = page.getByRole('region', { name: T.dashboard.applications });
  await expect(apps).toContainText(T.dashboard.allCountries);
  await page.getByLabel(T.dashboard.country, { exact: true }).selectOption(GZ);
  await expect(page.locator('.dash-figures')).toHaveAttribute('aria-busy', 'true');
  await expect(apps).toContainText(T.dashboard.allCountries);
  await expect(page.locator('.dash-kpis')).not.toContainText('Gaza');
  await expect(apps).not.toContainText('Gaza');
  release();
  await expect(page.locator('.dash-figures')).not.toHaveAttribute('aria-busy', 'true');
  await expect(apps).toContainText('Gaza');
  await expect(page.locator('.dash-kpis')).toContainText('Gaza');
});

test('a 422 from the server shows its errors text with params', async ({ page }) => {
  await mockApi(page, twoCountryMe, {});
  await page.route('**/api/dashboard*', (r) => r.fulfill({ status: 422, json: { error: 'period_invalid', message: 'x', params: { maxDays: 366 } } }));
  await page.goto('/?from=2026-12-01&to=2026-12-20');
  await expect(page.getByRole('alert')).toContainText('366 days');
});

test('a one-country user sees the country name and no select', async ({ page }) => {
  await open(page, oneCountryMe, dashboard({ countries: [EG_ROW] }));
  await expect(page.getByLabel(T.dashboard.country, { exact: true })).toHaveCount(0);
  await expect(page.locator('.dash-country-name')).toHaveText(/Egypt|مصر/);
});

test('a two-country user picks All countries or one; the call carries every id and an x-country-id of one of them', async ({ page }) => {
  const seen = await open(page);
  const select = page.getByLabel(T.dashboard.country, { exact: true });
  await expect(select.locator('option').first()).toHaveText(T.dashboard.allCountries);
  await expect(select.locator('option')).toHaveCount(3);
  const first = dashCalls(seen)[0]!;
  expect(first.path).toContain(`countryIds=${EG}`);
  expect(first.path).toContain(`countryIds=${GZ}`);
  expect([EG, GZ]).toContain(first.headers['x-country-id']);
  await select.selectOption(GZ);
  await expect.poll(() => dashCalls(seen).length).toBe(2);
  const second = dashCalls(seen)[1]!;
  expect(second.path).toContain(`countryIds=${GZ}`);
  expect(second.path).not.toContain(`countryIds=${EG}`);
  expect(second.headers['x-country-id']).toBe(GZ);
});

test('each section shows its scope label', async ({ page }) => {
  await open(page);
  const kpis = page.getByRole('region', { name: T.dashboard.kpi.title });
  await expect(kpis.locator('.dash-scope').filter({ hasText: T.dashboard.scope.current }).first()).toBeVisible();
  await expect(kpis.locator('.dash-scope').filter({ hasText: 'Dec 1, 2026 – Dec 12, 2026' }).first()).toBeVisible();
  const apps = page.getByRole('region', { name: T.dashboard.applications });
  await expect(apps.locator('.dash-scope').first()).toBeVisible();
  await expect(apps.locator('.dash-scope').filter({ hasText: T.dashboard.scope.current })).toHaveCount(1);
});

test('when ranges differ, each country shows its own range', async ({ page }) => {
  await open(page, twoCountryMe, dashboard({ sameRange: false, countries: [EG_ROW, { ...GZ_ROW, to: '2026-12-11' }] }));
  const t = page.getByRole('table', { name: T.dashboard.rangeTable });
  await expect(t).toContainText('Dec 12, 2026');
  await expect(t).toContainText('Dec 11, 2026');
});

test('stale shows the banner', async ({ page }) => {
  await open(page, twoCountryMe, dashboard({ stale: true }));
  await expect(page.locator('.dash-stale')).toBeVisible();
  await expect(page.locator('.dash-stale')).toContainText('Dec 12, 2026');
});

test('reversals add the gross / reversed line, and pending-rate events add the note', async ({ page }) => {
  const f = figures({ assistance: { reversedUsdMinor: '358000', grossUsdMinor: '9000000', netUsdMinor: '8642000', pendingRateEvents: 3 } });
  await open(page, twoCountryMe, dashboard({ figures: f }));
  await expect(page.locator('.dash-kpi').nth(2)).toContainText('Gross $90,000 · Reversed $3,580');
  await expect(page.locator('.dash-kpi').nth(2)).toContainText('3 events pending a rate');
});

test('adds "age unknown" when some adults have no date of birth', async ({ page }) => {
  await open(page, twoCountryMe, dashboard({ figures: figures({ ageUnknown: 12 }) }));
  await expect(page.locator('.dash-kpi').first()).toContainText('12 age unknown');
});

test('one call for the figures and none for recent rows on first load (no permission for them)', async ({ page }) => {
  const seen = await open(page);
  await expect(page.locator('.dash-kpi')).toHaveCount(4);
  expect(dashCalls(seen)).toHaveLength(1);
  // The country names come from the shared countries list (the shell caches it): at most that one extra call.
  expect(seen.filter((r) => r.path.startsWith('/api/') && r.path !== '/api/me' && !r.path.startsWith('/api/notifications')).length).toBeLessThanOrEqual(2);
  expect(dashCalls(seen).filter((r) => r.path.startsWith('/api/dashboard/recent'))).toHaveLength(0);
});

test('a refusal for a country shows its errors text', async ({ page }) => {
  await mockApi(page, twoCountryMe, {});
  await page.route('**/api/dashboard*', (r) => r.fulfill({ status: 423, json: { error: 'country_locked', message: 'x', params: { countryName: 'Egypt' } } }));
  await page.goto('/');
  await expect(page.getByRole('alert')).toContainText('Egypt is locked');
});

test('a user without dashboard keeps the old Home header and makes no dashboard call', async ({ page }) => {
  const seen = await mockApi(page, { ...twoCountryMe, countries: [{ ...twoCountryMe.countries[0]!, permissions: ['beneficiaries'] }] }, {});
  await page.goto('/');
  await expect(page.locator('.page-header h1')).toHaveText(T.home.welcome.replace('{name}', T.app.name));
  expect(dashCalls(seen)).toHaveLength(0);
});

test('Arabic: texts and Latin digits', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('bms.lang', 'ar'));
  await open(page, { ...twoCountryMe, locale: 'ar' });
  await expect(page.locator('.page-header h1')).toHaveText(ar.dashboard.title);
  await expect(page.getByRole('region', { name: ar.dashboard.kpi.title })).toContainText('1,284');
});
