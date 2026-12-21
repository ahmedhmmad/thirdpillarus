import { expect, test, type Page, type Request } from '@playwright/test';
import ar from '../../../packages/shared/src/i18n/ar.json' with { type: 'json' };
import en from '../../../packages/shared/src/i18n/en.json' with { type: 'json' };
import { dashboard, EG_ROW, EXPORT_ID, exporterMe, exportRow, figures, fullMe, GZ_ROW, oneCountryMe, PARTNERS, PROGRAMS, REACH, RECENT, twoCountryMe } from './dashboard-fixtures';
import { EG, GZ, mockApi, type Recorded } from './helpers';

const T = en as typeof en;

async function open(page: Page, me: unknown = twoCountryMe, route: unknown | ((r: Request) => unknown) = dashboard(), url = '/', recent: unknown = RECENT, after?: () => Promise<unknown>) {
  const seen = await mockApi(page, me, { 'GET /api/dashboard': route, 'GET /api/dashboard/recent': recent });
  await after?.(); // routes added after mockApi's catch-all take precedence over it
  await page.goto(url);
  return seen;
}
// The figures and recent-rows calls. The messaging tiles (/api/dashboard/messaging, Phase 4b) are a separate, optional call counted on its own.
const dashCalls = (seen: Recorded[]) => seen.filter((r) => r.path.startsWith('/api/dashboard') && !r.path.startsWith('/api/dashboard/messaging') && !r.path.startsWith('/api/dashboard/insights'));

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
  await page.getByRole('radio', { name: /Gaza|غزة/ }).check();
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

test('a one-country user sees the country name and no pills', async ({ page }) => {
  await open(page, oneCountryMe, dashboard({ countries: [EG_ROW] }));
  await expect(page.getByRole('radio', { name: T.dashboard.allCountries })).toHaveCount(0);
  await expect(page.locator('.dash-country-name')).toHaveText(/Egypt|مصر/);
});

test('a two-country user picks All countries or one; the call carries every id and an x-country-id of one of them', async ({ page }) => {
  const seen = await open(page);
  const pills = page.getByRole('navigation', { name: T.dashboard.country }).getByRole('radio');
  await expect(pills).toHaveCount(3);
  await expect(pills.first()).toBeChecked();
  await expect(page.getByRole('navigation', { name: T.dashboard.country }).locator('.pill-choice').first()).toHaveText(T.dashboard.allCountries);
  const first = dashCalls(seen)[0]!;
  expect(first.path).toContain(`countryIds=${EG}`);
  expect(first.path).toContain(`countryIds=${GZ}`);
  expect([EG, GZ]).toContain(first.headers['x-country-id']);
  await pills.nth(2).focus();
  await page.keyboard.press('Space'); // keyboard reachable: the pill is a real radio
  await expect(pills.nth(2)).toBeChecked();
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
  await expect(page.locator('.dash-kpi').nth(2)).toContainText('Gross $90,000 · Reversed (recorded in this period) $3,580');
  await expect(page.getByRole('region', { name: T.dashboard.peopleServed })).toContainText('People reached do not include aid that was later reversed.');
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
  expect(seen.filter((r) => r.path.startsWith('/api/') && r.path !== '/api/me' && !r.path.startsWith('/api/notifications') && !r.path.startsWith('/api/dashboard/messaging') && !r.path.startsWith('/api/dashboard/insights')).length).toBeLessThanOrEqual(2);
  expect(seen.filter((r) => r.path.startsWith('/api/dashboard/messaging'))).toHaveLength(1); // the optional messaging tiles: asked for once
  expect(dashCalls(seen).filter((r) => r.path.startsWith('/api/dashboard/recent'))).toHaveLength(0);
});

