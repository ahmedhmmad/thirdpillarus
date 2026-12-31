import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import en from '../../../../../packages/shared/src/i18n/en.json';
import { WorkspaceProvider } from '../../app/workspace';
import { createI18n } from '../../i18n';
import type { Me } from '../auth/me';
import { amountText } from './program-model';
import { Programs } from './Programs';

const GZ = '11111111-1111-4111-8111-111111111111';
const EG = '22222222-2222-4222-8222-222222222222';
const WB = '33333333-3333-4333-8333-333333333333';
const ORPH = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const CASH = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const me = (role: string, permissions: string[]) => ({
  id: 'u1', email: 'a@b.c', name_ar: null, name_en: 'A', locale: 'en', isSystemAdmin: role === 'system_admin',
  countries: [[GZ, 'GZ'], [EG, 'EG'], [WB, 'WB']].map(([countryId, code]) => ({ countryId, code, roles: [role], permissions })),
});
const run = (countryId: string, over: object = {}) => ({ countryId, frequency: 'monthly', amount: null, slots: null, startMonth: null, endMonth: null, ...over });
const PROGRAMS = [
  {
    id: ORPH, code: 'orphan', nameEn: 'Orphan Sponsorship', nameAr: 'كفالة الأيتام', active: true, category: 'sponsorship', labelColour: 'teal', aidUnit: 'person', aidKind: 'cash', countryIds: [GZ, EG],
    settings: [run(GZ, { amount: { amount: '50.00', currency: 'USD' }, slots: 260, startMonth: 1, endMonth: 12 }), run(EG, { frequency: 'quarterly', amount: { amount: '7425.50', currency: 'EGP' } })],
  },
  { id: CASH, code: 'cash', nameEn: 'General Cash', nameAr: 'نقد', active: false, status: 'draft', category: null, labelColour: 'plum', aidUnit: 'household', aidKind: 'cash', countryIds: [GZ], settings: [run(GZ, { frequency: 'one_time' })] },
];
const RULES = {
  rules: { [ORPH]: [{ field: 'tags', op: 'includes', value: 'orphan' }, { field: 'housing', op: 'is_one_of', value: ['renting', 'displaced'] }, { field: 'enrolments', op: 'does_not_include', value: ORPH }] },
  tagNames: { orphan: { nameEn: 'Orphan', nameAr: 'يتيم' } },
  partners: { [ORPH]: ['Masjid Al-Noor'] },
};
const show = (who: object, lang: 'en' | 'ar' = 'en') => {
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    const url = new URL(input, 'http://localhost');
    const ok = (b: unknown) => new Response(JSON.stringify(b));
    if (url.pathname === '/api/me') return ok(who);
    if (url.pathname === '/api/countries') return ok({ items: [{ id: GZ, code: 'GZ', nameEn: 'Gaza', nameAr: 'غزة' }, { id: EG, code: 'EG', nameEn: 'Egypt', nameAr: 'مصر' }, { id: WB, code: 'WB', nameEn: 'West Bank', nameAr: 'الضفة' }], nextCursor: null });
    if (url.pathname === '/api/programs') return ok({ items: PROGRAMS, nextCursor: null });
    if (url.pathname === '/api/programs/rules') return ok(RULES);
    return new Response('{}', { status: 404 });
  }));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nextProvider i18n={createI18n(lang)}><MemoryRouter><WorkspaceProvider me={who as Me}><Programs /></WorkspaceProvider></MemoryRouter></I18nextProvider>
    </QueryClientProvider>,
  );
};
afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear(); });
const cells = (row: HTMLElement) => within(row).getAllByRole('cell').map((c) => c.textContent);

