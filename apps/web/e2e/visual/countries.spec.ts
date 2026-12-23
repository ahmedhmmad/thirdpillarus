import { expect } from '@playwright/test';
import ar from '../../../../packages/shared/src/i18n/ar.json' with { type: 'json' };
import en from '../../../../packages/shared/src/i18n/en.json' with { type: 'json' };
import { adminMe, countries, mockApi } from '../helpers';
import { expectContrast, expectFocusVisible } from './a11y';
import { expectNoClippedText, expectNoPageOverflow, forEachLook, snap, withLang } from './visual';

// Gaza has a setting and is open; Egypt has none and is locked.
const DATA = { items: [countries.items[0]!, { ...countries.items[1]!, lockedAt: '2026-06-01T00:00:00Z' }], nextCursor: null };

forEachLook('countries', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  await mockApi(page, withLang(adminMe, lang), { 'GET /api/countries': DATA });
  await page.goto('/countries');
  await expect(page.locator('.page-header h1')).toHaveText(T.countries.title);
  await expect(page.locator('.page-header .eyebrow')).toHaveText(T.nav.admin);

  // One card per country in an auto-fit grid (380px minimum columns, one column on phones); the name is the h2.
  const cards = page.locator('.ct-grid > .card');
  await expect(cards).toHaveCount(2);
  await expect(cards.first().locator('h2')).toHaveText(lang === 'ar' ? DATA.items[0]!.nameAr : DATA.items[0]!.nameEn);
  const cols = await page.locator('.ct-grid').evaluate((e) => getComputedStyle(e).gridTemplateColumns.split(' ').length);
  expect(cols).toBe(vp === 'mobile' ? 1 : 2);

  // Currency and phone code are label/value pairs, the values isolated left to right.
  const first = cards.first();
  await expect(first.locator('dt').filter({ hasText: T.countries.currency })).toBeVisible();
  await expect(first.locator('dt').filter({ hasText: T.countries.phoneCode })).toBeVisible();
  await expect(first.locator('dd bdi').filter({ hasText: DATA.items[0]!.phoneCode })).toHaveCSS('direction', 'ltr');
  await expect(first.locator('dd bdi').filter({ hasText: DATA.items[0]!.currency })).toHaveCSS('direction', 'ltr');

  // Settings and lock state are badges; locked is neutral.
  await expect(cards.nth(1).locator('.badge.tone-neutral')).toHaveText(T.common.locked);
  await expect(cards.nth(1).locator('.badge.tone-muted')).toHaveText(T.countries.noSettings);
  await expect(first.locator('.badge.tone-info')).toHaveCount(1);
  await expect(first.locator('.badge.tone-neutral')).toHaveCount(0);

  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.ct-grid *');
  await expectContrast(page, 'main.app-main *');
  await expectFocusVisible(page, first.getByRole('button', { name: T.countries.edit, exact: true }));

  // The editor opens inside the card as a tile; its first input shows the focus ring.
  await first.getByRole('button', { name: T.countries.edit, exact: true }).click();
  await expect(first.locator('.tile')).toBeVisible();
  await expectFocusVisible(page, first.locator('.tile input').first());
  await expectNoPageOverflow(page);
  await expectContrast(page, 'main.app-main *');
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `countries-${lang}-${vp}`);
});

// A Country Manager who was given "Lock and unlock the country": the country is closed to them too, and the page says they can open it.
forEachLook('countries-can-unlock', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  const locked = { ...countries.items[0]!, lockedAt: '2026-06-01T00:00:00Z' };
  await mockApi(page, withLang({ ...adminMe, isSystemAdmin: false, countries: [], lockedCountries: [locked.id] } as typeof adminMe, lang), {
    'GET /api/countries': { items: [locked], nextCursor: null },
  });
  await page.goto('/');
  const note = page.locator('.app-locked');
  await expect(note).toContainText(lang === 'ar' ? locked.nameAr : locked.nameEn);
  await note.getByRole('link', { name: T.nav.countries }).click();
  const card = page.locator('.ct-grid > .card');
  await card.getByRole('button', { name: T.countries.lockActions }).click();
  await expect(card.getByRole('button', { name: T.countries.unlock })).toBeVisible();
  await expect(card.getByRole('textbox')).toHaveCount(0);
  await expectNoPageOverflow(page);
  await expectContrast(page, 'main.app-main *');
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `countries-can-unlock-${lang}-${vp}`);
});