test('a refusal for a country shows its errors text', async ({ page }) => {
  await mockApi(page, twoCountryMe, {});
  await page.route('**/api/dashboard*', (r) => r.fulfill({ status: 423, json: { error: 'country_locked', message: 'x', params: { countryName: 'Egypt' } } }));
  await page.goto('/');
  await expect(page.locator('.app-locked')).toContainText('Egypt is locked'); // the shell shows it; the screen does not repeat it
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
  await open(page, twoCountryMe, dashboard({ figures: figures({ attention: { openReview: { application: 9, missing_documents: 0, safeguarding_visit: 2, zakat_review: 0 }, assistanceNeedsReview: 0, duplicates: 0, pendingRateEvents: 0, reversalRequests: 0, distributionsWithoutSheet: 2, messageProblems: 0 } }) }));
  const r = page.getByRole('region', { name: T.dashboard.attention.title });
  await expect(r.getByRole('heading', { level: 2 })).toHaveText('13 items waiting');
  await expect(r.locator('.dash-attn-row')).toHaveCount(3);
  await expect(r.getByRole('link', { name: new RegExp(T.dashboard.attention.application) })).toHaveAttribute('href', '/review?kind=application');
  await expect(r.getByRole('link', { name: new RegExp(T.dashboard.attention.safeguarding_visit) })).toHaveAttribute('href', '/review?kind=safeguarding_visit');
  await expect(r.getByRole('link', { name: new RegExp(T.dashboard.attention.distributionsWithoutSheet) })).toHaveAttribute('href', '/distributions?filter=without_sheet');
  await expect(r.getByText(T.dashboard.attention.missing_documents)).toHaveCount(0);
  await expect(r.getByText(T.dashboard.attention.messageProblems)).toHaveCount(0);
  await expect(r.getByRole('link', { name: T.dashboard.openQueue })).toHaveAttribute('href', '/review');
});

test('needs attention shows Call needed - messages off with its count and links to that kind', async ({ page }) => {
  await open(page, twoCountryMe, dashboard({ figures: figures({ attention: { openReview: { application: 0, missing_documents: 0, safeguarding_visit: 0, zakat_review: 0 }, assistanceNeedsReview: 0, duplicates: 0, pendingRateEvents: 0, reversalRequests: 0, distributionsWithoutSheet: 0, messageProblems: 3 } }) }));
  const r = page.getByRole('region', { name: T.dashboard.attention.title });
  await expect(r.getByRole('heading', { level: 2 })).toHaveText('3 items waiting');
  await expect(r.getByRole('link', { name: new RegExp(T.dashboard.attention.messageProblems) })).toHaveAttribute('href', '/review?kind=message_problem');
});