describe('Programs catalogue', () => {
  it('shows one country at a time with frequency, amount, slots, months, rules and partners', async () => {
    show(me('system_admin', ['programs', 'tags', 'audit', 'partners']));
    await screen.findByRole('heading', { name: 'Program catalog · Gaza · 2 programs' });
    const orphan = screen.getByText('Orphan Sponsorship').closest('tr')!;
    await within(orphan).findByText('Tag: Orphan');
    await within(orphan).findByText('Masjid Al-Noor');
    expect(cells(orphan)).toEqual(['Orphan SponsorshipSponsorship', 'Monthly', '$50 a month per child', '260', 'January–December',
      'Tag: OrphanHousing situation is one of Renting an apartment, Displaced, shelter or tent', 'Masjid Al-Noor', 'Active', 'Settings']);
    const cash = screen.getByText('General Cash').closest('tr')!;
    expect(cells(cash)).toEqual(['General CashNo category yet', 'One time', 'Set per distribution', 'Variable', '—', 'No rule: staff add families', 'Not applicable', 'Draft', 'Settings']);
    expect(within(orphan).getByRole('link', { name: 'Settings of Orphan Sponsorship' }).getAttribute('href')).toBe(`/program-settings?in=${GZ}&program=${ORPH}`);
    fireEvent.click(screen.getByRole('button', { name: 'Egypt (1)' }));
    expect(await screen.findByText('EGP 7,425.50 every 3 months per child')).toBeTruthy();
    expect(screen.queryByText('General Cash')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'West Bank: to be defined' }));
    expect(await screen.findByText(/No programs are offered in West Bank yet/)).toBeTruthy();
  });

  it('writes preset amounts, and an amount paid monthly or every 3 months', () => {
    const { t } = createI18n('en');
    const usd = (amount: string) => ({ amount, currency: 'USD' as const });
    expect(amountText(t, { frequency: 'one_time', amount: null, amountOptions: ['100.00', '125.00', '150.00', '200.00'].map(usd) }, 'household', 'en')).toBe('$100, $125, $150, $200 or custom');
    expect(amountText(t, { frequency: 'monthly_or_quarterly', amount: usd('50.00'), amountOptions: [] }, 'household', 'en')).toBe('$50 a month or $150 every 3 months');
  });

  it('a System Admin gets the actions of the mockup', async () => {
    show(me('system_admin', ['programs', 'tags', 'audit']));
    await waitFor(() => expect(screen.getByRole('link', { name: /New program/ }).getAttribute('href')).toBe(`/program-settings?in=${GZ}&new=1`));
    expect(screen.getByRole('link', { name: en.nav.tags }).getAttribute('href')).toBe('/tags');
    expect(screen.getByRole('link', { name: en.nav.audit }).getAttribute('href')).toBe('/audit');
  });

  it('a Case Worker reads the same table with no way to change it', async () => {
    show(me('case_worker', ['programs_view']));
    await screen.findByText('Tag: Orphan');
    expect(screen.getByText(en.programs.viewOnly)).toBeTruthy();
    expect(screen.queryAllByRole('link')).toEqual([]);
  });

  it('edit in one country and view in another: Settings only where it can be used', async () => {
    const who = me('case_worker', ['programs_view']);
    who.countries[0]!.permissions = ['programs_view', 'programs'];
    show(who);
    await screen.findByText('Tag: Orphan');
    expect(screen.getAllByRole('link', { name: /^Settings of/ })).toHaveLength(2);
    expect(screen.queryByText(en.programs.viewOnly)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Egypt (1)' }));
    await screen.findByText(en.programs.viewOnly);
    expect(screen.queryAllByRole('link', { name: /^Settings of/ })).toEqual([]);
    expect(screen.queryByRole('link', { name: /New program/ })).toBeNull();
  });

  it('the country at work has no programs permission: says which one is missing, instead of an empty table', async () => {
    const who = me('case_worker', ['programs_view']);
    who.countries[1]!.permissions = [];
    localStorage.setItem('bms.workspace.u1', EG);
    show(who);
    expect((await screen.findByRole('alert')).textContent).toMatch(/View programs permission in this country.*Ask a System Admin/);
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('reads in Arabic with Latin digits', async () => {
    show(me('system_admin', ['programs']), 'ar');
    await screen.findByText('وسم: يتيم');
    expect(screen.getByRole('heading', { name: 'قائمة البرامج · غزة · برنامجان' })).toBeTruthy();
    expect(screen.getByText('كفالة الأيتام').closest('tr')!.textContent).toContain('$50');
  });
});
