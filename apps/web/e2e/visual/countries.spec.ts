import { expect } from '@playwright/test';
import ar from '../../../../packages/shared/src/i18n/ar.json' with { type: 'json' };
import en from '../../../../packages/shared/src/i18n/en.json' with { type: 'json' };
import { adminMe, countries, mockApi, programs } from '../helpers';
import { expectContrast, expectFocusVisible } from './a11y';
import { expectNoClippedText, expectNoPageOverflow, forEachLook, snap, withLang } from './visual';

// Gaza takes applications; Egypt is locked. One program is offered in Gaza, one is not.
const DATA = { items: [{ ...countries.items[0]!, settings: { applicationsOpen: true, helpline: '+970 59 000 0000', idDisplay: { photo: false } } }, { ...countries.items[1]!, lockedAt: '2026-06-01T00:00:00Z' }], nextCursor: null };
const PROGRAMS = { items: [
  { ...programs.items[0]!, category: 'food' },
  { id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', code: 'orphans', nameAr: 'كفالة الأيتام', nameEn: 'Orphan Sponsorship', active: true, category: 'sponsorship', countryIds: [] },
], nextCursor: null };

const RATE = { id: 'r1', usdPerUnit: '0.2700000000', rateDate: '2026-11-17', stale: false };

forEachLook('countries', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  await mockApi(page, withLang(adminMe, lang), { 'GET /api/countries': DATA, 'GET /api/programs': PROGRAMS, 'GET /api/rates/for': RATE });
  await page.goto('/countries');
  await expect(page.locator('.page-header h1')).toHaveText(T.countries.title);
  await expect(page.locator('.page-header .eyebrow')).toHaveText(T.nav.admin);

  // Country pills, section tabs, then two cards side by side (one column on phones).
  const pills = page.getByRole('group', { name: T.countries.one.pick }).getByRole('button');
  await expect(pills).toHaveCount(2);
  await expect(pills.first()).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('navigation', { name: T.countries.one.sections }).getByRole('button')).toHaveText([T.countries.one.general, T.countries.one.messages, T.countries.one.safety]);
  const cols = await page.locator('.ct-grid').evaluate((e) => getComputedStyle(e).gridTemplateColumns.split(' ').length);
  expect(cols).toBe(vp === 'mobile' ? 1 : 2);
  const phone = page.getByLabel(T.countries.phoneCode);
  await expect(phone).toHaveValue(DATA.items[0]!.phoneCode);
  await expect(phone).toHaveCSS('direction', 'ltr');
  await expect(page.locator('.ct-program')).toHaveCount(2);

  // The rate is shown to a System Admin, who cannot change it here.
  await expect(page.locator('.ct-country')).toContainText('1 USD = 3.70');

  // No raw setting names or values.
  await expect(page.locator('main.app-main')).not.toContainText(/idDisplay|applicationsOpen|[{}]/);

  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.ct-country *:not(.visually-hidden)');
  await expectContrast(page, 'main.app-main *');
  await expectFocusVisible(page, pills.first());
  await expectFocusVisible(page, page.getByLabel(T.countries.reach.helpline));
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `countries-${lang}-${vp}`, { fullPage: true });
});

// "Add country", with what is missing named under each box.
forEachLook('countries-add', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  await mockApi(page, withLang(adminMe, lang), { 'GET /api/countries': DATA, 'GET /api/programs': PROGRAMS, 'GET /api/rates/for': RATE });
  await page.goto('/countries');
  await page.getByRole('button', { name: T.countries.add.open }).click();
  const form = page.getByRole('form', { name: T.countries.add.title });
  await form.getByLabel(T.countries.add.nameAr).fill('الأردن');
  await form.getByLabel(T.countries.add.nameEn).fill('Jordan');
  await form.getByRole('button', { name: T.countries.add.save }).click();
  await expect(form.getByText(T.countries.add.required)).toHaveCount(4);
  await expectNoPageOverflow(page);
  await expectContrast(page, 'main.app-main *');
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `countries-add-${lang}-${vp}`, { fullPage: true });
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
  const card = page.locator('.ct-country');
  await expect(card.getByRole('button', { name: T.countries.unlock })).toBeVisible();
  await expect(card.getByRole('textbox')).toHaveCount(0);
  await expectNoPageOverflow(page);
  await expectContrast(page, 'main.app-main *');
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `countries-can-unlock-${lang}-${vp}`);
});
