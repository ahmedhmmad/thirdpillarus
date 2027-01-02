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
let posts: Array<{ path: string; headers: Headers }>;
let answer: () => Response;
let empty = false;
let members: typeof ROWS;
beforeEach(() => {
  calls = [];
  posts = [];
  answer = () => new Response('{}', { status: 201 });
  empty = false;
  members = ROWS;
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    const url = new URL(input, 'http://localhost');
    if (init.method === 'POST') { posts.push({ path: url.pathname, headers: new Headers(init.headers) }); return answer(); }
    calls.push(url.pathname + url.search);
    if (url.pathname === '/api/programs') return new Response(JSON.stringify({ items: [{ id: P1, code: 'food', nameAr: 'غذاء', nameEn: 'Food', active: true, oneOff: false, countryIds: [GZ], settings: [{ countryId: GZ, frequency: 'quarterly', amount: { amount: '150.00', currency: 'USD' }, slots: null, startMonth: null, endMonth: null }] }], nextCursor: null }));
    if (url.pathname.endsWith('/members.csv')) return new Response('name\r\n', { status: 200 });
    if (url.pathname === '/api/programs/active-counts') return new Response(JSON.stringify({ counts: { [P1]: 1 } }));
    if (url.pathname === '/api/countries') return new Response(JSON.stringify({ items: [{ id: GZ, code: 'GZ', nameEn: 'Gaza', nameAr: 'غزة' }], nextCursor: null }));
    const st = url.searchParams.get('status');
    const q = url.searchParams.get('q');
    const rows = empty ? [] : members.filter((r) => (!st || r.status === st) && (!q || r.name.includes(q)));
    return new Response(JSON.stringify({ program: { id: P1, nameEn: 'Food', nameAr: 'غذاء', activeCount: 1 }, counts: { all: 4, active: 1, waiting_list: 1, completed: 1, ended: 1 }, rows }));
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const mount = (canExport = false, canDistribute = false, canApprove = false) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <I18nextProvider i18n={createI18n('en')}><MemoryRouter><ByProgramList countryId={GZ} canExport={canExport} canDistribute={canDistribute} canApprove={canApprove} /></MemoryRouter></I18nextProvider>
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

  describe('Enrol now', () => {
    const B = en.byProgram;
    const ask = B.enrolConfirm.replace('{name}', 'Family 2').replace('{program}', 'Food');

    it('is for an approver, on a waiting family that has a family number', async () => {
      mount();
      await screen.findByText('Family 2');
      expect(screen.queryByRole('button', { name: B.enrol })).toBeNull();
      cleanup();
      // no number yet: the family itself is on the waiting list, and is reviewed again on its profile
      members = [...ROWS, row('5', 'waiting_list', { familyId: null })];
      mount(false, false, true);
      await screen.findByText('Family 5');
      expect(screen.getAllByRole('button', { name: B.enrol })).toHaveLength(1);
      expect(within(screen.getByText('Family 2').closest('tr')!).getByRole('button', { name: B.enrol })).toBeTruthy();
    });

    it('enrols only after the confirmation, which can be left', async () => {
      mount(false, false, true);
      fireEvent.click(await screen.findByRole('button', { name: B.enrol }));
      fireEvent.click(within(screen.getByRole('group', { name: ask })).getByRole('button', { name: en.common.cancel }));
      expect(screen.queryByText(ask)).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: B.enrol }));
      expect(posts).toEqual([]);
      const before = calls.filter((c) => c.includes('/members')).length;
      fireEvent.click(within(screen.getByRole('group', { name: ask })).getByRole('button', { name: B.enrol }));
      await waitFor(() => expect(screen.queryByText(ask)).toBeNull());
      expect(posts.map((p) => p.path)).toEqual([`/api/households/${ROWS[1]!.householdId}/programs/${P1}/enrol`]);
      expect(posts[0]!.headers.get('x-country-id')).toBe(GZ);
      expect(posts[0]!.headers.get('Idempotency-Key')).toBeTruthy();
      expect(calls.filter((c) => c.includes('/members')).length).toBeGreaterThan(before);
    });

    it('a program that needs details first says so and links to program fit', async () => {
      answer = () => new Response(JSON.stringify({ error: 'suggestion_needs_details' }), { status: 409 });
      mount(false, false, true);
      fireEvent.click(await screen.findByRole('button', { name: B.enrol }));
      fireEvent.click(within(screen.getByRole('group', { name: ask })).getByRole('button', { name: B.enrol }));
      expect(await screen.findByText(en.review.err.suggestion_needs_details)).toBeTruthy();
      expect(screen.getByRole('link', { name: B.openFit }).getAttribute('href')).toBe(`/intake/program-fit/${ROWS[1]!.householdId}?country=${GZ}`);
    });
  });

  describe('End the place', () => {
    const B = en.byProgram;
    const ask = B.endConfirm.replace('{name}', 'Family 1').replace('{program}', 'Food');

    it('is for an approver, on an active family, and asks first', async () => {
      mount();
      await screen.findByText('Family 1');
      expect(screen.queryByRole('button', { name: B.end })).toBeNull();
      cleanup();
      mount(false, false, true);
      const open = await screen.findByRole('button', { name: B.end });
      expect(within(screen.getByText('Family 1').closest('tr')!).getByRole('button', { name: B.end })).toBe(open);
      fireEvent.click(open);
      fireEvent.click(within(screen.getByRole('group', { name: ask })).getByRole('button', { name: en.common.cancel }));
      expect(screen.queryByText(ask)).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: B.end }));
      expect(posts).toEqual([]);
      fireEvent.click(within(screen.getByRole('group', { name: ask })).getByRole('button', { name: B.end }));
      await waitFor(() => expect(screen.queryByText(ask)).toBeNull());
      expect(posts.map((p) => p.path)).toEqual([`/api/households/${ROWS[0]!.householdId}/programs/${P1}/end`]);
    });

    it('a family whose place ended can be enrolled again', async () => {
      mount(false, false, true);
      await screen.findByText('Family 4');
      fireEvent.click(within(screen.getByText('Family 4').closest('tr')!).getByRole('button', { name: B.enrolAgain }));
      fireEvent.click(within(screen.getByRole('group', { name: B.enrolConfirm.replace('{name}', 'Family 4').replace('{program}', 'Food') })).getByRole('button', { name: B.enrol }));
      await waitFor(() => expect(posts.map((p) => p.path)).toEqual([`/api/households/${ROWS[3]!.householdId}/programs/${P1}/enrol`]));
    });

    it('says why when the family is no longer in the program', async () => {
      answer = () => new Response(JSON.stringify({ error: 'not_in_program' }), { status: 409 });
      mount(false, false, true);
      fireEvent.click(await screen.findByRole('button', { name: B.end }));
      fireEvent.click(within(screen.getByRole('group', { name: ask })).getByRole('button', { name: B.end }));
      expect(await screen.findByText(en.review.err.not_in_program)).toBeTruthy();
    });
  });

  it('empty program shows the empty message', async () => {
    empty = true;
    mount();
    expect(await screen.findByText(en.byProgram.empty)).toBeTruthy();
    expect(within(document.body).queryAllByRole('row')).toHaveLength(0);
  });
});
