import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkspaceProvider } from '../../app/workspace';
import { createI18n } from '../../i18n';
import type { Me } from '../auth/me';
import { ProgramSettings } from './ProgramSettings';

const GZ = '11111111-1111-4111-8111-111111111111';
const EG = '22222222-2222-4222-8222-222222222222';
const PROG = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const OTHER = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const HH = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const LOC = '44444444-4444-4444-8444-444444444444';
const perms = ['tags', 'programs', 'beneficiaries', 'partners', 'locations'];
const me = { id: 'u1', email: 'a@b.c', name_ar: null, name_en: 'Admin', locale: 'en', isSystemAdmin: true, countries: [[GZ, 'GZ'], [EG, 'EG']].map(([countryId, code]) => ({ countryId, code, roles: ['system_admin'], permissions: perms })) };
const row = (id: string, nameEn: string, countryIds: string[]) => ({ id, code: nameEn.toLowerCase(), nameEn, nameAr: 'ع', active: true, category: 'sponsorship', labelColour: 'teal', aidUnit: 'person', aidKind: 'cash', chooseChildren: true, extraCashDetails: false, countryIds, settings: [] });

let writes: Array<{ method: string; path: string; country: string | null; body: unknown }>;
let programs: object[];
let settings: Record<string, unknown>;
let testAnswer: object;
let refuse: string | null;
/** Every read fails (writes still get through), and how many did. */
let offline: boolean;
let failed: number;
beforeEach(() => {
  writes = [];
  refuse = null;
  offline = false;
  failed = 0;
  programs = [row(PROG, 'Orphans', [GZ]), row(OTHER, 'Rent', [EG])];
  settings = { countryId: GZ, frequency: 'monthly', amount: { amount: '50.00', currency: 'USD' }, slots: 260, startMonth: null, endMonth: null, schedule: null, amountOptions: [], fundRule: 'zakat_and_sadaqah', payLocal: false, pay: { currency: 'USD', choices: [], rateDate: null, rateMissing: false } };
  testAnswer = { ok: true, results: [{ cond: {}, met: true }], facts: { tags: ['widow'], headTags: ['widow'], memberCount: 4, housing: 'renting', enrolments: [], anyCondition: null, highestUrgency: null } };
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-12T10:00:00Z') });
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    const url = new URL(input, 'http://localhost');
    const method = (init.method ?? 'GET').toUpperCase();
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : null;
    const ok = (b: unknown) => new Response(JSON.stringify(b));
    if (method !== 'GET' && !url.pathname.endsWith('/rules/test')) {
      writes.push({ method, path: url.pathname, country: new Headers(init.headers).get('x-country-id'), body });
      if (refuse === url.pathname) return new Response(JSON.stringify({ error: 'location_not_found', message: 'x' }), { status: 404 });
      if (url.pathname === '/api/programs') { programs.push(row('new-id', body.nameEn, body.countryIds)); return ok({ id: 'new-id' }); }
      if (url.pathname.endsWith('/duplicate')) { programs.push(row('copy-id', 'Orphans (copy)', [GZ])); return ok({ id: 'copy-id' }); }
      if (url.pathname.endsWith('/settings')) settings = { countryId: GZ, pay: { currency: 'USD', choices: [], rateDate: null, rateMissing: false }, ...body };
      if (method === 'PATCH') programs = programs.map((p) => ((p as { id: string }).id === PROG ? { ...p, ...body } : p));
      return ok({});
    }
    if (offline) { failed += 1; return new Response('{}', { status: 503 }); }
    if (url.pathname === '/api/me') return ok(me);
    if (url.pathname === '/api/countries') return ok({ items: [{ id: GZ, code: 'GZ', nameEn: 'Gaza', nameAr: 'غزة', currency: 'ILS' }, { id: EG, code: 'EG', nameEn: 'Egypt', nameAr: 'مصر', currency: 'EGP' }], nextCursor: null });
    if (url.pathname === '/api/programs') return ok({ items: programs, nextCursor: null });
    if (url.pathname === '/api/programs/rules') return ok({ rules: {}, tagNames: {}, partners: {} });
    if (url.pathname.endsWith('/settings')) return ok(settings);
    if (url.pathname.endsWith('/rules/test')) return ok(testAnswer);
    if (url.pathname === '/api/partners') return ok({ items: [{ id: 'm1', name: 'Masjid', status: 'active', programIds: [] }] });
    if (url.pathname === '/api/locations') return ok({ items: [{ id: LOC, name: 'Office', active: true }, { id: 'closed', name: 'Old hall', active: false }] });
    if (url.pathname === '/api/tags') return ok([{ id: 't1', key: 'widow', nameEn: 'Widow', nameAr: 'أرملة', scope: 'person', rules: [], active: true, updatedAt: 'x', count: 1 }]);
    if (url.pathname === '/api/households') return ok({ items: [{ id: HH, refCode: 'TP-GZ-00142', head: { nameEn: 'Mona Khalil', nameAr: null }, familyType: null, dependents: 0, programs: [], zakat: null, status: 'active', approvedAt: null }], nextCursor: null });
    return new Response('{}', { status: 404 });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); localStorage.clear(); });
