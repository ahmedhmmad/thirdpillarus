import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createI18n } from '../../i18n';
import { ProgramRules } from './ProgramRules';

const GZ = '11111111-1111-4111-8111-111111111111';
const PROG = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const HH = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const me = { id: 'u1', email: 'a@b.c', name_ar: null, name_en: 'Admin', locale: 'en', isSystemAdmin: true, countries: [{ countryId: GZ, code: 'GZ', roles: ['system_admin'], permissions: ['tags', 'programs', 'beneficiaries'] }] };
let puts: unknown[];
let tests: unknown[];
beforeEach(() => {
  puts = [];
  tests = [];
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    const url = new URL(input, 'http://localhost');
    const method = (init.method ?? 'GET').toUpperCase();
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : null;
    const ok = (b: unknown) => new Response(JSON.stringify(b));
    if (url.pathname === '/api/me') return ok(me);
    if (url.pathname === '/api/tags') return ok([{ id: 't1', key: 'widow', nameEn: 'Widow', nameAr: 'أرملة', scope: 'person', rules: [], active: true, updatedAt: 'x', count: 1 }]);
    if (url.pathname === `/api/programs/${PROG}/rules` && method === 'PUT') { puts.push(body); return ok({ programId: PROG, rules: body.rules, updatedAt: 'x' }); }
    if (url.pathname === `/api/programs/${PROG}/rules`) return ok({ programId: PROG, rules: [], updatedAt: null });
    if (url.pathname === `/api/programs/${PROG}/rules/test`) { tests.push(body); return ok({ ok: true, results: [{ cond: body.rules[0], met: true }] }); }
    if (url.pathname === '/api/households') return ok({ items: [{ id: HH, refCode: 'TP-GZ-00142', head: { nameEn: 'Mona Khalil', nameAr: null }, familyType: null, dependents: 0, programs: [], zakat: null, status: 'active', approvedAt: null }], nextCursor: null });
    return new Response('{}', { status: 404 });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('Rules to suggest families', () => {
  it('builds a tag rule, tests it against a family and saves', async () => {
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <I18nextProvider i18n={createI18n('en')}><MemoryRouter><ProgramRules programs={[{ id: PROG, nameEn: 'General Cash - Widows', nameAr: 'نقد' }]} /></MemoryRouter></I18nextProvider>
      </QueryClientProvider>,
    );
    // nothing loads until a program is chosen
    expect(screen.queryByText('No rule: families are only added by staff.')).toBeNull();
    fireEvent.change(screen.getByLabelText('Program'), { target: { value: PROG } });
    await screen.findByText('No rule: families are only added by staff.');
    expect((await screen.findByRole('link', { name: 'Edit how tags are assigned' })).getAttribute('href')).toBe('/tags');
    fireEvent.click(screen.getByRole('button', { name: '+ Add condition' }));
    const row = screen.getByTestId('rule-row');
    fireEvent.change(within(row).getByLabelText('Answer to check'), { target: { value: 'tags' } });
    await waitFor(() => expect(within(row).getByRole('option', { name: 'Widow' })).toBeTruthy());
    fireEvent.change(within(row).getByLabelText('Comparison'), { target: { value: 'includes' } });
    fireEvent.change(within(row).getByLabelText('Value'), { target: { value: 'widow' } });
    const family = await screen.findByLabelText('Family');
    await waitFor(() => expect(within(family).getByRole('option', { name: /Mona Khalil/ })).toBeTruthy());
    fireEvent.change(family, { target: { value: HH } });
    await screen.findByText('Would be suggested');
    expect(tests[0]).toEqual({ householdId: HH, rules: [{ field: 'tags', op: 'includes', value: 'widow' }] });
    fireEvent.click(screen.getByRole('button', { name: 'Save program rules (logged)' }));
    await waitFor(() => expect(puts).toEqual([{ rules: [{ field: 'tags', op: 'includes', value: 'widow' }] }]));
    await screen.findByText('Rules saved.');
  });
});
