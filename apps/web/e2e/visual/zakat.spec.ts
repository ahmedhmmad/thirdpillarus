import { expect, type Request } from '@playwright/test';
import ar from '../../../../packages/shared/src/i18n/ar.json' with { type: 'json' };
import en from '../../../../packages/shared/src/i18n/en.json' with { type: 'json' };
import { EG, mockApi } from '../helpers';
import { wordingDraft, wordingV01, wordingV1 } from '../wakalah-fixture';
import { expectContrast, expectFocusVisible } from './a11y';
import { LONG_AR_NAME, REF } from './fixtures';
import { expectNoClippedText, expectNoPageOverflow, forEachLook, snap, withLang } from './visual';

const P1 = 'f1111111-1111-4111-8111-111111111111';
const P2 = 'f2222222-2222-4222-8222-222222222222';
const H1 = 'a1111111-1111-4111-8111-111111111111';
const meWith = (permissions: string[]) => ({
  id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', email: 'u@example.org', name_ar: 'موظف', name_en: 'Staff', locale: 'en', isSystemAdmin: false,
  countries: [{ countryId: EG, code: 'EG', roles: ['x'], permissions }],
});
const person = (id: string, over: Record<string, unknown> = {}) => ({
  id, roleInHousehold: 'child', nameAr: null, nameEn: 'Child', dob: '2018-05-05', gender: 'male', maritalStatus: null, idLast4: null, deceased: false,
  relationToHead: null, schooling: null, phones: [], determination: null, wakalahScopes: [], ...over,
});
const household = {
  id: H1, refCode: REF, status: 'active', familyType: 'single_mother', intakeSource: 'staff', approvedAt: '2026-12-01T00:00:00Z', createdAt: '2026-11-01T00:00:00Z',
  members: [person(P1, { roleInHousehold: 'head', nameAr: LONG_AR_NAME, nameEn: null, dob: '1990-01-01', gender: 'female' }), person(P2, { nameAr: 'عمر', nameEn: 'Omar' })],
  links: [], notes: [], documents: [],
};
const version = {
  id: 's1', countryId: null, goldNisabGrams: '87.48', silverNisabGrams: '612.36', thresholdMetal: 'gold', priceSource: 'global', banuHashimMayReceive: false,
  reassessMonths: 12, childRule: 'follow_guardian', reason: 'حكم العالم الشرعي في المسألة', reference: 'Fatwa 12', effectiveFrom: '2026-01-01T00:00:00Z', createdAt: '2026-01-01T00:00:00Z',
};
const past = { id: 'a1', answers: { muslim: 'yes', sayyid: 'no', wealth: null }, outcome: 'eligible', reasons: [], closeToNisab: true, kind: 'intake', detail: 'تفاصيل التقييم الأول', createdAt: '2026-12-01T00:00:00Z', createdBy: null };

forEachLook('zakat-settings', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  await mockApi(page, withLang(meWith(['zakat_settings']), lang), {
    'GET /api/zakat/settings': { current: version, versions: [version] },
    'POST /api/zakat/settings': (r: Request) => (new URL(r.url()).searchParams.get('preview') === 'true' ? { becomeEligible: 3, becomeIneligible: 2, ineligibleWithBalance: 1 } : { id: 's9' }),
  });
  await page.goto('/zakat-settings');
  await expect(page.locator('.page-header h1')).toHaveText(T.zakat.settings.title);

  // ZakatSettings.dc.html: a 780 px form column; "Nisab" and "Rules applied" are cards with an auto-fit grid of fields.
  const form = page.getByRole('form', { name: T.zakat.settings.title });
  const col = (await form.boundingBox())!;
  expect(col.width).toBeLessThanOrEqual(780 + 1);
  const cards = form.locator('.card');
  await expect(cards.nth(0).locator('h2')).toHaveText(T.zakat.settings.nisabTitle);
  await expect(cards.nth(1).locator('h2')).toHaveText(T.zakat.settings.rulesTitle);
  await expect(cards.nth(0).locator('.grid')).toHaveCSS('display', 'grid');

  await page.getByLabel(T.zakat.settings.goldGrams).fill('87.48');
  await page.getByLabel(T.zakat.settings.silverGrams).fill('612.36');
  await page.getByLabel(T.zakat.settings.metal).selectOption('gold');
  await page.getByLabel(T.zakat.settings.priceSource).selectOption('global');
  await page.getByLabel(T.zakat.settings.banu).selectOption('no');
  await page.getByLabel(T.zakat.settings.reassess).selectOption('adhoc');
  await page.getByLabel(T.zakat.settings.childRule).selectOption('follow_guardian');
  await page.getByLabel(T.zakat.settings.reason).fill('Scholar ruling');
  await page.getByLabel(T.zakat.settings.reference).fill('Fatwa 13');
  await page.getByRole('button', { name: T.zakat.settings.preview }).click();
  const preview = page.getByTestId('settings-preview');
  await expect(preview).toHaveClass(/emphasis/);
  await expect(preview).toHaveCSS('border-top-width', '2px');

  // The history is a table inside a scroll wrapper.
  await expect(page.locator('.table-wrap > table.table')).toBeVisible();
  await expect(page.locator('.table-wrap')).toHaveCSS('overflow-x', 'auto');

  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.card *, .table td');
  await expectContrast(page, 'main.app-main *');
  await expectFocusVisible(page, page.getByRole('button', { name: T.zakat.settings.save }));
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `zakat-settings-${lang}-${vp}`, { fullPage: true });
});

