import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import en from '../../../../../packages/shared/src/i18n/en.json';
import { createI18n } from '../../i18n';
import { HomeMatchesList, type HomeMatch, type HomeMatchesView } from './HomeMatches';

const T = en.homeMatches;
const fam = (id: string, name: string, details: string, sharesWith: 'related' | null = null) => ({
  id, refCode: `TP-GZ-00${id}`, headNameAr: null, headNameEn: name, address: { governorate: 'Gaza', area: 'Gaza City', details }, people: 4,
  registeredAt: '2026-03-02T00:00:00.000Z', sharesWith, caseWorker: 'Amal Haddad',
});
const high: HomeMatch = { id: 'm1', strength: 'high', reasons: ['same_area', 'same_name', 'same_units', 'both_share'], status: 'open', assignedTo: null, decidedAt: null, families: [fam('502', 'Samira H.', 'Al-Amal building, Floor 3, flat 7', 'related'), fam('590', 'Huda K.', 'Al Amal bldg, 3rd floor, apt 7', 'related')] };
const medium: HomeMatch = { id: 'm2', strength: 'medium', reasons: ['same_area', 'same_name', 'unit_digits_swapped'], status: 'linked', assignedTo: null, decidedAt: '2026-12-20T00:00:00.000Z', families: [fam('233', 'Ibrahim Q.', 'Mawasi camp, Tent B-12'), fam('290', 'Reem A.', 'Mawasi camp, Tent B-21')] };
const VIEW: HomeMatchesView = { totals: { waiting: 1, linkedThisMonth: 12, familiesSharing: 87 }, items: [high, medium] };
let calls: Array<{ method: string; path: string }>;
let postStatus = 201;
let refusal: object;

const mount = (canDecide: boolean) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<MemoryRouter><QueryClientProvider client={qc}><I18nextProvider i18n={createI18n('en')}><HomeMatchesList countryId="c1" canDecide={canDecide} /></I18nextProvider></QueryClientProvider></MemoryRouter>);
};

beforeEach(() => {
  calls = [];
  postStatus = 201;
  refusal = { error: 'home_match_already_decided' };
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    calls.push({ method, path: String(input) });
    if (method === 'GET') return new Response(JSON.stringify(VIEW), { status: 200 });
    return postStatus === 201 ? new Response(JSON.stringify({ ...high, status: 'linked' }), { status: 201 }) : new Response(JSON.stringify(refusal), { status: postStatus });
  }));
  mount(true);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('Possible same home', () => {
  it('shows the three totals and one card per pair with its strength, families and reasons', async () => {
    const totals = await screen.findByRole('region', { name: T.totals });
    expect(totals.textContent).toContain(T.kpi.waiting);
    expect(totals.textContent).toContain('87');
    expect(totals.textContent).toContain('12');
    const cards = screen.getAllByRole('article');
    expect(cards).toHaveLength(2);
    expect(within(cards[0]!).getByText(T.strength.high)).toBeTruthy();
    expect(within(cards[0]!).getByText('Samira H.')).toBeTruthy();
    expect(within(cards[0]!).getByText(T.reason.both_share)).toBeTruthy();
    expect(within(cards[1]!).getByText(T.strength.medium)).toBeTruthy();
    expect(within(cards[1]!).getByText(T.reason.unit_digits_swapped)).toBeTruthy();
    expect(within(cards[1]!).getByText(T.result.linked)).toBeTruthy();
  });

  it('an open pair offers link, visit and not the same home; a decided one offers undo', async () => {
    const [open, done] = await screen.findAllByRole('article');
    fireEvent.click(within(open!).getByRole('button', { name: T.action.link }));
    await waitFor(() => expect(calls).toContainEqual({ method: 'POST', path: '/api/home-matches/m1/link' }));
    expect(within(open!).getByRole('button', { name: T.action.visit })).toBeTruthy();
    expect(within(open!).getByRole('button', { name: T.action.dismiss })).toBeTruthy();
    fireEvent.click(within(done!).getByRole('button', { name: T.action.undo }));
    await waitFor(() => expect(calls).toContainEqual({ method: 'POST', path: '/api/home-matches/m2/undo' }));
  });

  it('a refusal says why and what to do', async () => {
    postStatus = 409;
    const [open] = await screen.findAllByRole('article');
    fireEvent.click(within(open!).getByRole('button', { name: T.action.dismiss }));
    expect((await screen.findByRole('alert')).textContent).toBe(T.err.alreadyDecided);
  });

  it('a decision the person may not make names the permission and who has it', async () => {
    postStatus = 403;
    refusal = { error: 'permission_denied', missingPermission: 'records_edit', params: { needsRole: 'country_manager, case_worker', missingPermission: 'records_edit' } };
    const [open] = await screen.findAllByRole('article');
    fireEvent.click(within(open!).getByRole('button', { name: T.action.link }));
    expect((await screen.findByRole('alert')).textContent).toBe(en.errors.permission_denied
      .replace('{missingPermission}', en.permissionLabels.records_edit).replace('{needsRole}', `${en.roles.country_manager}, ${en.roles.case_worker}`));
  });

  it('someone who may only read sees the pairs and their results, with no buttons', async () => {
    cleanup();
    mount(false);
    const cards = await screen.findAllByRole('article');
    expect(cards).toHaveLength(2);
    expect(within(cards[1]!).getByText(T.result.linked)).toBeTruthy();
    expect(screen.queryAllByRole('button')).toEqual([]);
  });
});
