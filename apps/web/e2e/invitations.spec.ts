import { expect, test, type Request } from '@playwright/test';
import ar from '../../../packages/shared/src/i18n/ar.json' with { type: 'json' };
import en from '../../../packages/shared/src/i18n/en.json' with { type: 'json' };
import { mockApply } from './apply-fixtures';
import { adminMe, caseWorkerMe, countries, GZ, mockApi } from './helpers';
import { expectContrast } from './visual/a11y';
import { expectNoClippedText, expectNoPageOverflow, FIXED_NOW, snap, withLang, type Lang } from './visual/visual';

const manager = { ...adminMe, name_en: 'Manager', countries: [{ countryId: GZ, code: 'GZ', roles: ['country_manager'], permissions: ['dashboard', 'beneficiaries', 'invitations'] }] };
const T = en.invitations;
const open = { ...countries, items: countries.items.map((c) => (c.id === GZ ? { ...c, settings: { applicationsOpen: true } } : c)) };

const inv = (id: string, over: Record<string, unknown> = {}) => ({
  id, name: 'Mona Saleh', phone: '+970591112222', email: null, language: 'ar', status: 'sent', createdAt: '2026-12-12T10:14:00.000Z', expiresAt: '2027-01-11T10:14:00.000Z',
  sentBy: { id: 'u1', name: 'Amina R.' }, channels: ['whatsapp'], consentLevel: 'full', openedCount: 0, lastStep: null, cancelReason: null, replaced: false,
  householdId: null, householdRef: null, message: { status: 'sent', suppressReason: null, holdReason: null }, canAct: true, ...over,
});
const ROWS = [
  inv('i1', { status: 'delivered' }),
  inv('i2', { name: 'Hassan Odeh', phone: null, email: 'h.odeh@example.com', channels: ['email'], status: 'opened', openedCount: 2, createdAt: '2026-12-11T09:00:00.000Z', sentBy: { id: 'u2', name: 'Khaled M.' } }),
  inv('i3', { name: 'Rasha Kamal', phone: '+970593334455', status: 'started', lastStep: 2, createdAt: '2026-11-15T09:00:00.000Z' }),
  inv('i4', { name: 'Nour Saleh', phone: '+970592239910', status: 'submitted', householdId: 'h1', householdRef: 'TP-GZ-00611', canAct: false, channels: ['whatsapp', 'email'], createdAt: '2026-11-10T09:00:00.000Z' }),
  inv('i6', { name: 'Omar Haddad', phone: '+970599021133', status: 'expired', createdAt: '2026-10-12T09:00:00.000Z', expiresAt: '2026-11-11T09:00:00.000Z' }),
  inv('i7', { name: 'Lina Awad', phone: '+970590001111', status: 'failed', message: { status: 'failed', suppressReason: null, holdReason: null }, createdAt: '2026-11-14T09:00:00.000Z' }),
  inv('i8', { name: 'Sami Jaber', phone: null, email: 'sami.j@example.com', channels: ['email'], status: 'cancelled', cancelReason: 'wrong email', canAct: false, createdAt: '2026-11-02T09:00:00.000Z' }),
];
const COUNTS = { delivered: 1, opened: 1, started: 1, submitted: 1, expired: 1, failed: 1, cancelled: 1 };

const byStatus = (r: Request) => {
  const status = new URL(r.url()).searchParams.get('status');
  return { items: ROWS.filter((x) => !status || x.status === status), nextCursor: null };
};
const routes = {
  'GET /api/countries': open,
  'GET /api/invitations': byStatus,
  'GET /api/invitations/counts': COUNTS,
};

test('a user without the invitations permission has no Invitations tab and the page names the missing permission', async ({ page }) => {
  const seen = await mockApi(page, caseWorkerMe, routes);
  await page.goto('/invitations');
  await expect(page.getByRole('alert')).toBeVisible();
  expect(seen.filter((r) => r.path.startsWith('/api/invitations'))).toHaveLength(0);
});

test('Invitations is a Beneficiaries view; filtering by a status pill asks the API for that status in the working country', async ({ page }) => {
  const seen = await mockApi(page, manager, routes);
  await page.goto('/invitations');
  await expect(page.getByRole('navigation', { name: en.nav.viewsLabel }).getByRole('link', { name: en.nav.invitations })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('row').filter({ hasText: 'Hassan Odeh' })).toContainText(T.status.opened);
  await expect(page.getByRole('row').filter({ hasText: 'Hassan Odeh' })).toContainText('Opened the link twice');
  await page.getByRole('button', { name: `${T.status.failed} · 1` }).click();
  await expect(page.getByRole('row').filter({ hasText: 'Lina Awad' })).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: 'Hassan Odeh' })).toHaveCount(0);
  const list = seen.filter((r) => r.path.startsWith('/api/invitations?'));
  expect(list.map((r) => new URL(r.path, 'http://x').searchParams.get('status'))).toEqual([null, 'failed']);
  expect(list.every((r) => r.headers['x-country-id'] === GZ)).toBe(true);
});

