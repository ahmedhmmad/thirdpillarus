import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import en from '../../../../../packages/shared/src/i18n/en.json';
import { adminMe, caseWorkerMe } from '../../../e2e/helpers';
import { adminTabs } from '../../app/nav';
import type { Me } from '../auth/me';
import { formatDate } from '../../i18n/format';
import { createI18n } from '../../i18n';
import { TwilioSettings } from './TwilioSettings';
import type { Settings } from './messaging-api';

const GZ = '11111111-1111-4111-8111-111111111111';
const admin = { ...adminMe, countries: [{ ...adminMe.countries[0]!, permissions: ['messaging_settings'] }] };

const base: Settings = {
  configVersion: 3, accountSid: `AC${'a'.repeat(32)}`, apiKeySid: `SK${'b'.repeat(32)}`,
  apiKeySecretMask: '1234', authTokenMask: '5678', turnstileSiteKey: null, turnstileSecretMask: null,
  globalPaused: true, lastValidatedAt: '2026-12-17T09:00:00.000Z', lastSyncedAt: '2026-12-17T09:01:00.000Z', lastError: null,
  history: [{ id: '7', configVersion: 2, activatedAt: '2026-12-16T09:00:00.000Z', activatedByName: 'Sara' }],
  senders: [
    { sid: 'WA1', kind: 'whatsapp', address: 'whatsapp:+970500000000', state: 'available', lastSeenAt: '2026-12-17T09:01:00.000Z' },
    { sid: 'MG1', kind: 'sms_number', address: '+970500000001', state: 'available', lastSeenAt: '2026-12-17T09:01:00.000Z' },
  ],
  templates: [
    { contentSid: 'HXok', name: 'invite_en', language: 'en', variables: ['1'], body: 'Hello', whatsappState: 'approved', lastSeenAt: '2026-12-17T09:01:00.000Z' },
    { contentSid: 'HXbad', name: 'received_en', language: 'en', variables: [], body: null, whatsappState: 'rejected', lastSeenAt: '2026-12-17T09:01:00.000Z' },
  ],
  countries: [{ countryId: GZ, code: 'GZ', whatsappSenderSid: 'WA1', smsSenderSid: 'MG1', mappings: [
    { purpose: 'invitation', language: 'en', contentSid: 'HXok' },
    { purpose: 'application_received', language: 'en', contentSid: 'HXbad' },
  ] }],
  flags: [{ countryId: GZ, purpose: 'application_received', language: 'en', kind: 'template', ref: 'HXbad', state: 'rejected' }],
};

let settings: Settings;
let sent: Array<{ method: string; path: string; body: unknown }>;
let reply: (method: string, path: string) => Response | undefined;

function setup(over: Partial<Settings> = {}) {
  settings = { ...base, ...over };
  sent = [];
  reply = () => undefined;
  vi.stubGlobal('fetch', vi.fn(async (path: string, init: RequestInit = {}) => {
    const p = new URL(path, 'http://localhost').pathname;
    const method = init.method ?? 'GET';
    if (method !== 'GET') sent.push({ method, path: p, body: init.body ? JSON.parse(String(init.body)) : undefined });
    const custom = reply(method, p);
    if (custom) return custom;
    if (p === '/api/messaging/settings' && method === 'GET') return new Response(JSON.stringify(settings), { status: 200 });
    if (p === '/api/countries') return new Response(JSON.stringify({ items: [{ id: GZ, code: 'GZ', nameEn: 'Gaza', nameAr: 'غزة' }], nextCursor: null }), { status: 200 });
    return new Response('{}', { status: 200 });
  }));
  const i18n = createI18n('en');
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qc.setQueryData(['me'], admin);
  render(<QueryClientProvider client={qc}><I18nextProvider i18n={i18n}><MemoryRouter><TwilioSettings /></MemoryRouter></I18nextProvider></QueryClientProvider>);
}

