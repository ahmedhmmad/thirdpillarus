import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import ar from '../../../../../packages/shared/src/i18n/ar.json';
import en from '../../../../../packages/shared/src/i18n/en.json';
import { createI18n } from '../../i18n';
import { Countries } from './Countries';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

// A System Admin does not hold `rates`: the page shows the rate to them read-only.
const PERMS = ['country_settings', 'country_lock', 'programs'];
const country = (id: string, code: string, nameEn: string, nameAr: string, settings: Record<string, unknown>) =>
  ({ id, code, nameEn, nameAr, currency: 'EGP', phoneCode: '+20', timeZone: 'Africa/Cairo', settings, lockedAt: null });

function setup(lang: 'en' | 'ar' = 'en', o: { attach?: number; refuse?: unknown; settings?: Record<string, unknown> } = {}) {
  const writes: Array<{ path: string; body?: unknown; method?: string }> = [];
  const added: unknown[] = [];
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    const path = String(input);
    if (init.method && init.method !== 'GET') {
      writes.push({ path, ...(init.body ? { body: JSON.parse(String(init.body)) } : { method: init.method }) });
      if (o.refuse) return json(o.refuse, 409);
      if (path === '/api/countries') { added.push({ ...country('c3', 'JO', 'Jordan', 'الأردن', {}), currency: 'JOD', phoneCode: '+962' }); return json(added[0], 201); }
      if (path.startsWith('/api/programs')) return json(o.attach ? { message: 'x' } : { ok: true }, o.attach ?? 201);
      return json({ notices: [{ code: 'spouse_cards_not_retroactive', params: {} }] });
    }
    if (path.startsWith('/api/me')) return json({ id: 'u1', email: 'a@example.org', name_en: 'Admin', name_ar: 'مدير', locale: lang, isSystemAdmin: true, countries: ['c1', 'c2', ...added.map(() => 'c3')].map((countryId) => ({ countryId, code: countryId, roles: ['system_admin'], permissions: PERMS })) });
    if (path.startsWith('/api/programs')) return json({ items: [{ id: 'p1', code: 'a', nameEn: 'Food', nameAr: 'غذاء', active: true, category: 'food', countryIds: ['c1'] }, { id: 'p2', code: 'b', nameEn: 'Orphans', nameAr: 'أيتام', active: true, category: null, countryIds: [] }], nextCursor: null });
    if (path.startsWith('/api/rates/for')) return json({ id: 'r', usdPerUnit: '0.0200000000', rateDate: '2026-11-17', stale: false });
    return json({ items: [country('c1', 'EG', 'Egypt', 'مصر', o.settings ?? { applicationsOpen: true, idDisplay: { photo: false }, termsUrl: '' }), country('c2', 'GZ', 'Gaza', 'غزة', {}), ...added], nextCursor: null });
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
  expect(screen.getByText('1 USD = 50.00 EGP')).toBeTruthy();
  expect(document.body.textContent).toContain('2026-11-17');
});

it('saves only the keys of this section, then offers the newly ticked program', async () => {
  const writes = setup();
  const offered = await screen.findByRole('checkbox', { name: /Food/ }) as HTMLInputElement;
  expect([offered.checked, offered.disabled]).toEqual([true, false]);
  fireEvent.click(offered);
  fireEvent.click(screen.getByRole('checkbox', { name: /Orphans/ }));
  const [staff, external] = [en.countries.one.staffForm, en.countries.one.externalLink].map((n) => within(screen.getByRole('group', { name: n })));
  fireEvent.click(staff!.getByLabelText(en.countries.one.off));
  fireEvent.click(external!.getByLabelText(en.countries.one.off));
  fireEvent.click(screen.getByLabelText(en.countries.one.displaced));
  fireEvent.click(screen.getByLabelText(en.countries.one.allowUsd));
  fireEvent.change(screen.getByLabelText(en.countries.one.formLanguage), { target: { value: 'en' } });
  fireEvent.change(screen.getByLabelText(en.countries.reach.pausedEn), { target: { value: 'Back soon' } });
  fireEvent.click(screen.getByLabelText(en.countries.one.spouse));
  fireEvent.click(screen.getByRole('button', { name: saveName('en', 'Egypt') }));
  await screen.findByText('Egypt settings saved.');
  expect(writes).toEqual([
    { path: '/api/countries/c1/settings', body: { settings: { staffIntakeOpen: false, applicationsOpen: false, applicationsPausedMessage: { en: 'Back soon', ar: '' }, askGazaArrival: true, displacedHousing: false, formLanguage: 'en', allowUsd: false, invitationExpiryDays: 30, helpline: '', spouseCards: true } } },
    { path: '/api/programs/p1/countries/c1', method: 'DELETE' },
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

it('the currency and the phone code are sent only when changed, and a refusal says why', async () => {
  const writes = setup('en', { refuse: { error: 'country_currency_fixed', params: { currency: 'EGP' } } });
  const phone = await screen.findByLabelText(en.countries.phoneCode);
  fireEvent.change(phone, { target: { value: '20' } });
  fireEvent.click(screen.getByRole('button', { name: saveName('en', 'Egypt') }));
  expect(screen.getByText(en.countries.one.phoneCodeBad)).toBeTruthy();
  expect(writes).toEqual([]);
  fireEvent.change(phone, { target: { value: '+20' } });
  fireEvent.change(screen.getByLabelText(en.countries.one.localCurrency), { target: { value: 'USD' } });
  expect(screen.queryByLabelText(en.countries.one.allowUsd)).toBeNull(); // nothing to switch to
  fireEvent.click(screen.getByRole('button', { name: saveName('en', 'Egypt') }));
  expect(await screen.findByText(/The currency stays EGP/)).toBeTruthy();
  expect(writes[0]!.body).toMatchObject({ currency: 'USD' });
  expect(writes[0]!.body).not.toHaveProperty('phoneCode');
});

it('a country is added from the page, and opens', async () => {
  const writes = setup();
  fireEvent.click(await screen.findByRole('button', { name: en.countries.add.open }));
  fireEvent.click(screen.getByRole('button', { name: en.countries.add.save }));
  expect(screen.getAllByText(en.countries.add.required)).toHaveLength(6);
  expect(writes).toEqual([]);
  const form = within(screen.getByRole('form', { name: en.countries.add.title }));
  for (const [label, value] of [[en.countries.add.nameEn, 'Jordan'], [en.countries.add.nameAr, 'الأردن'], [en.countries.add.code, 'jo'], [en.countries.phoneCode, '+962'], [en.countries.one.localCurrency, 'JOD'], [en.countries.timeZone, 'Asia/Amman']]) {
    fireEvent.change(form.getByLabelText(label!), { target: { value } });
  }
  fireEvent.click(form.getByRole('button', { name: en.countries.add.save }));
  expect(await screen.findByRole('button', { name: saveName('en', 'Jordan') })).toBeTruthy();
  expect(writes).toEqual([{ path: '/api/countries', body: { nameEn: 'Jordan', nameAr: 'الأردن', code: 'JO', phoneCode: '+962', currency: 'JOD', timeZone: 'Asia/Amman' } }]);
});
