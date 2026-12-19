import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import en from '../../../packages/shared/src/i18n/en.json' with { type: 'json' };
import { mockApply, SAVED } from './apply-fixtures';
import { adminMe, countries, EG, GZ, mockApi } from './helpers';

/**
 * Phase 4b journeys, web side. The browser talks to a mocked API (as every spec here does), so each journey proves what the
 * screens ask for, show and refuse, with the Twilio and Turnstile answers faked. What the server and worker do in the same
 * journey (approval queues the message, STOP across a shared number, the second spouse scan, the SMS fallback sent once)
 * is proven against a real database in the tests named in each journey's comment.
 */

const manager = { ...adminMe, name_en: 'Manager', countries: [{ countryId: GZ, code: 'GZ', roles: ['country_manager'], permissions: ['dashboard', 'beneficiaries', 'invitations', 'messages', 'records', 'records_edit', 'consent_migration', 'approve_overrides'] }] };
const sysAdmin = { ...adminMe, countries: [{ countryId: GZ, code: 'GZ', roles: ['system_admin'], permissions: ['dashboard', 'users', 'messaging_settings'] }] };
const open = { ...countries, items: countries.items.map((c) => (c.id === GZ ? { ...c, settings: { applicationsOpen: true } } : c)) };
const LINK = `tp1.${'A'.repeat(43)}`;

