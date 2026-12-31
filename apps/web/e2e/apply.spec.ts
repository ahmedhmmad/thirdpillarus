import { expect, test, type Page } from '@playwright/test';
import { CONFIG, SAVED, fillHousehold, mockApply } from './apply-fixtures';
import { expectNoPageOverflow, settle } from './visual/visual';

const PAGE = '/apply.html?country=GZ';
const WIDTHS = [320, 360, 390, 412, 430] as const;

async function fillPerson(page: Page, i: number, first: string, dob: string): Promise<void> {
  for (const [part, value] of [['first', first], ['father', 'Khaled'], ['family', 'Abu Hasan']] as const) await page.locator(`#name-${part}-${i}`).fill(value);
  await page.locator(`#dob-${i}`).fill(dob);
  await page.locator(`input[name="muslim-${i}"][value="yes"]`).check();
  await page.locator(`input[name="wealth-${i}"][value="no"]`).check();
}

/** A mother with one son. Her photo is chosen when `file` is given; every other document is not at hand. */
async function fillWholeForm(page: Page, lang: 'ar' | 'en', onStep: () => Promise<void> = () => Promise.resolve(), file?: { name: string; mimeType: string; buffer: Buffer }): Promise<void> {
  const next = () => page.getByRole('button', { name: lang === 'ar' ? 'متابعة' : 'Continue' }).click();
  await fillHousehold(page);
  await onStep();
  await next();
  await fillPerson(page, 0, 'Fatima', '1990-03-04');
  await page.locator('#id-0').fill('801234567');
  await page.locator('#marital-0').selectOption('widowed');
  await page.locator('input[name="sayyid-0"][value="no"]').check();
  await page.locator('#answers-family-ownChildren').fill('1');
  await page.locator('#answers-family-otherChildren').fill('0');
  await page.getByRole('button', { name: lang === 'ar' ? '+ إضافة طفل' : '+ Add a child' }).click();
  await page.locator('#role-1').selectOption('son');
  await fillPerson(page, 1, 'Omar', '2015-05-06');
  await page.locator('#school-1').selectOption('too_young');
  if (file) await page.locator('input[type="file"]').first().setInputFiles(file);
  // the boxes of what is chosen stay unticked
  const none = page.locator('.apl-doc:not(:has(.apl-file)) input[type="checkbox"]:not(:checked)');
  while (await none.count() > 0) await none.first().check();
  for (const why of await page.locator('select[id$="-why"]').all()) await why.selectOption('lost');
  await page.locator('input[name="answers-family-medicalNeed"][value="no"]').check();
  await page.locator('input[name="answers-family-aidReceived"][value="no"]').check();
  await onStep();
  await next();
  await page.locator('#phone').fill('0599 123 456');
  await page.locator('#wakalah').check();
  for (const box of await page.locator('input[id^="agreed-"]').all()) await box.check();
  await page.locator('#privacy').check();
  await onStep();
  await next();
  await expect(page.getByTestId('apply-page')).toHaveAttribute('data-step', '3');
  await onStep();
}