forEachLook('assessment', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  await mockApi(page, withLang(meWith(['dashboard', 'beneficiaries', 'records', 'records_edit', 'zakat_assessment']), lang), {
    [`GET /api/households/${H1}`]: household,
    [`GET /api/persons/${P1}/wakalah`]: [],
    [`GET /api/persons/${P1}/assessments`]: { current: null, items: [past] },
    'GET /api/zakat/settings': { current: version, versions: [version] },
  });
  await page.goto(`/beneficiaries/${H1}?country=${EG}`);
  await page.getByRole('row').nth(1).getByRole('button', { name: T.beneficiaries.person.open }).click();
  const panel = page.getByTestId('person-panel');

  // ZakatAssessment.dc.html: the live outcome box takes the review tone for an unsure answer.
  const form = panel.getByRole('form', { name: T.zakat.assess.title });
  const pick = (q: string, v: string) => form.getByRole('group', { name: q }).getByRole('radio', { name: v, exact: true }).check();
  // The answers are real radios: arrow keys move the choice.
  await pick(T.zakat.assess.muslim, T.intake.tri.yes);
  await form.getByRole('group', { name: T.zakat.assess.muslim }).getByRole('radio', { name: T.intake.tri.yes, exact: true }).focus();
  await page.keyboard.press('ArrowDown');
  await expect(form.getByRole('group', { name: T.zakat.assess.muslim }).getByRole('radio', { name: T.intake.tri.no, exact: true })).toBeChecked();
  await pick(T.zakat.assess.muslim, T.intake.tri.unsure);
  await pick(T.zakat.assess.sayyid, T.intake.tri.no);
  const box = form.getByTestId('zakat-badge');
  await expect(box).toHaveAttribute('data-state', 'needs_review');
  await expect(box).toHaveCSS('background-color', 'rgb(251, 235, 211)');
  await expect(box).toHaveCSS('border-top-color', 'rgb(240, 211, 166)');
  await expect(box).toHaveCSS('color', 'rgb(77, 48, 8)');
  await form.getByLabel(T.intake.wealth.ask, { exact: true }).selectOption('no');
  await pick(T.zakat.assess.muslim, T.intake.tri.no);
  await expect(box).toHaveCSS('background-color', 'rgb(251, 227, 222)');
  await expect(box).toHaveCSS('border-top-color', 'rgb(240, 194, 184)');
  await pick(T.zakat.assess.muslim, T.intake.tri.unsure);

  // The history table scrolls inside the panel instead of overflowing it.
  const wrap = panel.locator('[data-testid="assessment"] .table-wrap');
  await expect(wrap).toHaveCSS('overflow-x', 'auto');
  const p = (await panel.boundingBox())!;
  const w = (await wrap.boundingBox())!;
  expect(w.x).toBeGreaterThanOrEqual(p.x - 1);
  expect(w.x + w.width).toBeLessThanOrEqual(p.x + p.width + 1);

  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '[data-testid="assessment"] *');
  await expectContrast(page, '[data-testid="assessment"] *');
  await expectFocusVisible(page, form.getByRole('group', { name: T.zakat.assess.muslim }).getByRole('radio', { name: T.intake.tri.unsure, exact: true }));
  await expectFocusVisible(page, form.getByRole('button', { name: T.zakat.assess.save }));
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `assessment-${lang}-${vp}`, { fullPage: true });
});