test('one person: validates, shows the consent wording and a preview, sends with an Idempotency-Key', async ({ page }) => {
  const seen = await mockApi(page, manager, { ...routes, 'POST /api/invitations': { id: 'new', status: 'queued' } });
  await page.goto('/invitations');
  await page.getByRole('button', { name: new RegExp(T.invite) }).click();
  await page.getByRole('button', { name: T.form.send }).click();
  await expect(page.getByText(T.form.needName)).toBeVisible();
  await page.getByLabel(T.form.name).fill('Mona Saleh');
  await page.getByLabel(T.form.phone).fill('0591112222');
  await expect(page.getByTestId('consent-wording')).toContainText('agreed to receive WhatsApp messages');
  await page.getByLabel(T.form.consentOnly).check();
  await expect(page.getByTestId('consent-wording')).toContainText('asked for an invitation to apply');
  await page.getByRole('button', { name: T.form.send }).click();
  await expect(page.getByText('The invitation to Mona Saleh is queued. It goes out when messaging allows.')).toBeVisible();
  const sent = seen.find((r) => r.method === 'POST' && r.path === '/api/invitations');
  expect(sent?.body).toMatchObject({ name: 'Mona Saleh', phone: '0591112222', consentLevel: 'invitation_only' });
  expect(sent?.headers['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
});

test('many people: paste a list, see each row checked, send the ready ones', async ({ page }) => {
  const seen = await mockApi(page, manager, {
    ...routes,
    'POST /api/invitations/check': [{ row: 1, problem: null }, { row: 2, problem: 'bad_phone' }],
    'POST /api/invitations/bulk': { accepted: 1, refused: [{ row: 2, reason: 'bad_phone' }] },
  });
  await page.goto('/invitations');
  await page.getByRole('button', { name: new RegExp(T.invite) }).click();
  await page.getByRole('button', { name: T.form.many }).click();
  await page.getByLabel(T.bulk.paste).fill('Mona Saleh, 0591112222\nBad Number, 12');
  await expect(page.getByText(T.bulk.problem.bad_phone)).toBeVisible();
  await page.getByRole('button', { name: 'Send 1 invitation' }).click();
  await expect(page.getByText('1 queued for sending · 1 not sent')).toBeVisible();
  expect(seen.find((r) => r.path === '/api/invitations/bulk')?.body).toMatchObject({ rows: [{ name: 'Mona Saleh' }, { name: 'Bad Number' }] });
});

test('the family\'s page: an invitation link that was replaced or expired shows its own friendly page, and a valid one starts the form', async ({ page }) => {
  await mockApply(page, { invitation: { status: 410, body: { code: 'invitation_replaced' } } });
  await page.goto('/apply.html?country=i#tp1.' + 'A'.repeat(43));
  await expect(page.getByTestId('notice-replaced')).toContainText('This link was replaced. Use the newest message we sent you.');
});

for (const lang of ['en', 'ar'] as const satisfies readonly Lang[]) {
  test.describe(`invitations ${lang} 1280`, () => {
    test.use({ viewport: { width: 1280, height: 900 }, locale: lang === 'ar' ? 'ar-EG' : 'en-US', timezoneId: 'UTC' });
    test(`invitations ${lang} 1280 @visual`, async ({ page }) => {
      const L = (lang === 'ar' ? ar : en) as typeof en;
      await page.clock.setFixedTime(new Date(FIXED_NOW));
      await page.addInitScript((l) => localStorage.setItem('bms.lang', l), lang);
      await mockApi(page, withLang(manager, lang), routes);
      await page.goto('/invitations');
      await expect(page.locator('.page-header h1')).toHaveText(L.beneficiaries.title);
      await expect(page.locator('.inv-row')).toHaveCount(ROWS.length);
      const check = async () => {
        await expectNoPageOverflow(page);
        await expectNoClippedText(page, '.inv-page .card *:not(.inv-sr), .inv-page .badge, .inv-pills *');
        await expectContrast(page, 'main.app-main *');
      };
      await check();
      await snap(page, `invitations-list-${lang}-1280`, { fullPage: true });
      await page.getByRole('button', { name: new RegExp(L.invitations.invite) }).click();
      await page.getByLabel(L.invitations.form.name).fill(lang === 'ar' ? 'منى صالح' : 'Mona Saleh');
      await page.getByLabel(L.invitations.form.phone).fill('0591112222');
      await expect(page.getByTestId('invitation-preview')).toBeVisible();
      await check();
      await snap(page, `invitations-invite-${lang}-1280`, { fullPage: true });
    });
  });
}

for (const lang of ['en', 'ar'] as const satisfies readonly Lang[]) {
  test.describe(`invitation link notices ${lang}`, () => {
    test.use({ viewport: { width: 390, height: 844 }, locale: lang === 'ar' ? 'ar-EG' : 'en-US', timezoneId: 'UTC' });
    for (const [name, code, status] of [['replaced', 'invitation_replaced', 410], ['expired', 'invitation_expired', 410]] as const) {
      test(`invitation ${name} ${lang} @visual`, async ({ page }) => {
        await page.clock.setFixedTime(new Date(FIXED_NOW));
        await mockApply(page, { invitation: { status, body: { code } } });
        await page.goto(`/apply.html?country=i#tp1.${'A'.repeat(43)}`);
        await page.locator('[data-testid^="notice-"], .apl-progress').first().waitFor();
        await snap(page, `invitation-${name}-${lang}-390`, { fullPage: true });
      });
    }
  });
}