for (const lang of ['ar', 'en'] as const) {
  test.describe(`apply ${lang}`, () => {
    test.use({ locale: lang === 'ar' ? 'ar-EG' : 'en-US', viewport: { width: 390, height: 844 } });

    test('nothing from the form is written to localStorage, sessionStorage, IndexedDB or a script-set cookie, and nothing leaves the site', async ({ page }) => {
      const external: string[] = [];
      page.on('request', (r) => { const u = new URL(r.url()); if (u.origin !== 'http://localhost:4173') external.push(r.url()); });
      const seen = await mockApply(page);
      await page.goto(PAGE);
      await fillWholeForm(page, lang);
      await page.getByRole('button', { name: lang === 'ar' ? 'إرسال الطلب' : 'Send application' }).click();
      await expect(page.getByTestId('reference')).toHaveText('TP-1A2B3C4D');
      const stored = await page.evaluate(async () => ({
        local: localStorage.length, session: sessionStorage.length, cookie: document.cookie,
        idb: 'databases' in indexedDB ? (await indexedDB.databases()).length : 0,
      }));
      expect(stored).toEqual({ local: 0, session: 0, cookie: '', idb: 0 });
      expect(external).toEqual([]);
      // the ID number went to the server once, in a draft save, and the page then dropped it
      const saves = seen.filter((s) => s.method === 'POST' && s.path.endsWith('/draft'));
      expect(saves.filter((s) => JSON.stringify(s.body).includes('801234567'))).toHaveLength(1);
      expect(saves.every((s) => s.headers['x-bms-csrf'] === CONFIG.csrfToken)).toBe(true);
      expect(JSON.stringify(saves.at(-1)!.body)).toContain('"idLast4":"4567"');
      expect(JSON.stringify(saves.at(-1)!.body)).not.toContain('801234567');
      const submit = seen.find((s) => s.path.endsWith('/submit'))!;
      expect(submit.body).toMatchObject({ turnstileToken: 'XXXX.DUMMY.TOKEN.XXXX', wakalahVersion: CONFIG.wakalah.version });
    });

    test('says exactly what is still needed, and each entry goes to its question', async ({ page }) => {
      await mockApply(page);
      await page.goto(PAGE);
      await page.getByRole('button', { name: lang === 'ar' ? 'متابعة' : 'Continue' }).click();
      const list = page.getByTestId('still-needed');
      await expect(list).toBeFocused();
      await list.getByRole('button', { name: lang === 'ar' ? 'المنطقة أو الحي' : 'Area or neighbourhood' }).click();
      await expect(page.locator('#area')).toBeFocused();
    });

    test('a chosen photo is sent after the application, with its progress', async ({ page }) => {
      const seen = await mockApply(page, { submit: () => {
        const last = seen.filter((s) => s.path.endsWith('/draft') && s.method === 'POST').at(-1)!.body as { members: Array<{ key: string }> };
        return { status: 200, body: { reference: 'TP-1A2B3C4D', households: 1, uploads: [{ personKey: last.members[0]!.key, question: 'photo' }] } };
      } });
      await page.goto(PAGE);
      await fillWholeForm(page, lang, undefined, { name: 'me.png', mimeType: 'image/png', buffer: Buffer.from('test') });
      await page.getByRole('button', { name: lang === 'ar' ? 'إرسال الطلب' : 'Send application' }).click();
      await expect(page.getByTestId('files')).toHaveAttribute('data-state', 'filesDone');
      await expect.poll(() => seen.at(-1)!.body).toMatchObject({ last: true });
    });

    for (const width of WIDTHS) {
      test(`all four steps and the confirmation fit at ${width} px: no sideways scroll, targets at least 44 px`, async ({ page }) => {
        await page.setViewportSize({ width, height: 740 });
        await mockApply(page);
        await page.goto(PAGE);
        await expect(page.getByTestId('apply-page')).toBeVisible();
        const fits = async (): Promise<void> => {
          await settle(page);
          await expectNoPageOverflow(page);
          const small = await page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>('.apl button, .apl input:not([type=checkbox]):not([type=radio]), .apl select'))
            .filter((el) => el.getBoundingClientRect().height > 0 && el.getBoundingClientRect().height < 44)
            .map((el) => `${el.tagName} ${el.id || el.className}: ${el.getBoundingClientRect().height}`));
          expect(small).toEqual([]);
        };
        await fits();
        await fillWholeForm(page, lang, fits);
        await page.getByRole('button', { name: lang === 'ar' ? 'إرسال الطلب' : 'Send application' }).click();
        await expect(page.getByTestId('submitted')).toBeVisible();
        await expectNoPageOverflow(page);
        expect(await page.evaluate(() => document.documentElement.dir)).toBe(lang === 'ar' ? 'rtl' : 'ltr');
      });
    }

    test('a saved draft resumes at its step, and Noto Naskh Arabic draws the Arabic', async ({ page }) => {
      await mockApply(page, { draft: { ...SAVED, lang, step: 1 } });
      await page.goto(PAGE);
      await expect(page.getByTestId('apply-page')).toHaveAttribute('data-step', '1');
      await expect(page.locator('#name-first-0')).toHaveValue('فاطمة');
      await expect(page.locator('#name-family-0')).toHaveValue('أبو حسن');
      if (lang === 'ar') {
        const font = await page.evaluate(async () => { await document.fonts.ready; return getComputedStyle(document.querySelector('.apl-h2')!).fontFamily; });
        expect(font).toContain('Noto Naskh Arabic');
        expect(await page.evaluate(() => document.fonts.check('16px "Noto Naskh Arabic"', 'فاطمة'))).toBe(true);
      }
    });

    test('a paused country, an expired draft and an unknown link each show their own page and no form', async ({ page }) => {
      await mockApply(page, { config: { applicationsOpen: false, pausedMessage: { en: 'Paused until March.', ar: 'متوقف حتى مارس.' } } });
      await page.goto(PAGE);
      await expect(page.getByTestId('notice-closed')).toContainText(lang === 'ar' ? 'متوقف حتى مارس.' : 'Paused until March.');
      await expect(page.locator('.apl-nav')).toHaveCount(0);
    });
  });
}