test('needs attention with nothing waiting says so', async ({ page }) => {
  const zero = { openReview: { application: 0, missing_documents: 0, safeguarding_visit: 0, zakat_review: 0 }, assistanceNeedsReview: 0, duplicates: 0, pendingRateEvents: 0, reversalRequests: 0, distributionsWithoutSheet: 0, messageProblems: 0 };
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
  await expect(page.locator('.app-locked')).toContainText('Egypt is locked');
  await expect(page.getByText('Egypt is locked')).toHaveCount(1);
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

// ---------- Export PDF (Task 10) ----------

interface ExportMock { post?: { status: number; body: unknown }; statuses?: Array<Record<string, unknown>>; list?: unknown[]; download?: { status: number; body: unknown } }
/** The export routes: POST answers once (202 {id}) unless told otherwise, each status poll takes the next row (the last repeats), the list and the download link. */
async function mockExports(page: Page, o: ExportMock = {}) {
  const posts: Recorded[] = [];
  const polls: string[] = [];
  const lists: string[] = [];
  let n = 0;
  await page.route('**/api/reports/exports**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const p = url.pathname;
    if (req.method() === 'POST') {
      posts.push({ method: 'POST', path: p, headers: req.headers(), body: req.postDataJSON(), raw: req.postData() });
      const r = o.post ?? { status: 202, body: { id: EXPORT_ID } };
      return route.fulfill({ status: r.status, json: r.body });
    }
    if (p.endsWith('/download')) {
      const d = o.download ?? { status: 200, body: { url: '/files/metrics.pdf' } };
      return route.fulfill({ status: d.status, json: d.body });
    }
    if (p === '/api/reports/exports') { lists.push(p); return route.fulfill({ json: o.list ?? [] }); }
    polls.push(p);
    const rows = o.statuses ?? [exportRow('done')];
    return route.fulfill({ json: rows[Math.min(n++, rows.length - 1)] });
  });
  await page.route('**/files/metrics.pdf', (r) => r.fulfill({ status: 200, contentType: 'application/pdf', headers: { 'content-disposition': 'attachment; filename="metrics.pdf"' }, body: '%PDF-1.4' }));
  return { posts, polls, lists };
}

async function openExport(page: Page, o: ExportMock = {}, me: unknown = exporterMe, dash: unknown | ((r: Request) => unknown) = dashboard()) {
  let mocks!: Awaited<ReturnType<typeof mockExports>>;
  const seen = await open(page, me, dash, '/', RECENT, async () => { mocks = await mockExports(page, o); });
  await page.getByRole('button', { name: T.exports.button }).click();
  const dialog = page.getByRole('dialog', { name: T.exports.title });
  await expect(dialog).toBeVisible();
  return { dialog, seen, ...mocks };
}

test('no Export PDF button without the export permission', async ({ page }) => {
  await open(page, twoCountryMe);
  await expect(page.locator('.dash-kpi')).toHaveCount(4);
  await expect(page.getByRole('button', { name: T.exports.button })).toHaveCount(0);
});

test('the dialog has the mockup parts: Period pills, Countries preset, four sections, Download PDF and the audit note', async ({ page }) => {
  const { dialog } = await openExport(page);
  await expect(dialog.getByRole('heading', { name: T.exports.title })).toBeVisible();
  await expect(dialog).toContainText(T.exports.subtitle);
  const period = dialog.getByRole('group', { name: T.exports.period });
  await expect(period.getByRole('radio')).toHaveCount(4);
  await expect(period.getByRole('radio', { name: T.dashboard.pills.month })).toBeChecked();
  const countries = dialog.getByRole('group', { name: T.exports.countries });
  await expect(countries.getByRole('checkbox', { name: 'Egypt' })).toBeChecked();
  await expect(countries.getByRole('checkbox', { name: 'Gaza' })).toBeChecked();
  const include = dialog.getByRole('group', { name: T.exports.include });
  await expect(include.getByRole('checkbox')).toHaveCount(4);
  for (const label of Object.values(T.exports.sections)) await expect(include.getByRole('checkbox', { name: label })).toBeChecked();
  await expect(dialog.getByRole('button', { name: T.exports.create })).toBeEnabled();
  await expect(dialog).toContainText(T.exports.audit);
});

test('with no country or no section the button is disabled and says why', async ({ page }) => {
  const { dialog, posts } = await openExport(page);
  const go = dialog.getByRole('button', { name: T.exports.create });
  await dialog.getByRole('checkbox', { name: 'Egypt' }).uncheck();
  await dialog.getByRole('checkbox', { name: 'Gaza' }).uncheck();
  await expect(go).toBeDisabled();
  await expect(dialog).toContainText(T.exports.pickOne);
  await dialog.getByRole('checkbox', { name: 'Egypt' }).check();
  await expect(go).toBeEnabled();
  for (const label of Object.values(T.exports.sections)) await dialog.getByRole('checkbox', { name: label }).uncheck();
  await expect(go).toBeDisabled();
  await expect(dialog).toContainText(T.exports.pickOne);
  expect(posts).toHaveLength(0);
});

test('a double click sends one request with one key', async ({ page }) => {
  const { dialog, posts } = await openExport(page, { statuses: [exportRow('running')] });
  await dialog.getByRole('button', { name: T.exports.create }).dblclick();
  await expect(dialog.getByRole('status')).toBeVisible();
  expect(posts).toHaveLength(1);
  expect(posts[0]!.headers['idempotency-key']).toBeTruthy();
  expect(posts[0]!.headers['x-country-id']).toBe(EG);
  expect(posts[0]!.headers['accept-language']).toBe('en');
  expect(posts[0]!.body).toMatchObject({ kind: 'dashboard', countryIds: [EG, GZ], period: { kind: 'month' }, sections: ['key_figures', 'applications', 'people_served', 'assistance'], lang: 'en' });
  expect((posts[0]!.body as { displayTimeZone: string }).displayTimeZone).toBeTruthy();
});

test('unchanged selection sends the page snapshotVersions; after changing a country it sends none', async ({ page }) => {
  const { dialog, posts } = await openExport(page);
  await dialog.getByRole('button', { name: T.exports.create }).click();
  await expect(dialog.getByRole('button', { name: T.exports.download, exact: true })).toBeVisible();
  expect(posts[0]!.body).toMatchObject({ snapshotVersions: [{ countryId: EG, version: '7' }, { countryId: GZ, version: '7' }] });
  await dialog.getByRole('checkbox', { name: 'Gaza' }).uncheck();
  await dialog.getByRole('button', { name: T.exports.create }).click();
  await expect.poll(() => posts.length).toBe(2);
  expect(posts[1]!.body).not.toHaveProperty('snapshotVersions');
  expect(posts[1]!.body).toMatchObject({ countryIds: [EG] });
  expect(posts[1]!.headers['idempotency-key']).not.toBe(posts[0]!.headers['idempotency-key']);
});

test('queued, running, done shows the file, the countries, the as-of time and a Download link that downloads', async ({ page }) => {
  const { dialog } = await openExport(page, { statuses: [exportRow('queued'), exportRow('running'), exportRow('done')] });
  await dialog.getByRole('button', { name: T.exports.create }).click();
  await expect(dialog.getByRole('status')).toBeVisible();
  const ready = dialog.getByRole('status').filter({ hasText: 'third-pillar-metrics-2026-12-12.pdf is ready · Egypt, Gaza' });
  await expect(ready).toBeVisible({ timeout: 10_000 });
  await expect(ready).toContainText(/As of Dec 12, 2026/);
  const download = page.waitForEvent('download');
  await ready.getByRole('button', { name: T.exports.download, exact: true }).click();
  expect((await download).suggestedFilename()).toBe('metrics.pdf');
});

test('a released retry (queued, running, queued, running, done) keeps showing working and ends ready', async ({ page }) => {
  const { dialog, polls } = await openExport(page, { statuses: [exportRow('queued'), exportRow('running'), exportRow('queued'), exportRow('running'), exportRow('done')] });
  await dialog.getByRole('button', { name: T.exports.create }).click();
  await expect(dialog.getByRole('status')).toContainText(T.exports.working);
  await expect.poll(() => polls.length, { timeout: 15_000 }).toBeGreaterThanOrEqual(4);
  await expect(dialog.getByRole('button', { name: T.exports.download, exact: true })).toHaveCount(0);
  await expect(dialog.getByRole('status')).toContainText(/Waiting to start|Being created/);
  await expect(dialog.getByRole('button', { name: T.exports.download, exact: true })).toBeVisible({ timeout: 10_000 });
});

for (const [code, params, text] of [
  ['pdf_failed', {}, en.errors.pdf_failed],
  ['country_locked', { countryName: 'Egypt' }, en.errors.country_locked.replace('{countryName}', 'Egypt')],
  ['permission_revoked', { countryName: 'Gaza' }, en.errors.permission_revoked.replace('{countryName}', 'Gaza')],
] as const) {
  test(`a failed export (${code}) shows its message with its params`, async ({ page }) => {
    const { dialog } = await openExport(page, { statuses: [exportRow('running'), exportRow('failed', { error: code, errorParams: params })] });
    await dialog.getByRole('button', { name: T.exports.create }).click();
    await expect(dialog.getByRole('alert')).toContainText(text, { timeout: 10_000 });
    await expect(dialog.getByRole('button', { name: T.exports.download, exact: true })).toHaveCount(0);
  });
}

test('409 snapshot_stale reloads the dashboard and says so', async ({ page }) => {
  const { dialog, seen } = await openExport(page, { post: { status: 409, body: { error: 'snapshot_stale', message: 'x', params: {} } } });
  const before = dashCalls(seen).filter((r) => r.path.startsWith('/api/dashboard?')).length;
  await dialog.getByRole('button', { name: T.exports.create }).click();
  await expect(dialog.getByRole('alert')).toContainText(en.errors.snapshot_stale);
  await expect.poll(() => dashCalls(seen).filter((r) => r.path.startsWith('/api/dashboard?')).length).toBeGreaterThan(before);
});

test('429 shows the limit', async ({ page }) => {
  const { dialog } = await openExport(page, { post: { status: 429, body: { error: 'export_limit', message: 'x', params: { max: 3 } } } });
  await dialog.getByRole('button', { name: T.exports.create }).click();
  await expect(dialog.getByRole('alert')).toContainText(en.errors.export_limit.replace('{max}', '3'));
});

test('423 shows the country name', async ({ page }) => {
  const { dialog } = await openExport(page, { post: { status: 423, body: { error: 'country_locked', message: 'x', params: { countryName: 'Gaza' } } } });
  await dialog.getByRole('button', { name: T.exports.create }).click();
  await expect(dialog.getByRole('alert')).toContainText(en.errors.country_locked.replace('{countryName}', 'Gaza'));
});

test('after 3 minutes it shows Still working and stops polling', async ({ page }) => {
  await page.clock.install();
  const { dialog, polls } = await openExport(page, { statuses: [exportRow('running')] });
  await dialog.getByRole('button', { name: T.exports.create }).click();
  await expect(dialog.getByRole('status')).toContainText(T.exports.working);
  for (let i = 0; i < 100 && !(await dialog.getByText(T.exports.slow).isVisible()); i += 1) {
    await page.clock.runFor(2000);
    await page.waitForTimeout(0).catch(() => undefined);
    await new Promise((r) => setTimeout(r, 25));
  }
  await expect(dialog.getByText(/^Still working…/)).toBeVisible();
  const n = polls.length;
  expect(n).toBeGreaterThan(80);
  await page.clock.runFor(20_000);
  await new Promise((r) => setTimeout(r, 200));
  expect(polls.length).toBe(n);
});

test('Your recent exports loads when the dialog opens, not on page load, and lists Download for done ones', async ({ page }) => {
  const list = [exportRow('done'), exportRow('failed', { id: 'e0000000-0000-4000-8000-000000000002', fileName: 'older.pdf', error: 'pdf_failed' }), exportRow('queued', { id: 'e0000000-0000-4000-8000-000000000003', fileName: 'newer.pdf' })];
  let mocks!: Awaited<ReturnType<typeof mockExports>>;
  await open(page, exporterMe, dashboard(), '/', RECENT, async () => { mocks = await mockExports(page, { list }); });
  await expect(page.locator('.dash-kpi')).toHaveCount(4);
  expect(mocks.lists).toHaveLength(0);
  await page.getByRole('button', { name: T.exports.button }).click();
  const recent = page.getByRole('region', { name: T.exports.list });
  await expect(recent.locator('li')).toHaveCount(3);
  expect(mocks.lists).toHaveLength(1);
  await expect(recent.getByRole('button', { name: T.exports.download, exact: true })).toHaveCount(1);
  const download = page.waitForEvent('download');
  await recent.getByRole('button', { name: T.exports.download, exact: true }).click();
  expect((await download).suggestedFilename()).toBe('metrics.pdf');
});

test('the dialog is keyboard accessible: focus goes in and stays in, Escape closes, focus returns to the button', async ({ page }) => {
  await open(page, exporterMe, dashboard(), '/', RECENT, () => mockExports(page));
  const button = page.getByRole('button', { name: T.exports.button });
  await button.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: T.exports.title });
  await expect(dialog).toBeVisible();
  const inside = () => page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]')));
  await expect.poll(inside).toBe(true);
  for (let i = 0; i < 25; i += 1) { await page.keyboard.press('Tab'); await expect.poll(inside).toBe(true); }
  for (let i = 0; i < 25; i += 1) { await page.keyboard.press('Shift+Tab'); await expect.poll(inside).toBe(true); }
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(button).toBeFocused();
});

