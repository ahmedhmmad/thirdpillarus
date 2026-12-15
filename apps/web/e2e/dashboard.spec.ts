import { expect, test, type Page, type Request } from '@playwright/test';
import ar from '../../../packages/shared/src/i18n/ar.json' with { type: 'json' };
import en from '../../../packages/shared/src/i18n/en.json' with { type: 'json' };
import { dashboard, EG_ROW, figures, fullMe, GZ_ROW, oneCountryMe, PARTNERS, PROGRAMS, REACH, RECENT, twoCountryMe } from './dashboard-fixtures';
import { EG, GZ, mockApi, type Recorded } from './helpers';

const T = en as typeof en;

async function open(page: Page, me: unknown = twoCountryMe, route: unknown | ((r: Request) => unknown) = dashboard(), url = '/', recent: unknown = RECENT) {
  const seen = await mockApi(page, me, { 'GET /api/dashboard': route, 'GET /api/dashboard/recent': recent });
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

const rich = (over: Parameters<typeof figures>[0] = {}) => figures({ reach: REACH, partners: PARTNERS, assistance: { byProgram: PROGRAMS }, ...over });

test('people served shows three separate numbers, gender and age bars relative to the largest band', async ({ page }) => {
  await open(page, twoCountryMe, dashboard({ figures: rich() }));
  const r = page.getByRole('region', { name: T.dashboard.peopleServed });
  await expect(r.getByText(T.dashboard.directBeneficiaries)).toBeVisible();
  await expect(r.getByText(T.dashboard.householdsServed)).toBeVisible();
  await expect(r.getByText(T.dashboard.membersReached)).toBeVisible();
  await expect(r).toContainText('1,284');
  await expect(r).toContainText('1,176');
  await expect(r).toContainText('4,201');
  // 2,185 of 4,201 household members reached = 52%
  await expect(r.locator('.dash-share').filter({ hasText: T.dashboard.female })).toContainText('2,185 · 52%');
  const widths = await r.locator('.dash-share .progress').evaluateAll((els) => els.map((e) => (e as HTMLElement).style.getPropertyValue('--pct')));
  expect(widths.length).toBe(10);
  for (const w of widths) expect(parseFloat(w)).toBeLessThanOrEqual(100);
  expect(widths[0]).toBe('100%'); // female is the largest gender band
  expect(widths[6]).toBe('100%'); // a18_35 is the largest age band (1,100)
  await expect(r).toContainText(T.dashboard.scope.selected_period.replace('{period}', 'Dec 1, 2026 – Dec 12, 2026'));
});

test('people served with nobody reached shows zeros and "· —", never NaN', async ({ page }) => {
  await open(page);
  const r = page.getByRole('region', { name: T.dashboard.peopleServed });
  await expect(r.locator('.dash-share').first()).toContainText('0 · —');
  await expect(page.locator('main')).not.toContainText('NaN');
});

test('assistance by program is sorted by net USD with bars relative to the first, and by country shows local totals', async ({ page }) => {
  const eg = { ...EG_ROW, figures: figures({ assistance: { netUsdMinor: '2215000', byCurrency: [{ currency: 'EGP', grossMinor: '109642500', reversedMinor: '0', netMinor: '109642500' }] } }) };
  await open(page, twoCountryMe, dashboard({ figures: rich(), countries: [eg, GZ_ROW] }));
  const r = page.getByRole('region', { name: T.dashboard.assistanceByProgram });
  await expect(r.locator('.dash-program')).toHaveCount(3);
  const names = await r.locator('.dash-program-name').allTextContents();
  expect(names).toEqual(['Food Parcels', 'Winter Aid', 'Medical Aid']);
  const widths = await r.locator('.dash-program .progress').evaluateAll((els) => els.map((e) => (e as HTMLElement).style.getPropertyValue('--pct')));
  expect(widths).toEqual(['100%', '50%', '23%']);
  await expect(r).toContainText('≈ $50,000 · 700 events');
  const c = page.getByRole('region', { name: T.dashboard.byCountry });
  await expect(c).toContainText('Egypt');
  await expect(c).toContainText('EGP 1,096,425 (≈ $22,150)');
});

test('a zero or negative first program gives zero-width bars, not a crash', async ({ page }) => {
  const neg = PROGRAMS.map((p, i) => ({ ...p, netUsdMinor: String(-100 * (i + 1)) }));
  await open(page, twoCountryMe, dashboard({ figures: rich({ assistance: { byProgram: neg } }) }));
  await expect(page.locator('.dash-program')).toHaveCount(3);
  const widths = await page.getByRole('region', { name: T.dashboard.assistanceByProgram }).locator('.dash-program .progress').evaluateAll((els) => els.map((e) => (e as HTMLElement).style.getPropertyValue('--pct')));
  expect(widths).toEqual(['0%', '0%', '0%']);
  await expect(page.locator('main')).not.toContainText('NaN');
});

test('partners lists every partner, zeros included, and Manage partners only for holders of partners', async ({ page }) => {
  await open(page, fullMe, dashboard({ figures: rich() }));
  const r = page.getByRole('region', { name: T.dashboard.partners, exact: true });
  await expect(r.locator('tbody tr')).toHaveCount(2);
  await expect(r.locator('tbody tr').first()).toContainText('Masjid Al-Noor');
  await expect(r.locator('tbody tr').first()).toContainText('$12,485');
  await expect(r.locator('tbody tr').nth(1)).toContainText('Ummah Community Center');
  await expect(r.locator('tbody tr').nth(1)).toContainText('$0');
  await expect(r.getByRole('link', { name: T.dashboard.managePartners })).toHaveAttribute('href', '/partners');
  await expect(r).toContainText(T.dashboard.scope.all_time);
});

test('without partners the Manage partners link is not shown', async ({ page }) => {
  await open(page, twoCountryMe, dashboard({ figures: rich() }));
  const r = page.getByRole('region', { name: T.dashboard.partners, exact: true });
  await expect(r.locator('tbody tr')).toHaveCount(2);
  await expect(r.getByRole('link', { name: T.dashboard.managePartners })).toHaveCount(0);
});

test('needs attention totals the rows, hides rows at 0 and links to the queue', async ({ page }) => {
  await open(page, twoCountryMe, dashboard({ figures: figures({ attention: { openReview: { application: 9, missing_documents: 0, safeguarding_visit: 2, zakat_review: 0 }, assistanceNeedsReview: 0, duplicates: 0, pendingRateEvents: 0, reversalRequests: 0, distributionsWithoutSheet: 2 } }) }));
  const r = page.getByRole('region', { name: T.dashboard.attention.title });
  await expect(r.getByRole('heading', { level: 2 })).toHaveText('13 items waiting');
  await expect(r.locator('.dash-attn-row')).toHaveCount(3);
  await expect(r.getByRole('link', { name: new RegExp(T.dashboard.attention.application) })).toHaveAttribute('href', '/review?kind=application');
  await expect(r.getByRole('link', { name: new RegExp(T.dashboard.attention.safeguarding_visit) })).toHaveAttribute('href', '/review?kind=safeguarding_visit');
  await expect(r.getByRole('link', { name: new RegExp(T.dashboard.attention.distributionsWithoutSheet) })).toHaveAttribute('href', '/distributions?filter=without_sheet');
  await expect(r.getByText(T.dashboard.attention.missing_documents)).toHaveCount(0);
  await expect(r.getByRole('link', { name: T.dashboard.openQueue })).toHaveAttribute('href', '/review');
});

test('needs attention with nothing waiting says so', async ({ page }) => {
  const zero = { openReview: { application: 0, missing_documents: 0, safeguarding_visit: 0, zakat_review: 0 }, assistanceNeedsReview: 0, duplicates: 0, pendingRateEvents: 0, reversalRequests: 0, distributionsWithoutSheet: 0 };
  await open(page, twoCountryMe, dashboard({ figures: figures({ attention: zero }) }));
  await expect(page.getByRole('region', { name: T.dashboard.attention.title }).getByRole('heading', { level: 2 })).toHaveText('0 items waiting');
  await expect(page.locator('.dash-attn-row')).toHaveCount(0);
});

test('recent events and pending applications show with their permissions, late chip after 7 days', async ({ page }) => {
  const seen = await open(page, fullMe, dashboard({ figures: rich() }));
  const ev = page.getByRole('region', { name: T.dashboard.recentEvents, exact: true });
  await expect(ev.locator('tbody tr')).toHaveCount(2);
  await expect(ev).toContainText('Amal Hassan');
  await expect(ev).toContainText('250.00 EGP');
  const pend = page.getByRole('region', { name: T.dashboard.pendingApplications });
  await expect(pend.getByRole('heading', { level: 2 })).toContainText('· 9');
  const rows = pend.locator('.dash-pending-row');
  await expect(rows.first()).toContainText('Waiting 8 days');
  await expect(rows.first().locator('.badge', { hasText: T.dashboard.late })).toHaveCount(1);
  await expect(rows.nth(1)).toContainText('Waiting 3 days');
  await expect(rows.nth(1).locator('.badge', { hasText: T.dashboard.late })).toHaveCount(0);
  await expect(rows.first().getByRole('link', { name: T.dashboard.review })).toHaveAttribute('href', '/review');
  const calls = seen.filter((r) => r.path.startsWith('/api/dashboard/recent'));
  expect(calls).toHaveLength(1);
  expect([EG, GZ]).toContain(calls[0]!.headers['x-country-id']);
  expect(calls[0]!.path).toContain(`countryIds=${EG}`);
});

test('without records or approve_applications the recent blocks are hidden and /recent is not called', async ({ page }) => {
  const seen = await open(page);
  await expect(page.locator('.dash-kpi')).toHaveCount(4);
  await expect(page.getByRole('region', { name: T.dashboard.recentEvents, exact: true })).toHaveCount(0);
  await expect(page.getByRole('region', { name: T.dashboard.pendingApplications })).toHaveCount(0);
  expect(seen.filter((r) => r.path.startsWith('/api/dashboard/recent'))).toHaveLength(0);
});

test('the recent header country is one where the permission is held, not the first dashboard country', async ({ page }) => {
  const me = { ...fullMe, countries: [{ ...fullMe.countries[0]!, permissions: ['dashboard'] }, fullMe.countries[1]!] };
  const seen = await open(page, me, dashboard({ figures: rich() }));
  await expect(page.getByRole('region', { name: T.dashboard.recentEvents, exact: true })).toBeVisible();
  const call = seen.find((r) => r.path.startsWith('/api/dashboard/recent'))!;
  expect(call.headers['x-country-id']).toBe(GZ);
  expect(call.path).toContain(`countryIds=${GZ}`);
  expect(call.path).not.toContain(`countryIds=${EG}`);
});

test('only events permission: pending applications block is hidden', async ({ page }) => {
  const me = { ...fullMe, countries: fullMe.countries.map((c) => ({ ...c, permissions: ['dashboard', 'records'] })) };
  await open(page, me, dashboard(), '/', { events: RECENT.events });
  await expect(page.getByRole('region', { name: T.dashboard.recentEvents, exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: T.dashboard.pendingApplications })).toHaveCount(0);
});

test('a recent-rows refusal shows its message and the figures stay', async ({ page }) => {
  await mockApi(page, fullMe, { 'GET /api/dashboard': dashboard() });
  await page.route('**/api/dashboard/recent*', (r) => r.fulfill({ status: 423, json: { error: 'country_locked', message: 'x', params: { countryName: 'Egypt' } } }));
  await page.goto('/');
  await expect(page.locator('.dash-kpi')).toHaveCount(4);
  await expect(page.getByRole('alert')).toContainText('Egypt is locked');
});

test('Arabic: the scope text and select use the Arabic country names', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('bms.lang', 'ar'));
  await open(page, { ...fullMe, locale: 'ar' }, dashboard({ figures: rich(), countries: [{ ...EG_ROW }] }));
  await expect(page.locator('.dash-kpis')).toContainText('مصر');
  await expect(page.locator('.dash-kpis')).not.toContainText('Egypt');
  await expect(page.getByRole('region', { name: ar.dashboard.peopleServed })).toBeVisible();
});

test('empty data shows zeros and no NaN anywhere', async ({ page }) => {
  await open(page, fullMe, dashboard(), '/', { events: [], pendingApplications: [] });
  await expect(page.locator('.dash-kpi')).toHaveCount(4);
  await expect(page.locator('main')).not.toContainText('NaN');
});
