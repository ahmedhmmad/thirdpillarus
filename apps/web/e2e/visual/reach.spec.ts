import { expect } from '@playwright/test';
import ar from '../../../../packages/shared/src/i18n/ar.json' with { type: 'json' };
import en from '../../../../packages/shared/src/i18n/en.json' with { type: 'json' };
import { caseWorkerMe, GZ, mockApi } from '../helpers';
import { expectFocusVisible } from './a11y';
import { LONG_AR_NAME, REF } from './fixtures';
import { expectNoClippedText, expectNoPageOverflow, forEachLook, snap, withLang } from './visual';

// The messages and digital ID tab of the household record (Profile.dc.html "Digital ID", "Communications", "Privacy and messages").
const STAFF = ['dashboard', 'beneficiaries', 'records', 'records_edit'];
const me = { ...caseWorkerMe, countries: [{ countryId: GZ, code: 'GZ', roles: ['case_worker'], permissions: STAFF }] };
const HH = 'a1111111-1111-4111-8111-111111111111';
const HEAD = 'f1111111-1111-4111-8111-111111111111';
const SPOUSE = 'f2222222-2222-4222-8222-222222222222';
const D1 = 'd1111111-1111-4111-8111-111111111111';
const D2 = 'd2222222-2222-4222-8222-222222222222';

const member = (id: string, over: Record<string, unknown>) => ({
  id, roleInHousehold: 'child', nameAr: null, nameEn: 'Child', dob: '1990-01-01', gender: 'female', maritalStatus: null, idLast4: null, deceased: false,
  relationToHead: null, schooling: null, phones: [], determination: null, wakalahScopes: [], ...over,
});
const household = {
  id: HH, refCode: REF, status: 'active', familyType: 'two_parents', intakeSource: 'staff', approvedAt: '2026-12-01T00:00:00Z', createdAt: '2026-11-01T00:00:00Z',
  members: [member(HEAD, { roleInHousehold: 'head', nameAr: LONG_AR_NAME, nameEn: null, phones: ['+970591234412'] }), member(SPOUSE, { roleInHousehold: 'spouse', nameAr: 'سمير', nameEn: 'Samir', gender: 'male' })],
  links: [], notes: [], documents: [],
};
const reach = {
  familyEmailAllowed: true, spouseCards: true, digitalIdOnApproval: true,
  persons: [
    { id: HEAD, nameAr: LONG_AR_NAME, nameEn: null, role: 'head', deceased: false, contacts: [{ kind: 'phone', key: 'p:1', masked: '+970 59 ••• 4412' }, { kind: 'email', key: 'e:f@example.org', masked: 'f•••@example.org' }] },
    { id: SPOUSE, nameAr: 'سمير', nameEn: 'Samir', role: 'spouse', deceased: false, contacts: [{ kind: 'phone', key: 'p:2', masked: '+970 59 ••• 7731' }] },
  ],
  consent: [
    { personId: HEAD, contactKey: 'p:1', channel: 'whatsapp', purpose: 'application_updates', status: 'granted', source: 'staff_intake', recordedAt: '2026-12-01T08:00:00.000Z' },
    { personId: HEAD, contactKey: 'p:1', channel: 'whatsapp', purpose: 'digital_id', status: 'granted', source: 'staff_intake', recordedAt: '2026-12-01T08:00:00.000Z' },
    { personId: HEAD, contactKey: 'p:1', channel: 'sms', purpose: 'digital_id', status: 'withdrawn', source: 'staff_withdrawal', recordedAt: '2026-12-05T08:00:00.000Z' },
    { personId: HEAD, contactKey: 'e:f@example.org', channel: 'email', purpose: 'digital_id', status: 'granted', source: 'public_form', recordedAt: '2026-12-01T08:00:00.000Z' },
  ],
  digitalIds: [
    { id: D1, holderPersonId: HEAD, holderRole: 'head', issuedAt: '2026-12-01T09:00:00.000Z', revokedAt: null, revokeReason: null, lastMessage: { status: 'delivered', suppressReason: null, channel: 'whatsapp', createdAt: '2026-12-01T09:00:01.000Z' } },
    { id: D2, holderPersonId: SPOUSE, holderRole: 'spouse', issuedAt: '2026-12-01T09:00:00.000Z', revokedAt: null, revokeReason: null, lastMessage: { status: 'suppressed', suppressReason: 'no_consent', channel: 'whatsapp', createdAt: '2026-12-01T09:00:01.000Z' } },
  ],
  messages: [
    { id: 'm1', personId: SPOUSE, purpose: 'approval_digital_id', channel: 'whatsapp', status: 'suppressed', suppressReason: 'no_consent', digitalIdId: D2, createdAt: '2026-12-01T09:00:01.000Z', sentAt: null },
    { id: 'm2', personId: HEAD, purpose: 'approval_digital_id', channel: 'email', status: 'sent', suppressReason: null, digitalIdId: D1, createdAt: '2026-12-01T09:00:01.000Z', sentAt: '2026-12-01T09:00:04.000Z' },
    { id: 'm3', personId: HEAD, purpose: 'approval_digital_id', channel: 'whatsapp', status: 'read', suppressReason: null, digitalIdId: D1, createdAt: '2026-12-01T09:00:01.000Z', sentAt: '2026-12-01T09:00:03.000Z' },
    { id: 'm4', personId: HEAD, purpose: 'application_received', channel: 'whatsapp', status: 'delivered', suppressReason: null, digitalIdId: null, createdAt: '2026-11-01T09:00:01.000Z', sentAt: '2026-11-01T09:00:03.000Z' },
  ],
};

