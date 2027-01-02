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

const PERMS = ['country_settings', 'country_lock', 'programs', 'rates'];
const country = (id: string, code: string, nameEn: string, nameAr: string, settings: Record<string, unknown>) =>
  ({ id, code, nameEn, nameAr, currency: 'EGP', phoneCode: '+20', timeZone: 'Africa/Cairo', settings, lockedAt: null });

function setup(lang: 'en' | 'ar' = 'en', o: { attach?: number; settings?: Record<string, unknown> } = {}) {
  const writes: Array<{ path: string; body: unknown }> = [];
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    const path = String(input);
    if (init.method && init.method !== 'GET') {
      writes.push({ path, body: JSON.parse(String(init.body)) });
      if (path.startsWith('/api/programs')) return json(o.attach ? { message: 'x' } : { ok: true }, o.attach ?? 201);
      return json({ notices: [{ code: 'spouse_cards_not_retroactive', params: {} }] });
    }
    if (path.startsWith('/api/me')) return json({ id: 'u1', email: 'a@example.org', name_en: 'Admin', name_ar: 'مدير', locale: lang, isSystemAdmin: true, countries: ['c1', 'c2'].map((countryId) => ({ countryId, code: countryId, roles: ['system_admin'], permissions: PERMS })) });
    if (path.startsWith('/api/programs')) return json({ items: [{ id: 'p1', code: 'a', nameEn: 'Food', nameAr: 'غذاء', active: true, category: 'food', countryIds: ['c1'] }, { id: 'p2', code: 'b', nameEn: 'Orphans', nameAr: 'أيتام', active: true, category: null, countryIds: [] }], nextCursor: null });
    if (path.startsWith('/api/rates/for')) return json({ id: 'r', usdPerUnit: '0.0200000000', stale: false });
    return json({ items: [country('c1', 'EG', 'Egypt', 'مصر', o.settings ?? { applicationsOpen: true, idDisplay: { photo: false }, termsUrl: '' }), country('c2', 'GZ', 'Gaza', 'غزة', {})], nextCursor: null });
  }));
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={qc}><I18nextProvider i18n={createI18n(lang)}><MemoryRouter><Countries /></MemoryRouter></I18nextProvider></QueryClientProvider>);
  return writes;
}
const saveName = (lang: 'en' | 'ar', name: string) => (lang === 'ar' ? ar : en).countries.one.save.replace('{country}', name);

it.each(['en', 'ar'] as const)('shows labelled settings, never a raw setting name or value (%s)', async (lang) => {
  setup(lang);
  await screen.findByRole('button', { name: saveName(lang, lang === 'ar' ? 'مصر' : 'Egypt') });
  expect(document.body.textContent).not.toMatch(/idDisplay|termsUrl|applicationsOpen|[{}]/);
  expect(await screen.findByText('50.00 EGP')).toBeTruthy();
});

it('saves only the keys of this section, then offers the newly ticked program', async () => {
  const writes = setup();
  const offered = await screen.findByRole('checkbox', { name: /Food/ }) as HTMLInputElement;
  expect([offered.checked, offered.disabled]).toEqual([true, true]); // the server cannot take a program out of a country
  fireEvent.click(screen.getByRole('checkbox', { name: /Orphans/ }));
  fireEvent.click(screen.getByLabelText(en.countries.one.off));
  fireEvent.change(screen.getByLabelText(en.countries.reach.pausedEn), { target: { value: 'Back soon' } });
  fireEvent.click(screen.getByLabelText(en.countries.one.spouse));
  fireEvent.click(screen.getByRole('button', { name: saveName('en', 'Egypt') }));
  await screen.findByText('Egypt settings saved.');
  expect(writes).toEqual([
    { path: '/api/countries/c1/settings', body: { settings: { applicationsOpen: false, applicationsPausedMessage: { en: 'Back soon', ar: '' }, invitationExpiryDays: 30, helpline: '', spouseCards: true } } },
    { path: '/api/programs/p2/countries', body: { countryId: 'c1' } },
  ]);
  expect(screen.getByText(/already approved do not get a spouse card yet/)).toBeTruthy();
});

it('a program that could not be added is named, and the saved settings are not reported as lost', async () => {
  setup('en', { attach: 403 });
  fireEvent.click(await screen.findByRole('checkbox', { name: /Orphans/ }));
  fireEvent.click(screen.getByRole('button', { name: saveName('en', 'Egypt') }));
  expect((await screen.findByRole('alert')).textContent).toMatch(/other settings were saved, but “Orphans” was not added/);
});

it('what was typed is still there after looking at another section and another country', async () => {
  setup();
  fireEvent.change(await screen.findByLabelText(en.countries.reach.helpline), { target: { value: '+20 100' } });
  fireEvent.click(screen.getByRole('button', { name: en.countries.one.messages }));
  fireEvent.click(screen.getByRole('button', { name: 'Gaza' }));
  await waitFor(() => expect(screen.getByRole('button', { name: saveName('en', 'Gaza') })).toBeTruthy());
  fireEvent.click(screen.getByRole('button', { name: 'Egypt' }));
  fireEvent.click(screen.getByRole('button', { name: en.countries.one.general }));
  expect((screen.getAllByLabelText(en.countries.reach.helpline)[0] as HTMLInputElement).value).toBe('+20 100');
});
