import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createI18n } from '../../i18n';
import { Tags } from './Tags';

const GZ = '11111111-1111-4111-8111-111111111111';
const WIDOW = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CANCER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const PROG = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const HH = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const MONA = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

const tag = (id: string, key: string, nameEn: string, rules: unknown[], count: number) => ({ id, key, nameEn, nameAr: nameEn, scope: 'person', rules, active: true, updatedAt: '2026-12-01T00:00:00Z', count });
const TAGS = [
  tag(WIDOW, 'widow', 'Widow', [{ field: 'sex', op: 'is', value: 'female' }, { field: 'marital', op: 'is', value: 'widowed' }], 146),
  tag(CANCER, 'cancer', 'Cancer Patient', [{ field: 'hasCondition', op: 'is', value: true }], 38),
];
const me = { id: 'u1', email: 'a@b.c', name_ar: null, name_en: 'Admin', locale: 'en', isSystemAdmin: true, countries: [{ countryId: GZ, code: 'GZ', roles: ['system_admin'], permissions: ['tags', 'programs', 'beneficiaries', 'records'] }] };

let rulesFail = false;
let missingDate = false;
let patched: Array<{ path: string; body: unknown }>;
let tested: unknown[];
beforeEach(() => {
  patched = [];
  tested = [];
  rulesFail = false;
  missingDate = false;
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    const url = new URL(input, 'http://localhost');
    const method = (init.method ?? 'GET').toUpperCase();
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : null;
    const ok = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
    if (url.pathname === '/api/me') return ok(me);
    if (url.pathname === '/api/countries') return ok({ items: [], nextCursor: null });
    if (url.pathname === '/api/tags' && method === 'GET') return ok(TAGS);
    if (url.pathname === `/api/tags/${WIDOW}` && method === 'PATCH') { patched.push({ path: url.pathname, body }); return ok({ ...TAGS[0], rules: body.rules }); }
    if (url.pathname === '/api/tags/test') {
      tested.push(body);
      return ok({ ok: false, results: [{ cond: body.rules[0], met: true }, { cond: body.rules[1], met: 'unknown' }], ...(missingDate ? { evacuationDateMissing: true } : {}) });
    }
    if (url.pathname === '/api/programs') return ok({ items: [{ id: PROG, code: 'gca_w', nameEn: 'General Cash - Widows', nameAr: 'نقد', active: true, countryIds: [GZ] }], nextCursor: null });
    if (url.pathname === `/api/programs/${PROG}/rules` && rulesFail) return ok({}, 500);
    if (url.pathname === `/api/programs/${PROG}/rules`) return ok({ programId: PROG, rules: [{ field: 'tags', op: 'includes', value: 'widow' }], updatedAt: null });
    if (url.pathname === '/api/households') return ok({ items: [{ id: HH, refCode: 'TP-GZ-00142', head: { nameEn: 'Mona Khalil', nameAr: null }, familyType: 'single_mother', dependents: 2, programs: [], zakat: null, status: 'active', approvedAt: null }], nextCursor: null });
    if (url.pathname === `/api/households/${HH}`) return ok({ members: [{ id: MONA, nameEn: 'Mona Khalil', nameAr: null }] });
    return ok({}, 404);
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const mount = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <I18nextProvider i18n={createI18n('en')}><MemoryRouter><Tags /></MemoryRouter></I18nextProvider>
  </QueryClientProvider>,
);

describe('Tags screen', () => {
  it('shows a tab per tag with its count and the programs that use it', async () => {
    mount();
    expect(await screen.findByRole('button', { name: /Widow\s*· 146/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Cancer Patient\s*· 38/ })).toBeTruthy();
    await screen.findByText('General Cash - Widows');
  });

  it('adds a condition and saves', async () => {
    mount();
    await screen.findByRole('heading', { name: /Tag a person “Widow”/ });
    expect(screen.getAllByTestId('rule-row')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: '+ Add condition' }));
    const rows = screen.getAllByTestId('rule-row');
    expect(rows).toHaveLength(3);
    fireEvent.change(within(rows[2]!).getByLabelText('Value'), { target: { value: 'male' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save tag rules (logged)' }));
    await waitFor(() => expect(patched).toHaveLength(1));
    expect(patched[0]!.body).toEqual({ rules: [
      { field: 'sex', op: 'is', value: 'female' }, { field: 'marital', op: 'is', value: 'widowed' }, { field: 'sex', op: 'is', value: 'male' },
    ] });
    await screen.findByText('Tag rules saved.');
  });

  it('refuses to save a condition with no value and says which one', async () => {
    mount();
    await screen.findByRole('heading', { name: /Tag a person “Widow”/ });
    fireEvent.click(screen.getByRole('button', { name: '+ Add condition' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save tag rules (logged)' }));
    expect(await screen.findByText(/Condition 3 has no value/)).toBeTruthy();
    expect(patched).toHaveLength(0);
  });

  it('test on a person shows met/unknown per condition', async () => {
    mount();
    await screen.findByRole('heading', { name: /Tag a person “Widow”/ });
    const family = await screen.findByLabelText('Family');
    await waitFor(() => expect(within(family).getByRole('option', { name: /Mona Khalil/ })).toBeTruthy());
    fireEvent.change(family, { target: { value: HH } });
    const person = screen.getByLabelText('Sample person');
    await waitFor(() => expect(within(person).getByRole('option', { name: 'Mona Khalil' })).toBeTruthy());
    fireEvent.change(person, { target: { value: MONA } });
    await screen.findByText('Would not be tagged');
    expect(tested[0]).toEqual({ personId: MONA, rules: TAGS[0]!.rules });
    const list = screen.getByRole('list');
    expect(within(list).getByText('Met')).toBeTruthy();
    expect(within(list).getByText('Unknown')).toBeTruthy();
    expect(screen.getAllByText('Unknown').length).toBeGreaterThan(1);
  });

  it('says the programs are unknown, not "None yet", when their rules cannot be read', async () => {
    rulesFail = true;
    mount();
    expect(await screen.findByText(/Could not read the program rules/)).toBeTruthy();
    expect(screen.queryByText('None yet')).toBeNull();
  });

  it('shows Evacuation date missing in the test panel when the API reports it', async () => {
    missingDate = true;
    mount();
    await screen.findByRole('heading', { name: /Tag a person “Widow”/ });
    const family = await screen.findByLabelText('Family');
    await waitFor(() => expect(within(family).getByRole('option', { name: /Mona Khalil/ })).toBeTruthy());
    fireEvent.change(family, { target: { value: HH } });
    const person = screen.getByLabelText('Sample person');
    await waitFor(() => expect(within(person).getByRole('option', { name: 'Mona Khalil' })).toBeTruthy());
    fireEvent.change(person, { target: { value: MONA } });
    expect(await screen.findByText('Evacuation date missing')).toBeTruthy();
  });
});