forEachLook('household-reach', async ({ page, lang }) => {
  const T = (lang === 'ar' ? ar : en) as typeof en;
  await mockApi(page, withLang(me, lang), {
    [`GET /api/households/${HH}`]: household, [`GET /api/persons/${HEAD}/wakalah`]: [], [`GET /api/households/${HH}/reach`]: reach,
  });
  await page.goto(`/beneficiaries/${HH}?country=${GZ}`);
  await page.getByRole('tab', { name: T.beneficiaries.tabs.reach }).click();

  // Digital ID: a card per holder (tile), state chip, how the link went; actions are 44 px buttons.
  const head = page.locator(`[data-holder="${HEAD}"]`);
  await expect(head).toContainText(T.reach.id.active);
  await expect(head).toContainText(T.messages.status.delivered);
  const spouse = page.locator(`[data-holder="${SPOUSE}"]`);
  await expect(spouse).toContainText(T.reach.notSent.replace('{reason}', T.reach.reason.no_consent));
  await expect(page.getByRole('heading', { level: 2, name: T.reach.id.title })).toHaveCSS('color', 'rgb(2, 21, 90)');
  await expect(page.locator('.reach-block').first()).toHaveCSS('border-top-left-radius', '12px');
  await expect(head.getByRole('button', { name: T.reach.id.resend })).toHaveCSS('min-height', '44px');

  // Consent: one cell per channel and kind of message, Yes / No / not recorded.
  await expect(page.locator('[data-cell="whatsapp:digital_id"]').first()).toHaveText(T.reach.consent.yes);
  await expect(page.locator('[data-cell="sms:digital_id"]').first()).toHaveText(T.reach.consent.no);
  await expect(page.locator('[data-cell="sms:application_updates"]').first()).toHaveText(T.reach.consent.notRecorded);
  // Messages: the masked number keeps its direction in Arabic.
  await expect(page.locator('.reach-contact bdi').first()).toHaveCSS('direction', 'ltr');

  await expectNoPageOverflow(page);
  await expectNoClippedText(page, '.reach-block h2, .reach-block h3, .reach-history li, .badge, .reach-why, [role="tab"], button');
  await expectFocusVisible(page, head.getByRole('button', { name: T.reach.id.resend }));
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await snap(page, `household-reach-${lang}-${vp(page)}`, { fullPage: true });
});

function vp(page: { viewportSize(): { width: number } | null }): 'desktop' | 'mobile' {
  return (page.viewportSize()?.width ?? 1440) < 600 ? 'mobile' : 'desktop';
}
