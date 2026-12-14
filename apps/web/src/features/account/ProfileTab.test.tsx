import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import en from '../../../../../packages/shared/src/i18n/en.json';
import { createI18n } from '../../i18n';
import { ProfileTab } from './ProfileTab';

const me = {
  id: 'u1', email: 'sara@example.org', name_ar: 'سارة', name_en: 'Sara', locale: 'ar', isSystemAdmin: false,
  countries: [{ countryId: 'c1', code: 'GZ', roles: ['case_worker', 'view_only'], permissions: [] }],
};

let sent: Array<{ method: string; path: string; body: unknown }>;
let patchStatus = 200;
function setup(lang: 'en' | 'ar' = 'ar') {
  sent = [];
  vi.stubGlobal('fetch', vi.fn(async (path: string, init: RequestInit = {}) => {
    const p = new URL(path, 'http://localhost').pathname;
    const method = init.method ?? 'GET';
    if (method === 'PATCH' && p === '/api/me') {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      sent.push({ method, path: p, body });
      if (patchStatus !== 200) return new Response(JSON.stringify({ error: 'user_not_found' }), { status: patchStatus });
      return new Response(JSON.stringify({ ...me, ...(body.nameEn ? { name_en: body.nameEn } : {}), ...(body.locale ? { locale: body.locale } : {}) }), { status: 200 });
    }
    if (p === '/api/me') return new Response(JSON.stringify(me), { status: 200 });
    if (p === '/api/countries') return new Response(JSON.stringify({ items: [{ id: 'c1', code: 'GZ', nameEn: 'Gaza', nameAr: 'غزة' }], nextCursor: null }), { status: 200 });
    return new Response('{}', { status: 404 });
  }));
  const i18n = createI18n(lang);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qc.setQueryData(['me'], me);
  render(<QueryClientProvider client={qc}><I18nextProvider i18n={i18n}><MemoryRouter><ProfileTab /></MemoryRouter></I18nextProvider></QueryClientProvider>);
  return i18n;
}
beforeEach(() => { localStorage.clear(); patchStatus = 200; });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('Profile tab', () => {
  it('shows the email read-only with the admin hint, and the roles as badges', async () => {
    setup('en');
    const email = screen.getByLabelText(en.settings.profile.email) as HTMLInputElement;
    expect(email.value).toBe('sara@example.org');
    expect(email.readOnly || email.disabled).toBe(true);
    expect(screen.getByText(en.settings.profile.emailHint)).toBeTruthy();
    expect(await screen.findByText(en.roles.case_worker)).toBeTruthy();
    expect(screen.getByText(en.roles.view_only)).toBeTruthy();
  });

  it('save sends only the fields that changed', async () => {
    setup('en');
    fireEvent.change(screen.getByLabelText(en.settings.profile.nameEn, { exact: false }), { target: { value: '  Sara H ' } });
    fireEvent.click(screen.getByRole('button', { name: en.common.save }));
    expect(await screen.findByText(en.settings.profile.saved)).toBeTruthy();
    expect(sent).toEqual([{ method: 'PATCH', path: '/api/me', body: { nameEn: 'Sara H' } }]);
  });

  it('save is disabled until something changed, and an empty English name is refused', () => {
    setup('en');
    expect((screen.getByRole('button', { name: en.common.save }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(en.settings.profile.nameEn, { exact: false }), { target: { value: '   ' } });
    fireEvent.click(screen.getByRole('button', { name: en.common.save }));
    expect(screen.getByText(en.settings.profile.err.nameRequired)).toBeTruthy();
    expect(sent).toEqual([]);
  });

  it('clearing the Arabic name sends null', async () => {
    setup('en');
    fireEvent.change(screen.getByLabelText(en.settings.profile.nameAr, { exact: false }), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: en.common.save }));
    await screen.findByText(en.settings.profile.saved);
    expect(sent[0]!.body).toEqual({ nameAr: null });
  });

  it('changing the language applies at once, is written to localStorage, and is saved to the account', async () => {
    const i18n = setup('ar');
    fireEvent.change(screen.getByLabelText(/^(Language|اللغة)/), { target: { value: 'en' } });
    await waitFor(() => expect(i18n.language).toBe('en'));
    expect(localStorage.getItem('bms.lang')).toBe('en');
    await waitFor(() => expect(sent).toEqual([{ method: 'PATCH', path: '/api/me', body: { locale: 'en' } }]));
    expect(await screen.findByText(en.settings.profile.languageSaved)).toBeTruthy();
  });

  it('a refusal is explained in words, never a code', async () => {
    setup('en');
    patchStatus = 404;
    fireEvent.change(screen.getByLabelText(en.settings.profile.nameEn, { exact: false }), { target: { value: 'Other' } });
    fireEvent.click(screen.getByRole('button', { name: en.common.save }));
    expect((await screen.findByRole('alert')).textContent).toBe(en.users.err.userNotFound);
  });
});
