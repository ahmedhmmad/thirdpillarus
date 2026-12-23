import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import ar from '../../../../../packages/shared/src/i18n/ar.json';
import en from '../../../../../packages/shared/src/i18n/en.json';
import { createI18n } from '../../i18n';
import { Countries } from './Countries';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it.each(['en', 'ar'] as const)('one press by one System Admin unlocks a locked country and says so (%s)', async (lang) => {
  const words = (lang === 'ar' ? ar : en).countries;
  let lockedAt: string | null = '2026-12-23T08:00:00Z';
  const unlocks: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    const path = String(input);
    if (init.method === 'POST') { unlocks.push(path); lockedAt = null; return new Response(JSON.stringify({ unlocked: true }), { status: 201 }); }
    if (path.startsWith('/api/me')) {
      return new Response(JSON.stringify({ id: 'u1', email: 'admin@example.org', nameEn: 'Admin', nameAr: 'مدير', locale: lang,
        countries: [{ countryId: 'c1', roles: ['system_admin'], permissions: ['country_settings', 'country_lock'] }] }), { status: 200 });
    }
    return new Response(JSON.stringify({ items: [{ id: 'c1', code: 'GZ', nameAr: 'غزة', nameEn: 'Gaza', currency: 'ILS', phoneCode: '+970', timeZone: 'Asia/Gaza', settings: {}, lockedAt }], nextCursor: null }), { status: 200 });
  }));
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={qc}><I18nextProvider i18n={createI18n(lang)}><MemoryRouter><Countries /></MemoryRouter></I18nextProvider></QueryClientProvider>);

  fireEvent.click(await screen.findByRole('button', { name: words.edit }));
  fireEvent.click(screen.getByRole('button', { name: words.unlock }));
  expect(await screen.findByText(words.unlocked)).toBeTruthy();
  await waitFor(() => expect(screen.getByRole('button', { name: words.lock })).toBeTruthy());
  expect(unlocks).toEqual(['/api/countries/c1/unlock']);
});

/** A Country Manager of Gaza, given country_lock or not; while Gaza is locked it is only in `lockedCountries`. */
function asManager(lang: 'en' | 'ar', given: boolean, locked: boolean) {
  const calls: Array<{ path: string; body: unknown }> = [];
  let lockedAt = locked ? '2026-12-23T08:00:00Z' : null;
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    const path = String(input);
    if (init.method === 'POST') {
      calls.push({ path, body: JSON.parse(String(init.body)) });
      lockedAt = path.endsWith('/lock') ? '2026-12-23T09:00:00Z' : null;
      return new Response(JSON.stringify(lockedAt ? { locked: true } : { unlocked: true }), { status: 201 });
    }
    if (path.startsWith('/api/me')) {
      return new Response(JSON.stringify({ id: 'u2', email: 'cm@example.org', name_en: 'Manager', name_ar: 'مدير', locale: lang, isSystemAdmin: false,
        countries: lockedAt ? [] : [{ countryId: 'c1', code: 'GZ', roles: ['country_manager'], permissions: given ? ['country_lock'] : [] }],
        lockedCountries: lockedAt && given ? ['c1'] : [] }), { status: 200 });
    }
    return new Response(JSON.stringify({ items: [{ id: 'c1', code: 'GZ', nameAr: 'غزة', nameEn: 'Gaza', currency: 'ILS', phoneCode: '+970', timeZone: 'Asia/Gaza', settings: {}, lockedAt }], nextCursor: null }), { status: 200 });
  }));
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={qc}><I18nextProvider i18n={createI18n(lang)}><MemoryRouter><Countries /></MemoryRouter></I18nextProvider></QueryClientProvider>);
  return calls;
}

it.each(['en', 'ar'] as const)('a Country Manager given the permission locks with a reason, then unlocks, and sees no settings (%s)', async (lang) => {
  const all = lang === 'ar' ? ar : en;
  const words = all.countries;
  const calls = asManager(lang, true, false);
  fireEvent.click(await screen.findByRole('button', { name: words.lockActions }));
  expect(screen.queryByText(words.offlineControls)).toBeNull();
  expect(screen.queryByRole('button', { name: words.saveSetting })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: words.lock }));
  expect(screen.getByText(all.common.reasonRequired)).toBeTruthy();
  expect(calls).toEqual([]);
  fireEvent.change(screen.getByLabelText(all.common.reason), { target: { value: 'stolen phone' } });
  fireEvent.click(screen.getByRole('button', { name: words.lock }));
  fireEvent.click(await screen.findByRole('button', { name: words.unlock }));
  expect(await screen.findByText(words.unlocked)).toBeTruthy();
  expect(calls).toEqual([
    { path: '/api/countries/c1/lock', body: { reason: 'stolen phone' } },
    { path: '/api/countries/c1/unlock', body: {} },
  ]);
});

it('a Country Manager without the permission has nothing to press', async () => {
  asManager('en', false, false);
  await screen.findByText('Gaza');
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  expect(screen.queryByRole('button')).toBeNull();
});