const mount = (at = '/program-settings', lang: 'en' | 'ar' = 'en') => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <I18nextProvider i18n={createI18n(lang)}><MemoryRouter initialEntries={[at]}><WorkspaceProvider me={me as Me}><ProgramSettings /></WorkspaceProvider></MemoryRouter></I18nextProvider>
  </QueryClientProvider>,
);
const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save settings (logged)' }));
const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe('Program settings', () => {
  it('sets a quarterly schedule, shows the next four distributions and saves only that', async () => {
    mount();
    fireEvent.click(await screen.findByLabelText('Create distributions automatically from this schedule'));
    save();
    expect((await screen.findByRole('alert')).textContent).toBe('Choose the location of the scheduled distributions.');
    expect(within(screen.getByLabelText('Default location')).queryByText(/Old hall/)).toBeNull(); // closed
    type('Repeats', 'quarterly');
    type('Distribution day of the month', '5');
    type('Start time', '10:00');
    type('End time', '13:00');
    type('Default location', LOC);
    type('Late collection window (days)', '14');
    const next = screen.getByRole('group', { name: 'Next distributions this will create' });
    expect(within(next).getAllByRole('listitem').map((x) => x.querySelector('strong')!.textContent)).toEqual(['Orphans – January 2027', 'Orphans – April 2027', 'Orphans – July 2027', 'Orphans – October 2027']);
    expect(within(next).getAllByRole('listitem')[0]!.textContent).toMatch(/5 Jan · .10:00–13:00. · \$50 per child · late until \+14 days · created as Pending 7 days before/);
    save();
    await screen.findByText('Settings saved.');
    expect(writes).toEqual([{
      method: 'PUT', path: `/api/programs/${PROG}/settings`, country: GZ, body: {
        frequency: 'quarterly', amount: { amount: '50.00', currency: 'USD' }, amountOptions: [], fundRule: 'zakat_and_sadaqah', payLocal: false, slots: 260, startMonth: null, endMonth: null,
        schedule: { active: true, firstMonth: 1, day: 5, onDate: null, startTime: '10:00', endTime: '13:00', locationId: LOC, fundRule: 'zakat_and_sadaqah', lateDays: 14, daysBefore: 7, addFamilies: true, quarterly: false },
      },
    }]);
    save();
    await screen.findByText('No changes to save.');
    expect(writes).toHaveLength(1);
  });

  it('saves the shared settings, partners and rules, each on its own', async () => {
    mount();
    fireEvent.click(await screen.findByRole('radio', { name: 'Rose' }));
    fireEvent.click(screen.getByRole('radio', { name: 'The family' }));
    fireEvent.click(screen.getByRole('button', { name: 'Masjid' }));
    expect((screen.getByRole('button', { name: 'Duplicate program' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '+ Add condition' }));
    fireEvent.change(screen.getByLabelText('Answer to check'), { target: { value: 'tags' } });
    save();
    expect((await screen.findByRole('alert')).textContent).toMatch(/Condition 1 has no value/);
    await within(screen.getByLabelText('Value')).findByRole('option', { name: 'Widow' });
    type('Value', 'widow');
    save();
    await screen.findByText('Settings saved.');
    expect(writes.map((w) => `${w.method} ${w.path.replace(PROG, ':id')}`)).toEqual(['PATCH /api/programs/:id', 'PUT /api/programs/:id/partners', 'PUT /api/programs/:id/rules']);
    expect(writes[0]!.body).toMatchObject({ labelColour: 'rose', aidUnit: 'household', chooseChildren: true });
    expect(writes[1]!.body).toEqual({ partnerIds: ['m1'] });
    expect(writes[2]!.body).toEqual({ rules: [{ field: 'tags', op: 'includes', value: 'widow' }] });
  });

  it('says why a save was refused, and that part of it was saved', async () => {
    refuse = `/api/programs/${PROG}/partners`;
    mount();
    await screen.findByLabelText('Name (English)');
    type('Name (English)', 'Orphans 2');
    fireEvent.click(screen.getByRole('button', { name: 'Masjid' }));
    save();
    expect((await screen.findByRole('alert')).textContent).toMatch(/location does not exist.*Some of the changes were saved/);
  });

  it('tests the rules against a family and shows what they read, with medical answers hidden', async () => {
    mount();
    await screen.findByRole('option', { name: /Mona Khalil/ });
    fireEvent.change(screen.getByLabelText('Family'), { target: { value: HH } });
    await screen.findByText('Staff add by hand');
    const sample = screen.getByRole('region', { name: 'Sample family' });
    expect(sample.textContent).toContain('Renting an apartment');
    expect(sample.textContent).toMatch(/Tags on any memberWidow/);
    expect(sample.textContent).toMatch(/Anyone has a medical conditionNot known/);
    expect(sample.textContent).toContain('Medical answers are shown only to users with Medical access.');
  });

  it('creates a program as a Draft in this country and opens it', async () => {
    mount(`/program-settings?in=${GZ}&new=1`);
    const form = await screen.findByRole('form', { name: 'New program' });
    fireEvent.change(within(form).getByLabelText('Name (English)'), { target: { value: 'Winter Cash 2027' } });
    fireEvent.change(within(form).getByLabelText('Name (Arabic)'), { target: { value: 'نقد الشتاء' } });
    expect((within(form).getByLabelText('Code') as HTMLInputElement).value).toBe('winter_cash_2027');
    fireEvent.submit(form);
    await screen.findByText(/New program created as a Draft/);
    expect(writes[0]).toMatchObject({ path: '/api/programs', body: { code: 'winter_cash_2027', status: 'draft', countryIds: [GZ] } });
    expect((screen.getByLabelText('Program') as HTMLSelectElement).value).toBe('new-id');
  });

  it('duplicates, and offers a program of another country here', async () => {
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Duplicate program' }));
    await screen.findByText(/Copy created with the same rules/);
    expect((screen.getByLabelText('Program') as HTMLSelectElement).value).toBe('copy-id');
    type('Offer a program that already runs in another country', OTHER);
    fireEvent.click(screen.getByRole('button', { name: 'Offer in Gaza' }));
    await waitFor(() => expect(writes.at(-1)).toMatchObject({ path: `/api/programs/${OTHER}/countries`, body: { countryId: GZ } }));
  });

  it('does not promise a month that already has its distribution', async () => {
    settings = { ...settings, schedule: { active: true, firstMonth: 1, day: 5, onDate: null, startTime: null, endTime: null, locationId: LOC, locationName: 'Office', locationActive: true, fundRule: 'zakat_only', lateDays: 0, daysBefore: 7, addFamilies: true, createdMonths: ['2027-01'] } };
    mount();
    const next = await screen.findByRole('group', { name: 'Next distributions this will create' });
    expect(within(next).getAllByRole('listitem').map((x) => x.querySelector('strong')!.textContent)).toEqual(['Orphans – February 2027', 'Orphans – March 2027', 'Orphans – April 2027', 'Orphans – May 2027']);
    expect(next.textContent).toContain('Already created: January 2027.');
  });

  it('keeps what was typed when a reload fails', async () => {
    refuse = `/api/programs/${PROG}/partners`;
    mount();
    await screen.findByLabelText('Name (English)');
    type('Name (English)', 'Orphans 2');
    fireEvent.click(screen.getByRole('button', { name: 'Masjid' }));
    offline = true;
    save();
    expect((await screen.findByRole('alert')).textContent).toMatch(/Some of the changes were saved/);
    await waitFor(() => expect(failed).toBeGreaterThan(2));
    expect((screen.getByLabelText('Name (English)') as HTMLInputElement).value).toBe('Orphans 2');
    expect(screen.getByRole('alert').textContent).toMatch(/Some of the changes were saved/);
  });

  it('pays preset dollar amounts in the local currency, and says when there is no rate', async () => {
    mount(`/program-settings?in=${EG}&program=${OTHER}`);
    await screen.findByLabelText('Preset amounts');
    type('Amount per child', '');
    type('Preset amounts', '100, 125');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Set in US dollars, paid in EGP at the exchange rate' }));
    expect(screen.getByText('$100, $125 or custom')).toBeTruthy();
    expect(screen.getByText('The EGP amounts show here after you save.')).toBeTruthy();
    type('Status', 'archived');
    settings = { ...settings, pay: { currency: 'EGP', choices: [], rateDate: null, rateMissing: true } };
    save();
    await screen.findByText('Settings saved.');
    expect(writes.map((w) => w.body)).toEqual([
      expect.objectContaining({ amount: null, amountOptions: [{ amount: '100.00', currency: 'USD' }, { amount: '125.00', currency: 'USD' }], payLocal: true }),
      expect.objectContaining({ status: 'archived' }),
    ]);
  });

  it('shows what the saved amounts come to at the confirmed rate, or that Finance must confirm one', async () => {
    settings = { ...settings, countryId: EG, payLocal: true, pay: { currency: 'EGP', choices: ['2500.00'], rateDate: '2026-12-10', rateMissing: false } };
    mount(`/program-settings?in=${EG}&program=${OTHER}`);
    expect((await screen.findByText(/^Now:/)).textContent).toMatch(/EGP 2,500, at the rate confirmed for/);
    cleanup();
    settings = { ...settings, pay: { currency: 'EGP', choices: [], rateDate: null, rateMissing: true } };
    mount(`/program-settings?in=${EG}&program=${OTHER}`);
    expect((await screen.findByText(/There is no confirmed EGP rate/)).textContent).toMatch(/Ask Finance/);
  });

  it('asks before leaving unsaved changes', async () => {
    const ask = vi.fn(() => false);
    vi.stubGlobal('confirm', ask);
    mount();
    fireEvent.click(await screen.findByRole('radio', { name: 'Rose' }));
    fireEvent.click(screen.getByRole('button', { name: 'Egypt' }));
    expect(ask).toHaveBeenCalledWith('Your changes to Orphans are not saved. Leave without saving?');
    expect(screen.getByRole('button', { name: 'Gaza' }).getAttribute('aria-pressed')).toBe('true');
  });
});
