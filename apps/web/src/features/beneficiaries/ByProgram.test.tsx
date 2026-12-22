import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import en from '../../../../../packages/shared/src/i18n/en.json';
import { createI18n } from '../../i18n';
import { ByProgramList } from './ByProgram';

const GZ = '11111111-1111-4111-8111-111111111111';
const P1 = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const row = (n: string, status: string, over: Record<string, unknown> = {}) => ({ householdId: `a${n}000000-0000-4000-8000-000000000000`, familyId: `F-${n}`, name: `Family ${n}`, covers: 4, status, enrolledOn: '2026-11-02', lastAidOn: null, caseWorker: 'Amal', ...over });
const ROWS = [row('1', 'active'), row('2', 'waiting_list'), row('3', 'completed'), row('4', 'ended')];

let calls: string[];
let empty = false;
beforeEach(() => {
  calls = [];
  empty = false;
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    const url = new URL(input, 'http://localhost');
    calls.push(url.pathname + url.search);
    if (url.pathname === '/api/programs') return new Response(JSON.stringify({ items: [{ id: P1, code: 'food', nameAr: 'غذاء', nameEn: 'Food', active: true, oneOff: false, countryIds: [GZ], settings: [{ countryId: GZ, frequency: 'quarterly', amount: { amount: '150.00', currency: 'USD' }, slots: null, startMonth: null, endMonth: null }] }], nextCursor: null }));
    if (url.pathname.endsWith('/members.csv')) return new Response('name\r\n', { status: 200 });
    if (url.pathname === '/api/programs/active-counts') return new Response(JSON.stringify({ counts: { [P1]: 1 } }));
    if (url.pathname === '/api/countries') return new Response(JSON.stringify({ items: [{ id: GZ, code: 'GZ', nameEn: 'Gaza', nameAr: 'غزة' }], nextCursor: null }));
    const st = url.searchParams.get('status');
    const q = url.searchParams.get('q');
    const rows = empty ? [] : ROWS.filter((r) => (!st || r.status === st) && (!q || r.name.includes(q)));
    return new Response(JSON.stringify({ program: { id: P1, nameEn: 'Food', nameAr: 'غذاء', activeCount: 1 }, counts: { all: 4, active: 1, waiting_list: 1, completed: 1, ended: 1 }, rows }));
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const mount = (canExport = false, canDistribute = false) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <I18nextProvider i18n={createI18n('en')}><MemoryRouter><ByProgramList countryId={GZ} canExport={canExport} canDistribute={canDistribute} /></MemoryRouter></I18nextProvider>
  </QueryClientProvider>,
);

describe('By program', () => {
  it('lists the programs with their active count, and heads the families with how often it pays and the country', async () => {
    mount();
    expect(await screen.findByRole('heading', { name: 'Food' })).toBeTruthy();
    expect(await screen.findByRole('button', { name: /Food.*1 active/ })).toBeTruthy();
    expect(await screen.findByText('Every 3 months · $150 · Gaza')).toBeTruthy();
    expect(await screen.findByRole('button', { name: 'All · 4' })).toBeTruthy();
    expect(screen.queryByText(/paused/i)).toBeNull();
  });

  it('chips filter rows', async () => {
    mount();
    await screen.findByText('Family 1');
    expect(screen.getAllByRole('row')).toHaveLength(5);
    fireEvent.click(screen.getByRole('button', { name: 'Completed · 1' }));
    await waitFor(() => expect(screen.getAllByRole('row')).toHaveLength(2));
    expect(screen.getByText('Family 3')).toBeTruthy();
    expect(calls.some((c) => c.includes('/members?status=completed'))).toBe(true);
  });

  it('Pending shows waiting_list rows', async () => {
    mount();
    await screen.findByText('Family 1');
    fireEvent.click(screen.getByRole('button', { name: /^Pending/ }));
    await screen.findByText('Family 2');
    // the old rows stay until the new ones are here
    await waitFor(() => expect(screen.queryByText('Family 1')).toBeNull());
    expect(calls.some((c) => c.includes('status=waiting_list'))).toBe(true);
  });

  it('the search asks the server, keeps the pill counts and says when nothing matches', async () => {
    mount();
    await screen.findByText('Family 1');
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Family 3' } });
    await waitFor(() => expect(screen.getAllByRole('row')).toHaveLength(2));
    expect(calls.some((c) => c.includes('q=Family+3'))).toBe(true);
    expect(screen.getByRole('button', { name: 'All · 4' })).toBeTruthy();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'nobody' } });
    expect(await screen.findByText(en.byProgram.noMatch)).toBeTruthy();
  });

  it('New distribution for this program needs the distributions permission and names the program', async () => {
    mount();
    await screen.findByText('Family 1');
    expect(screen.queryByRole('link', { name: en.byProgram.newDistribution })).toBeNull();
    cleanup();
    mount(false, true);
    expect((await screen.findByRole('link', { name: en.byProgram.newDistribution })).getAttribute('href')).toBe(`/distributions/new?program=${P1}&country=${GZ}`);
  });

  it('CSV button hidden without export', async () => {
    mount(false);
    await screen.findByText('Family 1');
    expect(screen.queryByRole('button', { name: en.byProgram.csv })).toBeNull();
  });

  it('CSV button downloads the current filter with export', async () => {
    URL.createObjectURL = vi.fn(() => 'blob:x');
    URL.revokeObjectURL = vi.fn();
    mount(true);
    await screen.findByText('Family 1');
    fireEvent.click(screen.getByRole('button', { name: /^Pending/ }));
    await screen.findByText('Family 2');
    fireEvent.click(screen.getByRole('button', { name: en.byProgram.csv }));
    await waitFor(() => expect(calls.some((c) => c.includes('/members.csv?status=waiting_list'))).toBe(true));
  });

  it('empty program shows the empty message', async () => {
    empty = true;
    mount();
    expect(await screen.findByText(en.byProgram.empty)).toBeTruthy();
    expect(within(document.body).queryAllByRole('row')).toHaveLength(0);
  });
});