beforeEach(() => { localStorage.clear(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const T = en.messaging;

describe('Twilio settings page', () => {
  it('secret inputs are empty after save and show only the mask (…1234)', async () => {
    setup();
    expect(await screen.findByText('…1234')).toBeTruthy();
    const secret = screen.getByLabelText(T.credentials.apiKeySecret) as HTMLInputElement;
    expect(secret.value).toBe('');
    fireEvent.change(secret, { target: { value: 'super-secret-9999' } });
    fireEvent.change(screen.getByLabelText(T.credentials.authToken), { target: { value: 'token-value-8888' } });
    reply = (m, p) => {
      if (m === 'PUT' && p.endsWith('/credentials')) {
        settings = { ...settings, configVersion: 4, apiKeySecretMask: '9999', authTokenMask: '8888' };
        return new Response(JSON.stringify(settings), { status: 200 });
      }
      return undefined;
    };
    fireEvent.click(screen.getByRole('button', { name: T.credentials.save }));
    expect(await screen.findByText(T.credentials.savedNotice)).toBeTruthy();
    expect(sent[0]).toMatchObject({ method: 'PUT', path: '/api/messaging/settings/credentials', body: { apiKeySecret: 'super-secret-9999', authToken: 'token-value-8888', expectedConfigVersion: 3 } });
    expect((screen.getByLabelText(T.credentials.apiKeySecret) as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText(T.credentials.authToken) as HTMLInputElement).value).toBe('');
    expect(screen.getByText('…9999')).toBeTruthy();
    expect(screen.getByText('…8888')).toBeTruthy();
    expect(document.body.textContent).not.toContain('super-secret-9999');
  });

  it('with no Twilio set saved, the Turnstile keys alone enable Save and are sent without any Twilio field', async () => {
    setup({ accountSid: null, apiKeySid: null, apiKeySecretMask: null, authTokenMask: null });
    const saveBtn = await screen.findByRole('button', { name: T.credentials.save }) as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(T.credentials.turnstileSiteKey), { target: { value: '1x00000000000000000000AA' } });
    fireEvent.change(screen.getByLabelText(T.credentials.turnstileSecret), { target: { value: '1x0000000000000000000000000000000AA' } });
    expect(saveBtn.disabled).toBe(false);
    fireEvent.click(saveBtn);
    await waitFor(() => expect(sent.length).toBe(1));
    expect(sent[0]!.body).toEqual({ turnstileSiteKey: '1x00000000000000000000AA', turnstileSecret: '1x0000000000000000000000000000000AA', expectedConfigVersion: 3 });
    expect(await screen.findByText(T.credentials.savedTurnstileNotice)).toBeTruthy();
    expect(screen.queryByText(T.credentials.savedNotice)).toBeNull();
  });

  it('a half-entered Twilio set keeps Save disabled even with Turnstile keys', async () => {
    setup({ accountSid: null, apiKeySid: null, apiKeySecretMask: null, authTokenMask: null });
    const saveBtn = await screen.findByRole('button', { name: T.credentials.save }) as HTMLButtonElement;
    fireEvent.change(screen.getByLabelText(T.credentials.turnstileSecret), { target: { value: 'turnstile-secret' } });
    fireEvent.change(screen.getByLabelText(T.credentials.authToken), { target: { value: 'token-value-8888' } });
    expect(saveBtn.disabled).toBe(true);
  });

  it('a 409 config_changed shows who (Another admin when unknown) and when, and asks to reload', async () => {
    setup();
    const at = '2026-12-17T10:00:00.000Z';
    reply = (m, p) => (m === 'PUT' && p.endsWith('/credentials')
      ? new Response(JSON.stringify({ error: 'config_changed', message: 'English', params: { at, byName: null } }), { status: 409 })
      : undefined);
    await screen.findByText('…1234');
    fireEvent.change(screen.getByLabelText(T.credentials.apiKeySecret), { target: { value: 'another-secret' } });
    fireEvent.click(screen.getByRole('button', { name: T.credentials.save }));
    const alert = await screen.findByRole('alert');
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    expect(alert.textContent).toContain(`${T.anotherAdmin} changed the messaging settings at ${formatDate(new Date(at), tz, tz, 'en')}`);
    expect(alert.textContent).toContain('Reload the page');
    expect(alert.textContent).not.toContain('English');
    expect((screen.getByLabelText(T.credentials.apiKeySecret) as HTMLInputElement).value).toBe('another-secret');
  });

  it('flagged mappings show their reason and stay selected', async () => {
    setup();
    fireEvent.click(await screen.findByRole('tab', { name: T.tabs.mappings }));
    const flag = await screen.findByText(/received_en|HXbad/, { selector: '.ms-flag *, .ms-flag' });
    expect(flag.textContent).toContain('HXbad');
    expect(flag.textContent).toContain(T.states.rejected);
    const select = screen.getByLabelText(`${T.purposes.application_received} (${T.languages.en})`) as HTMLSelectElement;
    expect(select.value).toBe('HXbad');
    expect(within(select).getByRole('option', { name: /received_en/ }).textContent).toContain(T.states.rejected);
  });

  it('Test message asks for confirmation naming the number, channel and that Twilio will charge', async () => {
    setup();
    fireEvent.click(await screen.findByRole('tab', { name: T.tabs.mappings }));
    fireEvent.click(await screen.findByRole('button', { name: T.testMessage.open }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText(T.testMessage.number), { target: { value: '+970 599 123 456' } });
    fireEvent.change(within(dialog).getByLabelText(T.testMessage.channel), { target: { value: 'sms' } });
    expect(sent).toEqual([]);
    fireEvent.click(within(dialog).getByRole('button', { name: T.testMessage.review }));
    const text = (await within(dialog).findByText(/Twilio will charge/)).textContent!;
    expect(text).toContain('+970599123456');
    expect(text).toContain('SMS');
    expect(sent).toEqual([]);
    fireEvent.click(within(dialog).getByRole('button', { name: T.testMessage.send }));
    expect(await within(dialog).findByText(T.testMessage.sent)).toBeTruthy();
    expect(sent).toEqual([{ method: 'POST', path: '/api/messaging/settings/test-message', body: { number: '+970599123456', countryId: GZ, purpose: 'invitation', channel: 'sms', confirm: true } }]);
  });

  it('global pause switch shows Paused by default, and resuming asks first', async () => {
    setup();
    const sw = await screen.findByRole('switch', { name: T.pause.switchLabel });
    expect(sw.getAttribute('aria-checked')).toBe('true');
    expect(screen.getByText(T.pause.paused)).toBeTruthy();
    fireEvent.click(sw);
    expect(sent).toEqual([]);
    expect(screen.getByText(T.pause.resumeConfirm)).toBeTruthy();
    reply = (m, p) => {
      if (m === 'PUT' && p.endsWith('/paused')) { settings = { ...settings, globalPaused: false }; return new Response(JSON.stringify(settings), { status: 200 }); }
      return undefined;
    };
    fireEvent.click(screen.getByRole('button', { name: T.pause.resumeYes }));
    await waitFor(() => expect(screen.getByRole('switch', { name: T.pause.switchLabel }).getAttribute('aria-checked')).toBe('false'));
    expect(sent).toEqual([{ method: 'PUT', path: '/api/messaging/settings/paused', body: { paused: false } }]);
  });

  it('test connection lists every endpoint, the refused one with its hint', async () => {
    setup();
    reply = (m, p) => (m === 'POST' && p.endsWith('/test-connection')
      ? new Response(JSON.stringify({ ok: false, apiKey: [{ endpoint: 'account', ok: true, status: 200 }, { endpoint: 'whatsapp_senders', ok: false, status: 403, hint: 'English hint' }], authToken: { ok: true, status: 200 }, signatureOk: true }), { status: 200 })
      : undefined);
    fireEvent.click(await screen.findByRole('button', { name: T.credentials.testConnection }));
    expect(await screen.findByText(T.test.endpoints.whatsapp_senders)).toBeTruthy();
    expect(screen.getByText(T.test.hints.whatsapp_senders)).toBeTruthy();
    expect(screen.queryByText('English hint')).toBeNull();
  });
});

/** Another admin saves: the server is at version 4 and this page learns of it by a refetch (a focus refetch, or any invalidate). */
async function otherAdminSaves() {
  settings = { ...settings, configVersion: 4, apiKeySecretMask: '0000' };
  const calls = () => (fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls.length;
  const before = calls();
  window.dispatchEvent(new Event('visibilitychange'));
  window.dispatchEvent(new Event('focus'));
  await waitFor(() => expect(calls()).toBeGreaterThan(before));
  await screen.findByText('…0000');
}
const staleGuard = (m: string, p: string, body: unknown) =>
  (m === 'PUT' || m === 'POST') && (p.endsWith('/credentials') || p.endsWith('/rollback')) && (body as { expectedConfigVersion: number }).expectedConfigVersion !== settings.configVersion
    ? new Response(JSON.stringify({ error: 'config_changed', params: { at: '2026-12-17T10:00:00.000Z', byName: 'Sara' } }), { status: 409 })
    : undefined;

describe('the version a save carries is the one the page was opened at', () => {
  it('a refetch that brings the other admin\'s version does not let a stale draft save: 409, then Reload keeps typed identifiers and clears secrets', async () => {
    setup();
    await screen.findByText('…1234');
    const sid = `AC${'c'.repeat(32)}`;
    fireEvent.change(screen.getByLabelText(T.credentials.accountSid), { target: { value: sid } });
    fireEvent.change(screen.getByLabelText(T.credentials.apiKeySecret), { target: { value: 'typed-secret-1' } });
    await otherAdminSaves();
    reply = (m, p) => {
      const body = (globalThis.fetch as unknown as { mock: { calls: Array<[string, RequestInit]> } }).mock.calls.at(-1)?.[1]?.body;
      const stale = staleGuard(m, p, body ? JSON.parse(String(body)) : {});
      if (stale) return stale;
      if (m === 'PUT' && p.endsWith('/credentials')) { settings = { ...settings, configVersion: 5 }; return new Response(JSON.stringify(settings), { status: 200 }); }
      return undefined;
    };
    // The draft survived the refetch untouched.
    expect((screen.getByLabelText(T.credentials.accountSid) as HTMLInputElement).value).toBe(sid);
    fireEvent.click(screen.getByRole('button', { name: T.credentials.save }));
    expect((await screen.findByRole('alert')).textContent).toContain('Sara changed the messaging settings');
    expect(sent.at(-1)).toMatchObject({ body: { expectedConfigVersion: 3 } });
    fireEvent.click(screen.getByRole('button', { name: T.reload }));
    expect(await screen.findByText(T.credentials.reloaded)).toBeTruthy();
    expect((screen.getByLabelText(T.credentials.accountSid) as HTMLInputElement).value).toBe(sid);
    expect((screen.getByLabelText(T.credentials.apiKeySecret) as HTMLInputElement).value).toBe('');
    fireEvent.change(screen.getByLabelText(T.credentials.apiKeySecret), { target: { value: 'typed-secret-2' } });
    fireEvent.click(screen.getByRole('button', { name: T.credentials.save }));
    await screen.findByText(T.credentials.savedNotice);
    expect(sent.at(-1)).toMatchObject({ body: { expectedConfigVersion: 4, accountSid: sid, apiKeySecret: 'typed-secret-2' } });
  });

  it('rollback after the other admin saved is a 409 with the opened version; after Reload it carries the new one', async () => {
    setup();
    await screen.findByText('…1234');
    await otherAdminSaves();
    reply = (m, p) => {
      const body = (globalThis.fetch as unknown as { mock: { calls: Array<[string, RequestInit]> } }).mock.calls.at(-1)?.[1]?.body;
      const stale = staleGuard(m, p, body ? JSON.parse(String(body)) : {});
      if (stale) return stale;
      if (p.endsWith('/rollback')) return new Response(JSON.stringify({ ...settings, configVersion: 5 }), { status: 200 });
      return undefined;
    };
    fireEvent.click(screen.getByRole('button', { name: T.credentials.rollback }));
    await screen.findByRole('alert');
    expect(sent.at(-1)).toMatchObject({ path: '/api/messaging/settings/rollback', body: { historyId: '7', expectedConfigVersion: 3 } });
    fireEvent.click(screen.getByRole('button', { name: T.reload }));
    await screen.findByText(T.credentials.reloaded);
    fireEvent.click(screen.getByRole('button', { name: T.credentials.rollback }));
    await screen.findByText(T.credentials.rolledBack);
    expect(sent.at(-1)).toMatchObject({ body: { historyId: '7', expectedConfigVersion: 4 } });
  });
});

describe('Twilio settings navigation', () => {
  const me = (permissions: string[]): Me => ({ ...caseWorkerMe, locale: 'en', countries: [{ countryId: GZ, code: 'GZ', roles: ['x'], permissions }] }) as Me;
  it('non-admin cannot see the nav item; the System Admin can', () => {
    expect(adminTabs(me(['users', 'rates'])).map((x) => x.to)).not.toContain('/settings/messaging');
    expect(adminTabs(me(['messaging_settings'])).map((x) => x.to)).toContain('/settings/messaging');
  });
});
