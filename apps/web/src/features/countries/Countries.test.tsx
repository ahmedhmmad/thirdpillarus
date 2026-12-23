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
        countries: [{ countryId: 'c1', roles: ['system_admin'], permissions: ['country_settings'] }] }), { status: 200 });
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