// ---- Journey 1 ------------------------------------------------------------------------------------------------------
// Server proof: invitations.e2e (invite, consent carry-over, opened count), public apply e2e (draft + idempotent submit),
// families/approval-messaging.e2e.test.ts (approval issues the digital ID and queues the message with a link reference),
// public digital-id e2e (next distribution).
test.describe('journey 1: invitation, two sessions on a 360 px phone, approval, digital ID', () => {
  test.use({ viewport: { width: 360, height: 740 }, locale: 'en-US' });

  test('staff invites; the family fills the form over two sessions and submits; the ID message is queued; the family saves the PNG', async ({ page, context }) => {
    // staff: send the invitation
    const staffSeen = await mockApi(page, manager, { 'GET /api/countries': open, 'GET /api/invitations': { items: [], nextCursor: null }, 'GET /api/invitations/counts': {}, 'POST /api/invitations': { id: 'i1', status: 'queued' } });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/invitations');
    await page.getByRole('button', { name: new RegExp(en.invitations.invite) }).click();
    await page.getByLabel(en.invitations.form.name).fill('Fatima Abu Hasan');
    await page.getByLabel(en.invitations.form.phone).fill('0591112222');
    await page.getByRole('button', { name: en.invitations.form.send }).click();
    await expect(page.getByText('The invitation to Fatima Abu Hasan is queued. It goes out when messaging allows.')).toBeVisible();
    expect(staffSeen.find((r) => r.method === 'POST' && r.path === '/api/invitations')?.body).toMatchObject({ name: 'Fatima Abu Hasan', phone: '0591112222' });

    // family, session 1: opens the link at 360 px, fills the first step; the draft is saved
    const phone = await context.newPage();
    await phone.setViewportSize({ width: 360, height: 740 });
    const first = await mockApply(phone);
    await phone.goto(`/apply.html?country=i#${LINK}`);
    await expect(phone.getByTestId('apply-page')).toHaveAttribute('data-step', '0');
    await phone.locator('input[name="familyType"]').first().check();
    await phone.locator('#governorate').fill('Gaza City');
    await phone.locator('#area').fill('Rimal');
    await phone.locator('#housing').selectOption('renting');
    await phone.locator('#otherParentStatus').selectOption('deceased');
    await phone.getByRole('button', { name: 'Continue' }).click();
    await expect(phone.getByTestId('apply-page')).toHaveAttribute('data-step', '1');
    expect(first.some((s) => s.method === 'POST' && s.path.endsWith('/draft'))).toBe(true);
    expect(await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await phone.close();

    // family, session 2 (hours later): the server's draft comes back at its step; finish and send
    const again = await context.newPage();
    await again.setViewportSize({ width: 360, height: 740 });
    const second = await mockApply(again, { draft: { ...SAVED, lang: 'en', step: 2 }, invitation: { status: 200, body: { countryCode: 'GZ', language: 'en', earlierAnswersExpired: false, resumed: true } } });
    await again.goto(`/apply.html?country=i#${LINK}`);
    await expect(again.getByTestId('apply-page')).toHaveAttribute('data-step', '2');
    await again.getByRole('button', { name: 'Continue' }).click();
    await expect(again.getByTestId('apply-page')).toHaveAttribute('data-step', '3');
    await again.getByRole('button', { name: 'Send application' }).click();
    await expect(again.getByTestId('reference')).toHaveText('TP-1A2B3C4D');
    expect(second.find((s) => s.path.endsWith('/submit'))?.body).toMatchObject({ turnstileToken: 'XXXX.DUMMY.TOKEN.XXXX' });
    await again.close();

    // staff: after approval the digital-ID message shows as queued for that household
    await mockApi(page, manager, { 'GET /api/countries': open, 'GET /api/messages': { items: [{
      id: 'm1', maskedPhone: '+970 59 ••• 2222', purpose: 'approval_digital_id', channel: 'whatsapp', status: 'queued', suppressReason: null, holdReason: null, notBefore: null,
      outcomeUnknown: false, costMicros: null, estCostMicros: 5000, language: 'en', invitation: false, householdRef: 'TP-GZ-00611', fallbackOf: null,
      createdAt: '2026-12-12T08:00:00.000Z', sentAt: null, final: false, canResend: false, canSendOtherChannel: false }], nextCursor: null } });
    await page.goto('/messages');
    await page.getByRole('tab', { name: en.messages.tabs.queued }).click();
    await expect(page.getByRole('row').filter({ hasText: 'TP-GZ-00611' })).toContainText(en.messages.purpose.approval_digital_id);

    // family: opens /id#<token>, sees the next distribution, saves the PNG
    const id = await context.newPage();
    await id.setViewportSize({ width: 360, height: 740 });
    await id.route('**/api/public/digital-id', (route) => route.fulfill({ json: {
      household: { refCode: 'TP-GZ-00611', displayName: 'Fatima Abu Hasan', size: 3, country: { code: 'GZ', nameAr: 'غزة', nameEn: 'Gaza' } },
      holder: { name: 'Fatima Abu Hasan', nameAr: 'فاطمة أبو حسن', nameEn: 'Fatima Abu Hasan', role: 'head' }, members: [], programs: [], beneficiarySince: '2026-12-12',
      nextDistributions: [{ name: 'Winter Food Parcels', date: '2026-12-30', start: '09:00', end: '15:00', location: { name: 'Community centre, Block 4', address: 'Deir al-Balah' } }],
      qrToken: `tp1.${'d'.repeat(43)}` } }));
    await id.goto(`/id.html#tp1.${'d'.repeat(43)}`);
    await expect(id.getByTestId('next-distribution')).toContainText('Winter Food Parcels');
    const [download] = await Promise.all([id.waitForEvent('download'), id.getByRole('button', { name: /Save to phone/ }).click()]);
    expect(download.suggestedFilename()).toBe('family-id-TP-GZ-00611.png');
    expect(readFileSync((await download.path())!).subarray(1, 4).toString()).toBe('PNG');
  });
});

// ---- Journey 2 ------------------------------------------------------------------------------------------------------
// Server proof: distributions/holders.e2e.test.ts "head and spouse cards for one household: scanning either records one
// collection ... the second scan is already collected" and "two holders, two phones offline"; field app: apps/field
// test/scan/classify_test.dart (already collected).
test('journey 2: with spouseCards on, two cards print from one issue; the second scan is refused by the server (see the comment)', async ({ page }) => {
  const HID = 'a2000000-0000-4000-8000-000000000001';
  const t1 = `tp1.${'b'.repeat(43)}`;
  const t2 = `tp1.${'c'.repeat(43)}`;
  const holder = (personId: string, name: string, role: string) => ({ personId, name, role });
  const seen = await mockApi(page, { ...manager, countries: [{ ...manager.countries[0]!, countryId: EG }] }, {
    'GET /api/document-types': { items: [], nextCursor: null },
    [`GET /api/households/${HID}`]: { id: HID, refCode: 'TP-GZ-00418', status: 'active', approvedAt: '2026-02-14T00:00:00Z', familyType: null, intakeSource: 'staff', createdAt: '2026-02-01T00:00:00Z', members: [], links: [], notes: [], documents: [] },
    [`POST /api/households/${HID}/family-token`]: { tokenId: 't1', token: t1, ref: 'TP-GZ-00418', issuedAt: '2026-12-15T00:00:00Z', holder: holder('p1', 'Fatima Abu Hasan', 'head'), cards: [
      { tokenId: 't1', token: t1, ref: 'TP-GZ-00418', issuedAt: '2026-12-15T00:00:00Z', holder: holder('p1', 'Fatima Abu Hasan', 'head'), role: 'head', nameEn: 'Fatima Abu Hasan', nameAr: 'فاطمة أبو حسن' },
      { tokenId: 't2', token: t2, ref: 'TP-GZ-00418', issuedAt: '2026-12-15T00:00:00Z', holder: holder('p2', 'Hasan Abu Hasan', 'spouse'), role: 'spouse', nameEn: 'Hasan Abu Hasan', nameAr: 'حسن أبو حسن' }] },
  });
  await page.goto(`/households/${HID}/id-card?country=${EG}`);
  await page.getByRole('button', { name: 'Issue and print card' }).click();
  await page.getByRole('button', { name: 'Issue the card' }).click();
  await expect(page.getByTestId('card-front')).toHaveCount(2);
  await expect(page.getByTestId('card-back')).toHaveCount(2);
  await expect(page.getByTestId('card-ref')).toHaveText(['TP-GZ-00418', 'TP-GZ-00418']);
  await expect(page.locator('.idc-meta-ar').filter({ hasText: 'بطاقة' })).toHaveCount(1); // only the spouse's face says "Spouse card"
  const html = await page.content();
  expect(html).not.toContain(t1);
  expect(html).not.toContain(t2);
  expect(seen.filter((r) => r.method === 'POST')).toHaveLength(1);
});

// ---- Journey 3 ------------------------------------------------------------------------------------------------------
// Server proof: messaging/hooks.e2e.test.ts '"إيقاف" from a number shared by two persons withdraws WhatsApp for both' and
// 'START on a shared number opens follow-up and restores nothing'.
test('journey 3: a START from a shared number is an open follow-up item that restores nothing; staff record the arrangement', async ({ page }) => {
  const item = { id: 'x1', countryId: GZ, kind: 'start_shared_number', status: 'open', batchId: null, personId: null, maskedPhone: '+970 59 ••• 4412', householdIds: ['h1', 'h2'],
    persons: [{ personId: 'p1', householdId: 'h1', refCode: 'TP-GZ-00001', name: 'Amal' }, { personId: 'p2', householdId: 'h2', refCode: 'TP-GZ-00002', name: 'Basma' }],
    resolution: null, createdAt: '2026-12-12T08:00:00.000Z', resolvedAt: null };
  const seen = await mockApi(page, manager, { 'GET /api/countries': open, 'GET /api/consent-exceptions': [item], 'POST /api/consent-exceptions': { ...item, status: 'resolved' } });
  await page.goto('/consent-exceptions');
  await expect(page.getByText(en.consentFollowUp.kinds.start_shared_number)).toBeVisible();
  await expect(page.getByText('+970 59 ••• 4412')).toBeVisible();
  // a START restores nothing by itself: the item takes the arrangement only, never a grant
  await expect(page.getByText(en.consentFollowUp.noDecisions)).toBeVisible();
  expect(seen.filter((r) => r.method === 'POST')).toHaveLength(0);
  await page.getByRole('button', { name: en.consentFollowUp.resolve }).click();
  await expect.poll(() => seen.filter((r) => r.method === 'POST' && r.path === '/api/consent-exceptions').length).toBe(1);
  expect(seen.find((r) => r.method === 'POST')?.body).toMatchObject({ exceptionId: 'x1', decisions: [] });
});

// ---- Journey 4 ------------------------------------------------------------------------------------------------------
// Server proof: worker/src/jobs/fallback-check.test.ts 'fallback creates one SMS row with fallback key; a second run
// creates none' and 'an unknown outcome ... is never a candidate'.
test('journey 4: a WhatsApp message that was not delivered shows one SMS fallback, labelled as such', async ({ page }) => {
  const row = (id: string, over: Record<string, unknown>) => ({
    id, maskedPhone: '+970 59 ••• 4412', purpose: 'approval_digital_id', channel: 'whatsapp', status: 'delivered', suppressReason: null, holdReason: null, notBefore: null,
    outcomeUnknown: false, costMicros: 5000, estCostMicros: null, language: 'ar', invitation: false, householdRef: 'TP-GZ-00418', fallbackOf: null,
    createdAt: '2026-12-11T08:00:00.000Z', sentAt: '2026-12-11T08:00:05.000Z', final: true, canResend: false, canSendOtherChannel: false, ...over });
  await mockApi(page, manager, { 'GET /api/countries': open, 'GET /api/messages': { items: [
    row('w1', { status: 'undelivered' }),
    row('s1', { channel: 'sms', fallbackOf: 'w1', costMicros: 38000, createdAt: '2026-12-11T08:30:00.000Z', sentAt: '2026-12-11T08:30:05.000Z' })], nextCursor: null } });
  await page.goto('/messages');
  await expect(page.getByRole('row').filter({ hasText: 'TP-GZ-00418' })).toHaveCount(2);
  await expect(page.getByText(en.messages.fallbackOf)).toHaveCount(1);
});

// ---- Journey 5 ------------------------------------------------------------------------------------------------------
// Server proof: messaging/settings.e2e.test.ts and config.e2e.test.ts (validation before activation, no restart, rollback).
test.describe('journey 5: Twilio settings', () => {
  const ACCOUNT = `AC${'a'.repeat(32)}`;
  const KEY = `SK${'b'.repeat(32)}`;
  const base = {
    configVersion: 3, accountSid: ACCOUNT, apiKeySid: KEY, apiKeySecretMask: '1234', authTokenMask: '5678', turnstileSiteKey: null, turnstileSecretMask: null,
    globalPaused: true, lastValidatedAt: '2026-12-12T09:00:00.000Z', lastSyncedAt: '2026-12-12T09:01:00.000Z', lastError: null,
    history: [{ id: '7', configVersion: 2, activatedAt: '2026-12-11T09:00:00.000Z', activatedByName: 'Sara' }], senders: [], templates: [], countries: [], flags: [],
  };

  async function run(page: Page): Promise<void> {
    let state = { ...base };
    const sent: Array<{ path: string; body: { apiKeySecret?: string; expectedConfigVersion: number } }> = [];
    await mockApi(page, sysAdmin, { 'GET /api/messaging/settings': () => state });
    await page.route('**/api/messaging/settings/credentials', async (route) => {
      const body = route.request().postDataJSON() as { apiKeySecret?: string; expectedConfigVersion: number };
      sent.push({ path: 'credentials', body });
      if (body.apiKeySecret === 'bad-secret') {
        return route.fulfill({ status: 422, json: { error: 'credentials_invalid', message: 'x', params: { endpoints: 'account' } } });
      }
      state = { ...state, configVersion: 4, apiKeySecretMask: 'cret', history: [{ id: '8', configVersion: 3, activatedAt: '2026-12-12T09:30:00.000Z', activatedByName: 'Admin' }, ...state.history] };
      return route.fulfill({ json: state });
    });
    await page.route('**/api/messaging/settings/rollback', (route) => {
      sent.push({ path: 'rollback', body: route.request().postDataJSON() as { expectedConfigVersion: number } });
      state = { ...state, configVersion: 5, apiKeySecretMask: '1234' };
      return route.fulfill({ json: state });
    });
    await page.goto('/settings/messaging');
    const T = en.messaging;

    // bad: rejected in words, nothing changes on the page
    await page.getByLabel(T.credentials.apiKeySecret).fill('bad-secret');
    await page.getByRole('button', { name: T.credentials.save }).click();
    await expect(page.getByRole('alert')).toContainText('Twilio did not accept these credentials, so nothing was saved');
    await expect(page.getByText('…1234')).toBeVisible();

    // good: active at once, no reload of the app
    await page.getByLabel(T.credentials.apiKeySecret).fill('good-secret');
    await page.getByRole('button', { name: T.credentials.save }).click();
    await expect(page.getByText(T.credentials.savedNotice)).toBeVisible();
    await expect(page.getByText('…cret')).toBeVisible();
    await expect(page.getByLabel(T.credentials.apiKeySecret)).toHaveValue('');

    // roll back to the earlier set
    await page.getByRole('button', { name: T.credentials.rollback }).first().click();
    await expect(page.getByText(T.credentials.rolledBack)).toBeVisible();
    await expect(page.getByText('…1234')).toBeVisible();
    expect(sent.map((r) => [r.path, r.body.expectedConfigVersion])).toEqual([['credentials', 3], ['credentials', 3], ['rollback', 4]]);
  }

  test('save bad is rejected; save good is active without a restart; rollback restores the earlier set', async ({ page }) => { await run(page); });
});