test('while the panel is open the rest of the page is inert: a click outside does nothing and focus stays inside', async ({ page }) => {
  const { dialog } = await openExport(page);
  const link = page.getByRole('link', { name: 'Settings', exact: true }); // in the sidebar for every user
  const box = (await link.boundingBox())!;
  const url = page.url();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  expect(page.url()).toBe(url);
  await expect(dialog).toBeVisible();
  await expect.poll(() => page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]')))).toBe(true);
  expect(await page.locator('.dash-kpis').evaluate((el) => el.closest('[inert]') !== null)).toBe(true);
  await dialog.getByRole('button', { name: T.exports.close }).click();
  await expect(dialog).toHaveCount(0);
  expect(await page.locator('.dash-kpis').evaluate((el) => el.closest('[inert]') !== null)).toBe(false);
  await link.click();
  await expect(page).not.toHaveURL(url);
});

test('three failed status checks show the notice while polling goes on; the next success clears it', async ({ page }) => {
  let n = 0;
  const { dialog } = await openExport(page, { statuses: [exportRow('running')] });
  await page.route(`**/api/reports/exports/${EXPORT_ID}`, (route) => {
    n += 1;
    if (n <= 3) return route.abort('connectionfailed');
    return route.fulfill({ json: exportRow('running') });
  });
  await dialog.getByRole('button', { name: T.exports.create }).click();
  await expect(dialog).toContainText(T.exports.pollFailed, { timeout: 12_000 });
  await expect(dialog).not.toContainText(T.exports.pollFailed, { timeout: 8000 });
  expect(n).toBeGreaterThan(3);
});