forEachLook('wakalah', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  await mockApi(page, withLang(meWith(['dashboard', 'beneficiaries', 'records', 'records_edit']), lang), {
    [`GET /api/households/${H1}`]: household,
    [`GET /api/persons/${P1}/wakalah`]: [],
  });
  await page.goto(`/beneficiaries/${H1}?country=${EG}`);
  await page.getByRole('row').nth(1).getByRole('button', { name: T.beneficiaries.person.open }).click();
  const form = page.getByRole('form', { name: T.intake.wakalah.record });

  // WakalahForm.dc.html: numbered sections; the read-aloud text is a tile, Arabic right to left at body line height.
  await expect(form.locator('.zk-sec')).toHaveCount(4);
  const arText = form.getByTestId('wording-ar');
  await expect(arText).toHaveClass(/tile/);
  await expect(arText).toHaveAttribute('dir', 'rtl');
  const lh = await arText.evaluate((el) => ({ line: parseFloat(getComputedStyle(el).lineHeight), size: parseFloat(getComputedStyle(el).fontSize) }));
  expect(lh.line / lh.size).toBeCloseTo(lang === 'ar' ? 1.8 : 1.5, 1);
  await expectNoClippedText(page, '[data-testid^="wording-"], [data-testid^="wording-"] *');

  // The signing radios stay radios, drawn as pills.
  const guardian = form.getByLabel(T.zakat.wakalah.guardian);
  await expect(guardian).toHaveAttribute('type', 'radio');
  await guardian.check();
  const pill = form.locator('label.zk-choice').filter({ hasText: T.zakat.wakalah.guardian });
  await expect(pill).toHaveCSS('background-color', 'rgb(2, 21, 90)');
  await expect(pill).toHaveCSS('border-radius', '999px');
  await expect(form.getByLabel(T.zakat.wakalah.self)).not.toBeChecked();
  await page.keyboard.press('ArrowUp');
  await expect(form.getByLabel(T.zakat.wakalah.self)).toBeChecked();

  // Witness fields appear under the consent method.
  await form.getByRole('group', { name: T.intake.wakalah.method }).getByRole('radio', { name: T.intake.wakalah.methods.verbal_witness }).check();
  await expect(form.getByLabel(T.intake.wakalah.witness1)).toBeVisible();

  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.zk-sec *');
  await expectContrast(page, '[data-testid="wakalah"] *');
  await expectFocusVisible(page, form.getByLabel(T.zakat.wakalah.self));
  await expectFocusVisible(page, form.getByRole('group', { name: T.intake.wakalah.method }).getByRole('radio', { name: T.intake.wakalah.methods.verbal_witness }));
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `wakalah-${lang}-${vp}`, { fullPage: true });
});

forEachLook('wakalah-wording', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  const next = { ...wordingDraft(), id: 'b0000000-0000-4000-8000-000000000003' };
  await mockApi(page, withLang(meWith(['zakat_settings']), lang), {
    'GET /api/zakat/settings': { current: version, versions: [version] },
    'GET /api/wakalah/wording/versions': { current: wordingV1(), draft: next, versions: [wordingV1(), wordingV01()] },
  });
  await page.goto('/zakat-settings');
  await page.getByRole('tab', { name: T.zakat.wording.tab }).click();
  await expect(page.getByTestId('wording-in-use').locator('.badge.tone-success')).toHaveText(T.zakat.wording.approved);

  // Both languages of every part, each in its own direction.
  const form = page.getByRole('form', { name: T.zakat.wording.draftTitle });
  await expect(form.locator('textarea')).toHaveCount(16);
  const pair = form.getByRole('group', { name: T.zakat.wording.f.statement });
  await expect(pair.getByLabel(T.zakat.wording.langAr)).toHaveAttribute('dir', 'rtl');
  await expect(pair.getByLabel(T.zakat.wording.langEn)).toHaveAttribute('dir', 'ltr');
  await page.getByRole('form', { name: T.zakat.wording.approveTitle }).getByLabel(T.zakat.settings.reference).fill('Fatwa 13');
  // The first text stays readable, and still says nobody approved it.
  const first = page.getByTestId('wording-v0.1');
  await first.locator('summary').click();
  await expect(first.locator('.badge.tone-warn')).toHaveText(T.zakat.wording.neverApproved);

  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.ww .tile *, .ww-facts *, .ww .badge');
  await expectContrast(page, 'main.app-main *');
  await expectFocusVisible(page, pair.getByLabel(T.zakat.wording.langAr));
  await expectFocusVisible(page, page.getByRole('button', { name: T.zakat.wording.approve, exact: true }));
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `wakalah-wording-${lang}-${vp}`, { fullPage: true });
});

