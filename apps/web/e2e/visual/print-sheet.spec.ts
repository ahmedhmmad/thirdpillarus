import { expect } from '@playwright/test';
import ar from '../../../../packages/shared/src/i18n/ar.json' with { type: 'json' };
import en from '../../../../packages/shared/src/i18n/en.json' with { type: 'json' };
import { mockApi } from '../helpers';
import { manager, PRINT_ID, printSheet } from '../distributions-fixtures';
import { LONG_AR_NAME } from './fixtures';
import { expectNoClippedText, expectNoPageOverflow, forEachLook, snap, withLang } from './visual';

// PrintSheet.dc.html: the A4 list is Arabic whatever the language of the screen; the toolbar around it follows the user's language.
forEachLook('print-sheet', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  const sheet = printSheet(8);
  sheet.rows[1] = { ...sheet.rows[1]!, beneficiaryName: LONG_AR_NAME };
  await mockApi(page, withLang(manager, lang), { [`GET /api/distributions/${PRINT_ID}/sheet`]: sheet });
  await page.goto(`/distributions/${PRINT_ID}/print`);
  await expect(page.getByRole('button', { name: T.distributions.print.print })).toBeVisible();
  await expect(page.locator('.ps-table tbody tr')).toHaveCount(8);
  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.ps-head *, .ps-facts *, .ps-foot *');
  await snap(page, `print-sheet-${lang}-${vp}`, { fullPage: true });
  if (vp === 'desktop' && lang === 'en') {
    // The same page as the printer gets it: print media at A4 width (794 px), no toolbar, no shell.
    await page.emulateMedia({ media: 'print' });
    await page.setViewportSize({ width: 794, height: 1123 });
    await expect(page.locator('.pr-toolbar')).toBeHidden();
    await snap(page, 'print-sheet-print-media', { fullPage: true });
  }
});
