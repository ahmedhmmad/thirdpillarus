import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProgramBacklog as Backlog } from '@bms/shared';
import ar from '../../../../../packages/shared/src/i18n/ar.json';
import en from '../../../../../packages/shared/src/i18n/en.json';
import { createI18n } from '../../i18n';
import { ProgramBacklogList } from './ProgramBacklog';

const GZ = '11111111-1111-4111-8111-111111111111';
const HH = 'a1111111-1111-4111-8111-111111111111';
const HOUSING = 'c1111111-1111-4111-8111-111111111111';
const FOOD = 'c2222222-2222-4222-8222-222222222222';
const T = en.programBacklog;
const DATA: Backlog = {
  items: [{
    householdId: HH, refCode: 'TP-GZ-00211', head: { nameAr: 'مريم', nameEn: 'Mariam' }, people: 4,
    programs: [{ id: FOOD, nameEn: 'Food Parcels', nameAr: 'طرود', inReview: true }, { id: HOUSING, nameEn: 'Housing Support', nameAr: 'دعم السكن', inReview: false }],
  }],
  nextCursor: null, families: 1, programs: [{ id: FOOD, nameEn: 'Food Parcels', nameAr: 'طرود', families: 1 }, { id: HOUSING, nameEn: 'Housing Support', nameAr: 'دعم السكن', families: 1 }],
};
let data: Backlog;
let paths: string[];
let fail: { status: number; body: unknown } | null;

beforeEach(() => {
  data = DATA;
  paths = [];
  fail = null;
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    paths.push(String(input));
    return fail ? new Response(JSON.stringify(fail.body), { status: fail.status }) : new Response(JSON.stringify(data), { status: 200 });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const mount = (perms = ['beneficiaries', 'records', 'intake'], lang: 'en' | 'ar' = 'en') => render(
  <MemoryRouter><QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <I18nextProvider i18n={createI18n(lang)}><ProgramBacklogList country={{ countryId: GZ, permissions: perms }} /></I18nextProvider>
  </QueryClientProvider></MemoryRouter>,
);

describe('program backlog', () => {
  it('names the family and every program it matches, says which wait in Needs review, and leads to Program fit in its country', async () => {
    mount();
    const row = await screen.findByTestId('backlog-family');
    expect(within(row).getByRole('heading', { name: 'Mariam' })).toBeTruthy();
    expect(row.textContent).toContain('TP-GZ-00211');
    expect(row.textContent).toContain('4 people');
    expect(within(row).getAllByRole('listitem').map((x) => x.textContent)).toEqual(['Food Parcels · in Needs review', 'Housing Support']);
    expect(within(row).getByRole('link', { name: `${T.fit}: Mariam` }).getAttribute('href')).toBe(`/intake/program-fit/${HH}?country=${GZ}`);
    expect(paths.every((p) => p.startsWith('/api/program-backlog'))).toBe(true);
  });

  it('a program pill keeps only its families', async () => {
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Housing Support · 1' }));
    await waitFor(() => expect(paths.at(-1)).toBe(`/api/program-backlog?program=${HOUSING}`));
    expect(screen.getByRole('button', { name: 'Housing Support · 1' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('someone who sees only the lists gets no link; an empty list says so; a refusal says why', async () => {
    mount(['beneficiaries']);
    await screen.findByTestId('backlog-family');
    expect(screen.queryByRole('link')).toBeNull();
    cleanup();
    data = { items: [], nextCursor: null, families: 0, programs: [] };
    mount(['beneficiaries'], 'ar');
    expect(await screen.findByText(ar.programBacklog.empty)).toBeTruthy();
    cleanup();
    fail = { status: 403, body: { error: 'permission_denied', missingPermission: 'beneficiaries', params: { missingPermission: 'beneficiaries', needsRole: 'case_worker' } } };
    mount();
    expect((await screen.findByRole('alert')).textContent).toContain('Beneficiaries');
  });
});