test('Arabic: the dialog and a refusal read in Arabic', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('bms.lang', 'ar'));
  await open(page, { ...exporterMe, locale: 'ar' }, dashboard(), '/', RECENT, () => mockExports(page, { post: { status: 429, body: { error: 'export_limit', message: 'x', params: { max: 3 } } } }));
  await page.getByRole('button', { name: ar.exports.button }).click();
  const dialog = page.getByRole('dialog', { name: ar.exports.title });
  await expect(dialog).toContainText(ar.exports.audit);
  await dialog.getByRole('button', { name: ar.exports.create }).click();
  await expect(dialog.getByRole('alert')).toContainText(ar.errors.export_limit.replace('{max}', '3'));
});

const GAZA_LOCKED = { status: 423, json: { error: 'country_locked', message: 'x', params: { countryName: 'Gaza' } } };
/** Every dashboard request that asks for Gaza is refused; Egypt alone loads. */
async function gazaLocked(page: Page) {
  const seen = await open(page, twoCountryMe, dashboard(), '/', RECENT, async () => {
    await page.route('**/api/dashboard?*', (r) => (r.request().url().includes(`countryIds=${GZ}`) ? r.fulfill(GAZA_LOCKED) : r.fallback()));
  });
  return seen;
}

test('the locked-country notice shows once, not again inside the dashboard', async ({ page }) => {
  await gazaLocked(page);
  await expect(page.locator('.app-locked')).toContainText('Gaza is locked');
  await expect(page.getByText('Gaza is locked')).toHaveCount(1);
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.getByRole('status').filter({ hasText: 'Gaza is locked' })).toHaveCount(1);
});

test('picking Egypt after a locked Gaza clears the notice once Egypt loads', async ({ page }) => {
  await gazaLocked(page);
  await expect(page.locator('.app-locked')).toContainText('Gaza is locked');
  const pills = page.getByRole('navigation', { name: T.dashboard.country }).getByRole('radio');
  await pills.nth(1).check({ force: true });
  await expect(page.locator('.dash-kpi')).toHaveCount(4);
  await expect(page.locator('.app-locked')).toHaveCount(0);
});

test('a notification poll that succeeds does not clear the locked notice', async ({ page }) => {
  await page.clock.install();
  const seen = await gazaLocked(page);
  await expect(page.locator('.app-locked')).toContainText('Gaza is locked');
  const bells = () => seen.filter((r) => r.path.startsWith('/api/notifications')).length;
  const before = bells();
  await page.clock.fastForward('06:00'); // past the bell's five-minute poll
  await expect.poll(bells).toBeGreaterThan(before);
  await expect(page.locator('.app-locked')).toContainText('Gaza is locked');
});
