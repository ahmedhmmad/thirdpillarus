import { expect, type Page } from '@playwright/test';
import { PERMISSIONS } from '../../../../packages/shared/src/permissions';
import { EG, mockApi } from '../helpers';
import { expectContrast, expectFocusVisible } from './a11y';
import { REF } from './fixtures';
import { expectNoPageOverflow, forEachLook, withLang } from './visual';

// One user holding every permission, so no screen shows the "not allowed" page.
const ALL = {
  id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', email: 'all@example.org', name_ar: 'الكل', name_en: 'Everything', locale: 'en', isSystemAdmin: true,
  countries: [{ countryId: EG, code: 'EG', roles: ['system_admin'], permissions: [...PERMISSIONS] }],
};

const H1 = 'a1111111-1111-4111-8111-111111111111';
const P1 = 'f1111111-1111-4111-8111-111111111111';
const household = {
  id: H1, refCode: REF, status: 'active', familyType: 'single_mother', intakeSource: 'staff', approvedAt: '2026-12-01T00:00:00Z', createdAt: '2026-11-01T00:00:00Z',
  members: [{
    id: P1, roleInHousehold: 'head', nameAr: 'أم محمد', nameEn: 'Um Mohammed', dob: '1990-01-01', gender: 'female', maritalStatus: null, idLast4: '1234', deceased: false,
    relationToHead: null, schooling: null, phones: [], determination: null, wakalahScopes: [],
  }],
  links: [], notes: [], documents: [],
};
const version = {
  id: 's1', countryId: null, goldNisabGrams: '87.48', silverNisabGrams: '612.36', thresholdMetal: 'gold', priceSource: 'global', banuHashimMayReceive: false,
  reassessMonths: 12, childRule: 'follow_guardian', reason: 'reason', reference: 'Fatwa 12', effectiveFrom: '2026-01-01T00:00:00Z', createdAt: '2026-01-01T00:00:00Z',
};
const EMPTY = { items: [], nextCursor: null };

// Every route of src/app/routes.tsx that renders a screen, with the data its screen reads.
const ROUTES = [
  '/', '/beneficiaries', `/beneficiaries/${H1}?country=${EG}`, '/review', '/program-backlog', '/import', '/intake', '/zakat-settings',
  '/users', '/countries', '/programs', '/program-settings', '/rates', '/audit', '/locations', '/partners', '/distributions', '/distributions/new', '/__ui',
];

/** Presses Tab up to 15 times; every stop that lands on an element has a visible focus outline. */
async function walkKeyboard(page: Page): Promise<void> {
  let stops = 0;
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  for (let i = 0; i < 15; i += 1) {
    await page.keyboard.press('Tab');
    const onElement = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body || el === document.documentElement) return false;
      el.setAttribute('data-sweep-focus', '');
      return true;
    });
    if (!onElement) break;
    stops += 1;
    const stop = page.locator('[data-sweep-focus]');
    await expectFocusVisible(page, stop);
    await stop.evaluate((el) => el.removeAttribute('data-sweep-focus'));
  }
  expect(stops, 'the keyboard reaches at least one control').toBeGreaterThan(0);
}

for (const route of ROUTES) {
  forEachLook(`sweep ${route.split('?')[0]}`, async ({ page, lang }) => {
    await mockApi(page, withLang(ALL, lang), {
      'GET /api/households': EMPTY, 'GET /api/locations': EMPTY, 'GET /api/partners': EMPTY, 'GET /api/distributions': EMPTY, 'GET /api/distributions/staff': [], 'GET /api/review': EMPTY, [`GET /api/households/${H1}`]: household,
      [`GET /api/persons/${P1}/wakalah`]: [], 'GET /api/ledger/holders': EMPTY, [`GET /api/ledger/persons/${P1}/journal`]: EMPTY,
      'GET /api/ledger/counters': { activeWakalahs: 0, expiringIn30Days: 0, missingNeeded: 0, held: [], heldUsdApprox: null, computedAt: '2026-12-12T09:00:00Z' }, 'GET /api/zakat/settings': { current: version, versions: [version] },
    });
    await page.goto(route);
    await expect(page.locator('h1').first()).toBeVisible();
    await page.waitForLoadState('networkidle');
    await expectNoPageOverflow(page);
    await expectContrast(page);
    await walkKeyboard(page);
  });
}

// /login is outside the signed-in shell: signed out.
forEachLook('sweep /login', async ({ page }) => {
  await mockApi(page, null);
  await page.goto('/login');
  await expect(page.locator('h1').first()).toBeVisible();
  await expectNoPageOverflow(page);
  await expectContrast(page);
  await walkKeyboard(page);
});
