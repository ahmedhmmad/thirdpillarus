import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import en from '../../../../../packages/shared/src/i18n/en.json';
import { createI18n } from '../../i18n';
import { Programs } from './Programs';

const GZ = '11111111-1111-4111-8111-111111111111';
const PROG = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const me = { id: 'u1', email: 'a@b.c', name_ar: null, name_en: 'Admin', locale: 'en', isSystemAdmin: true, countries: [{ countryId: GZ, code: 'GZ', roles: ['system_admin'], permissions: ['programs'] }] };
let patches: unknown[];
beforeEach(() => {
  patches = [];
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    const url = new URL(input, 'http://localhost');
    const method = (init.method ?? 'GET').toUpperCase();
    const ok = (b: unknown) => new Response(JSON.stringify(b));
    if (url.pathname === '/api/me') return ok(me);
    if (url.pathname === '/api/countries') return ok({ items: [{ id: GZ, code: 'GZ', nameEn: 'Gaza', nameAr: 'غزة' }], nextCursor: null });
    if (url.pathname === `/api/programs/${PROG}` && method === 'PATCH') { patches.push(JSON.parse(String(init.body))); return ok({}); }
    if (url.pathname === '/api/programs') return ok({ items: [{ id: PROG, code: 'orphan', nameEn: 'Orphan Sponsorship', nameAr: 'كفالة الأيتام', active: true, oneOff: false, chooseChildren: true, extraCashDetails: false, countryIds: [GZ] }], nextCursor: null });
    return ok({ items: [], nextCursor: null });
  }));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nextProvider i18n={createI18n('en')}><MemoryRouter><Programs /></MemoryRouter></I18nextProvider>
    </QueryClientProvider>,
  );
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('Programs: frequency', () => {
  it('names both choices and saves the one picked', async () => {
    const select = await screen.findByLabelText('Frequency of Orphan Sponsorship') as HTMLSelectElement;
    expect([...select.options].map((o) => o.textContent)).toEqual([en.programs.monthly, en.programs.oneOff]);
    expect(select.selectedOptions[0]!.textContent).toBe(en.programs.monthly);
    fireEvent.change(select, { target: { value: 'one' } });
    await waitFor(() => expect(patches).toEqual([{ oneOff: true }]));
  });
});

describe('Programs: program fit settings', () => {
  it('shows both toggles and saves a change', async () => {
    const kids = await screen.findByLabelText(`${en.programs.chooseChildren} – Orphan Sponsorship`) as HTMLInputElement;
    const cash = screen.getByLabelText(`${en.programs.extraCashDetails} – Orphan Sponsorship`) as HTMLInputElement;
    expect(kids.checked).toBe(true);
    expect(cash.checked).toBe(false);
    fireEvent.click(cash);
    await waitFor(() => expect(patches).toEqual([{ extraCashDetails: true }]));
  });
});
