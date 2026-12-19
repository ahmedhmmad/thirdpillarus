import { expect } from '@playwright/test';
import ar from '../../../../packages/shared/src/i18n/ar.json' with { type: 'json' };
import en from '../../../../packages/shared/src/i18n/en.json' with { type: 'json' };
import { adminMe, GZ, mockApi } from '../helpers';
import { expectContrast } from './a11y';
import { expectNoClippedText, expectNoPageOverflow, forEachLook, snap, withLang } from './visual';

// The legacy consent migration and the consent follow-up screens (System Admin, Country Manager). No prototype page exists for them:
// they follow the staff screens (cards, tables, pill tabs, tokens), checked here in en and ar at desktop and mobile widths.
const me = { ...adminMe, countries: [{ countryId: GZ, code: 'GZ', roles: ['system_admin'], permissions: ['dashboard', 'beneficiaries', 'consent_migration', 'approve_overrides'] }] };

const summary = {
  totalBeneficiaries: 12480, eligible: 11920, validPhone: 11204, alreadyConsented: 312, optedOut: 87, missingPhone: 640, invalidPhone: 76, notEligible: 560,
  sharedWithinHousehold: 1420, sharedAcrossHouseholds: 133, sharedAcrossNumbers: 61, relativeNumber: 45, ambiguous: 9, exceptionResolved: 0, toGrant: 10618, partlyOptedOutTuples: 24,
};
const dryRun = { dryRunId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', countryId: GZ, cutoff: '2026-11-30', hash: 'a'.repeat(64), summary, csv: 'category,reference,person,number\n' };
const batches = [
  { id: 'b1', countryId: GZ, label: 'Legacy consent, cutoff 2026-06-01', cutoff: '2026-06-01', status: 'applied', undone: false, events: { granted: 9402, withdrawn: 0 }, createdAt: '2026-12-01T08:00:00.000Z', appliedAt: '2026-12-01T08:03:00.000Z' },
  { id: 'b2', countryId: GZ, label: 'Legacy consent, cutoff 2026-03-01', cutoff: '2026-03-01', status: 'applied', undone: true, events: { granted: 120, withdrawn: 240 }, createdAt: '2026-11-20T08:00:00.000Z', appliedAt: '2026-11-20T08:03:00.000Z' },
  { id: 'b3', countryId: GZ, label: 'Legacy consent, cutoff 2026-11-30', cutoff: '2026-11-30', status: 'queued', undone: false, events: { granted: 0, withdrawn: 0 }, createdAt: '2026-12-12T09:00:00.000Z', appliedAt: null },
];
const person = (id: string, name: string, ref: string) => ({ personId: id, householdId: `h-${id}`, refCode: ref, name });
const exceptions = [
  { id: 'x1', countryId: GZ, kind: 'shared_across_households', status: 'open', batchId: 'b1', personId: null, maskedPhone: '+970 59 ••• 4412', householdIds: ['h1', 'h2'],
    persons: [person('p1', 'أمل محمود أحمد الشريف', 'TP-GZ-00418'), person('p2', 'Basma Haddad', 'TP-GZ-00419')], resolution: null, createdAt: '2026-12-11T08:00:00.000Z', resolvedAt: null },
  { id: 'x2', countryId: GZ, kind: 'relative_number', status: 'open', batchId: 'b1', personId: 'p3', maskedPhone: '+970 59 ••• 7731', householdIds: ['h3'],
    persons: [person('p3', 'Khaled Nasser', 'TP-GZ-00502')], resolution: null, createdAt: '2026-12-11T08:00:00.000Z', resolvedAt: null },
  { id: 'x3', countryId: GZ, kind: 'start_shared_number', status: 'open', batchId: null, personId: null, maskedPhone: '+970 59 ••• 1190', householdIds: [], persons: [], resolution: null, createdAt: '2026-12-10T08:00:00.000Z', resolvedAt: null },
];

forEachLook('consent-migration', async ({ page, lang }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  await mockApi(page, withLang(me, lang), { 'GET /api/consent-migration/batches': batches, 'POST /api/consent-migration/dry-run': dryRun });
  await page.goto(`/consent-migration?country=${GZ}`);
  await expect(page.getByRole('heading', { level: 1, name: T.consentMigration.title })).toBeVisible();
  await page.getByLabel(T.consentMigration.dry.evidence).fill(lang === 'ar' ? 'نماذج التسجيل الورقية الموقّعة عام 2024، محفوظة في الصندوق 7' : 'Paper registration forms signed in 2024, kept in box 7');
  await page.getByLabel(T.consentMigration.dry.cutoff).fill('2026-11-30');
  await page.getByRole('button', { name: T.consentMigration.dry.run }).click();

  // The result table: the headline rows are bold navy, numbers are tabular and end-aligned, lists only where a count is above zero.
  const grant = page.locator('[data-row="toGrant"]');
  await expect(grant).toBeVisible();
  await expect(grant.locator('th')).toHaveCSS('font-weight', '700');
  await expect(page.locator('[data-row="exceptionResolved"] button')).toHaveCount(0);
  await expect(page.locator('[data-row="optedOut"]').getByRole('button', { name: T.consentMigration.result.list })).toBeVisible();
  // The run needs the exact typed words; the batches show their state and the undone one is marked.
  await expect(page.getByRole('button', { name: T.consentMigration.run.submit })).toBeDisabled();
  await expect(page.locator('[data-batch="b2"]')).toContainText(T.consentMigration.batches.undone);
  await expect(page.locator('[data-batch="b1"]').getByRole('button', { name: T.consentMigration.batches.undo })).toHaveCSS('min-height', '44px');

  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.cm-page h1, .cm-page h2, .cm-table th, .cm-table td, .badge, .cm-help, button, label');
  await expectContrast(page, '.cm-page *');
  await snap(page, `consent-migration-${lang}-${(page.viewportSize()?.width ?? 1440) < 600 ? 'mobile' : 'desktop'}`, { fullPage: true });
});

forEachLook('consent-follow-up', async ({ page, lang }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  await mockApi(page, withLang(me, lang), { 'GET /api/consent-exceptions': exceptions });
  await page.goto(`/consent-exceptions?country=${GZ}`);
  await expect(page.getByRole('heading', { level: 1, name: T.consentFollowUp.title })).toBeVisible();
  const shared = page.locator('[data-exception="x1"]');
  await expect(shared).toContainText(T.consentFollowUp.kinds.shared_across_households);
  // the number keeps its direction in Arabic
  await expect(shared.locator('bdi.ltr').first()).toHaveCSS('direction', 'ltr');
  // Resolve stays off until every person on the number has a decision
  await expect(shared.getByRole('button', { name: T.consentFollowUp.resolve })).toBeDisabled();
  await shared.getByRole('group').first().getByLabel(T.consentFollowUp.grant).check();
  await shared.getByRole('group').nth(1).getByLabel(T.consentFollowUp.decline).check();
  await expect(shared.getByRole('button', { name: T.consentFollowUp.resolve })).toBeEnabled();
  await expect(page.locator('[data-exception="x3"]')).toContainText(T.consentFollowUp.noDecisions);

  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.cm-page h1, .cm-item h2, .cm-item h3, .cm-person, .badge, .cm-help, .tabs-pills [role="tab"], button, label');
  await expectContrast(page, '.cm-page *');
  await snap(page, `consent-follow-up-${lang}-${(page.viewportSize()?.width ?? 1440) < 600 ? 'mobile' : 'desktop'}`, { fullPage: true });
});