forEachLook('wakalah-accepted', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  const { textEn, textAr } = wordingV01();
  await mockApi(page, withLang(meWith(['dashboard', 'beneficiaries', 'records']), lang), {
    [`GET /api/households/${H1}`]: household,
    [`GET /api/persons/${P1}/wakalah`]: [{
      id: 'w1', personId: P1, onBehalfOfMinor: false, scopes: ['orphan', 'other'], otherProject: 'Water tank', wordingVersion: 'v0.1', consentMethod: 'signature', validFrom: '2026-12-01', validUntil: null, revokedAt: null,
      signedByName: { nameEn: null, nameAr: LONG_AR_NAME }, signedAsGuardian: true, acceptedText: { textEn, textAr }, newerWording: 'v1.0',
    }],
  });
  await page.goto(`/beneficiaries/${H1}?country=${EG}`);
  await page.getByRole('row').nth(1).getByRole('button', { name: T.beneficiaries.person.open }).click();
  const accepted = page.getByTestId('wakalah-accepted');
  await accepted.locator('summary').click();
  await expect(accepted).toContainText(`${textEn.other.replace('{project}', 'Water tank')}`);
  await expect(page.getByTestId('wakalah-newer')).toBeVisible();
  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '[data-testid="wakalah"] *');
  await expectContrast(page, '[data-testid="wakalah"] *');
  await expectFocusVisible(page, accepted.locator('summary'));
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `wakalah-accepted-${lang}-${vp}`, { fullPage: true });
});

/** A scribble that stands for a signature. */
const SCRIBBLE = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="120"><rect width="320" height="120" fill="#fff"/><path d="M20 80 C60 10 90 110 130 60 S200 20 230 70 290 50 300 40" fill="none" stroke="#111" stroke-width="4"/></svg>')}`;

forEachLook('wakalah-evidence', async ({ page, lang, vp }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  const { textEn, textAr } = wordingV01();
  const row = (id: string, over: object) => ({
    id, personId: P1, onBehalfOfMinor: false, scopes: ['rent'], otherProject: null, wordingVersion: 'v0.1', consentMethod: 'signature', validFrom: '2026-12-01', validUntil: null, revokedAt: null,
    signedByName: { nameEn: null, nameAr: LONG_AR_NAME }, signedAsGuardian: false, acceptedText: { textEn, textAr }, newerWording: null, evidence: null, ...over,
  });
  await mockApi(page, withLang(meWith(['dashboard', 'beneficiaries', 'records']), lang), {
    [`GET /api/households/${H1}`]: household,
    [`GET /api/persons/${P1}/wakalah`]: [row('w1', { evidence: 'received' }), row('w2', { scopes: ['orphan'], consentMethod: 'thumbprint', evidence: 'waiting' }), row('w3', { scopes: ['school'] })],
    [`GET /api/persons/${P1}/wakalah/w1/evidence`]: { files: [{ kind: 'consent_signature', status: 'received', url: SCRIBBLE }] },
  });
  await page.goto(`/beneficiaries/${H1}?country=${EG}`);
  await page.getByRole('row').nth(1).getByRole('button', { name: T.beneficiaries.person.open }).click();
  const evidence = page.getByTestId('wakalah-evidence');
  await expect(evidence).toHaveCount(2);
  await expect(evidence.nth(1)).toHaveText(T.zakat.wakalah.evidence.waiting.thumbprint);
  const show = evidence.first().getByRole('button', { name: T.zakat.wakalah.evidence.show.signature });
  await expectFocusVisible(page, show);
  await show.click();
  await expect(evidence.first().getByRole('img', { name: T.zakat.wakalah.evidence.alt.signature })).toBeVisible();
  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '[data-testid="wakalah"] *');
  await expectContrast(page, '[data-testid="wakalah"] *');
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `wakalah-evidence-${lang}-${vp}`, { fullPage: true });
});
