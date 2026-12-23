import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ROLE_PERMISSIONS, type Role } from '@bms/shared';
import ar from '../../../../packages/shared/src/i18n/ar.json';
import en from '../../../../packages/shared/src/i18n/en.json';
import { createI18n } from '../i18n';
import { Shell } from './Shell';

const EG = 'c0000000-0000-4000-8000-000000000001';
const GZ = 'c0000000-0000-4000-8000-000000000002';
const WB = 'c0000000-0000-4000-8000-000000000003';
const COUNTRIES = [
  { id: EG, code: 'EG', nameEn: 'Egypt', nameAr: 'مصر' },
  { id: GZ, code: 'GZ', nameEn: 'Gaza', nameAr: 'غزة' },
  { id: WB, code: 'WB', nameEn: 'West Bank', nameAr: 'الضفة الغربية' },
];

/** /api/me for a user holding `role` in `countries`, with that role's permissions (as the API computes them, no overrides). */
const meFor = (role: Role, countries: string[]) => ({
  id: `u-${role}`, email: 'a@b.c', name_ar: null, name_en: 'Amal', locale: 'en', isSystemAdmin: role === 'system_admin',
  countries: countries.map((countryId) => ({ countryId, code: COUNTRIES.find((c) => c.id === countryId)!.code, roles: [role], permissions: [...ROLE_PERMISSIONS[role]] })),
});

function mount(me: ReturnType<typeof meFor> & { lockedCountries?: string[] }, lang: 'en' | 'ar' = 'en') {
  vi.stubGlobal('fetch', vi.fn(async (p: string) => {
    const u = new URL(p, 'http://localhost');
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
    if (u.pathname === '/api/me') return json({ ...me, locale: lang });
    if (u.pathname === '/api/countries') return json({ items: COUNTRIES, nextCursor: null });
    return json({ items: [], nextCursor: null });
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(['me'], { ...me, locale: lang });
  const router = createMemoryRouter([{ path: '/', element: <Shell />, children: [{ index: true, element: <p>home</p> }] }], { initialEntries: ['/'] });
  return render(
    <QueryClientProvider client={client}>
      <I18nextProvider i18n={createI18n(lang)}><RouterProvider router={router} /></I18nextProvider>
    </QueryClientProvider>,
  );
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear(); });

const items = async () => {
  const nav = await screen.findByRole('navigation', { name: en.nav.mainLabel });
  return within(nav).getAllByRole('link').map((a) => a.textContent?.trim());
};

describe('the sidebar shows what each role may open (Sidebar.dc.html)', () => {
  it('System Admin: setup and view only, with no New intake or Log assistance', async () => {
    mount(meFor('system_admin', [EG, GZ, WB]));
    expect(await items()).toEqual([en.nav.home, en.nav.beneficiaries, en.nav.distributionsQr, en.nav.messages, en.nav.programs, en.nav.admin]);
  });

  it('Case Worker in Gaza: the six field items, no Messages and no Admin', async () => {
    mount(meFor('case_worker', [GZ]));
    expect(await items()).toEqual([en.nav.home, en.nav.beneficiaries, en.nav.intake, en.nav.logAssistance, en.nav.distributionsQr, en.nav.programs]);
  });

  it('Country Manager: everything their permissions allow', async () => {
    mount(meFor('country_manager', [GZ]));
    expect(await items()).toEqual([en.nav.home, en.nav.beneficiaries, en.nav.intake, en.nav.logAssistance, en.nav.distributionsQr, en.nav.messages, en.nav.programs, en.nav.admin]);
  });

  it('the item reads Dashboard, and the same role in every country shows once as "all countries"', async () => {
    mount(meFor('system_admin', [EG, GZ, WB]));
    expect((await items())[0]).toBe('Dashboard');
    expect(await screen.findByText(`${en.roles.system_admin} · ${en.shell.roleAllCountries}`)).toBeTruthy();
  });

  it('in Arabic a Country Manager is named by the office, and by the office alone in several countries', async () => {
    mount(meFor('country_manager', [EG]), 'ar');
    expect(await screen.findByText('مدير مكتب مصر')).toBeTruthy();
    cleanup();
    mount(meFor('country_manager', [EG, GZ]), 'ar');
    expect(await screen.findByText('مدير المكتب · مصر, غزة')).toBeTruthy();
  });

  it.each(['en', 'ar'] as const)('a Country Manager who may unlock their locked country is told so, with the way there (%s)', async (lang) => {
    mount({ ...meFor('country_manager', []), lockedCountries: [EG] }, lang);
    const words = lang === 'ar' ? ar : en;
    const note = await screen.findByText(new RegExp(words.shell.lockedCanUnlock.replace('{countries}', lang === 'ar' ? 'مصر' : 'Egypt')));
    expect(within(note).getByRole('link', { name: words.nav.countries }).getAttribute('href')).toBe('/countries');
    expect(within(screen.getByRole('navigation', { name: words.nav.mainLabel })).getByRole('link', { name: words.nav.admin }).getAttribute('href')).toBe('/countries');
  });

  it('no such note for anyone else', async () => {
    mount(meFor('country_manager', [GZ]));
    await items();
    expect(document.querySelector('.app-locked')).toBeNull();
  });

  it('with two or more countries the workspace starts at All countries', async () => {
    mount(meFor('system_admin', [EG, GZ, WB]));
    const select = await screen.findByRole('combobox', { name: en.shell.workspace });
    expect((select as HTMLSelectElement).value).toBe('all');
    expect((select as HTMLSelectElement).options[0]!.textContent).toBe(en.shell.workspaceAllCountries);
  });
});
