import { createHash } from 'node:crypto';
import { expect, type Page } from '@playwright/test';
import ar from '../../../../packages/shared/src/i18n/ar.json' with { type: 'json' };
import en from '../../../../packages/shared/src/i18n/en.json' with { type: 'json' };
import { mockApi } from '../helpers';
import { DIST, HEAD_ROW, SCANS, leadMe } from '../scan-fixtures';
import { expectContrast } from './a11y';
import { LONG_AR_NAME } from './fixtures';
import { expectNoClippedText, expectNoPageOverflow, forEachLook, snap, withLang, type Lang } from './visual';

type T = typeof en;

const digest = (raw: string) => createHash('sha256').update(raw).digest('hex');

/** Every look of the scan screen: the card each result opens, and the screens after it (ScanDistribution.dc.html). */
const STEPS: { name: string; token?: string; go?: (page: Page, T: T) => Promise<void> }[] = [
  { name: 'scan' },
  { name: 'match', token: 'match', go: async (p, T) => { await p.getByLabel(T.scan.identity).check(); } },
  { name: 'notlisted', token: 'notlisted' },
  { name: 'override', token: 'notlisted', go: async (p, T) => { await p.getByRole('button', { name: T.scan.override }).click(); } },
  { name: 'deny', token: 'notlisted', go: async (p, T) => { await p.getByRole('button', { name: T.scan.deny }).click(); } },
  { name: 'dup', token: 'dup' },
  { name: 'blocked', token: 'blocked' },
  { name: 'revoked', token: 'revoked' },
  { name: 'invalid', token: 'invalid' },
  { name: 'done', token: 'match', go: async (p, T) => { await p.getByLabel(T.scan.identity).check(); await p.getByRole('button', { name: T.scan.confirm }).click(); await expect(p.getByRole('heading', { name: T.scan.doneLogged })).toBeVisible(); } },
  { name: 'denied', token: 'notlisted', go: async (p, T) => { await p.getByRole('button', { name: T.scan.deny }).click(); await p.getByRole('button', { name: T.scan.denySubmit }).click(); await expect(p.getByRole('heading', { name: T.scan.deniedTitle })).toBeVisible(); } },
];

for (const step of STEPS) {
  forEachLook(`scan-${step.name}`, async ({ page, lang, vp }) => {
    const T = (lang === 'ar' ? ar : en) as T;
    const scans = { ...SCANS, notlisted: { ...(SCANS.notlisted as object), recipient: { ...(SCANS.notlisted as { recipient: object }).recipient, ...(lang === 'ar' ? { displayName: LONG_AR_NAME } : {}) } } };
    await mockApi(page, withLang(leadMe, lang as Lang), {
      [`GET /api/distributions/${DIST}`]: HEAD_ROW,
      [`POST /api/distributions/${DIST}/scan`]: (r: { postDataJSON(): { tokenHash: string } }) => Object.entries(scans).find(([key]) => digest(key) === r.postDataJSON().tokenHash)?.[1] ?? SCANS.unknown,
    });
    await page.goto(`/distributions/${DIST}/scan`);
    await expect(page.locator('.sc-title')).toHaveText(HEAD_ROW.title);
    if (step.token) {
      await page.getByLabel(T.scan.tokenLabel).fill(step.token);
      await page.getByRole('button', { name: T.scan.lookUp }).click();
      await expect(page.locator('.sc-body, .sc-result')).toBeVisible();
    }
    await step.go?.(page, T);
    await expectNoPageOverflow(page);
    await expectNoClippedText(page, '.sc-page *');
    await expectContrast(page, 'main.app-main *');
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await snap(page, `scan-${step.name}-${lang}-${vp}`, { fullPage: true });
  });
}
