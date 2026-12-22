import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProgramFit } from '@bms/shared';
import en from '../../../../../packages/shared/src/i18n/en.json';
import { createI18n } from '../../i18n';
import { ProgramFitView, draftProblem, toInput } from './ProgramFit';

const T = en.programFit;
const prog = (programId: string, nameEn: string, strength: 'strong' | 'possible' | 'available', extras: 'general_cash' | 'orphan' | null = null) => ({
  programId, code: programId, nameEn, nameAr: nameEn, strength, addedByHand: false, extras, decision: null,
  reasons: strength === 'possible' ? [{ textEn: 'Family type is two_parents', textAr: 'x', met: true as const }, { textEn: 'Anyone has a medical condition is yes', textAr: 'y', met: 'unknown' as const }]
    : [{ textEn: 'Family type is two_parents', textAr: 'x', met: true as const }],
});
const FIT: ProgramFit = {
  householdId: 'h1', householdStatus: 'pending_review', submittedAt: null,
  snapshot: { familyType: 'two_parents', memberCount: 6, governorate: 'Gaza', housing: 'displaced', tags: [{ key: 'orphan', nameEn: 'Orphan', nameAr: 'يتيم' }] },
  programs: [prog('orph', 'Orphan Sponsorship', 'strong', 'orphan'), prog('housing', 'Housing Support', 'possible'), prog('cash', 'General Cash Assistance', 'available', 'general_cash')],
  others: [{ programId: 'food', nameEn: 'Food Parcels', nameAr: 'طرود' }],
  orphanChildren: [{ personId: 'k1', nameEn: 'Omar', nameAr: null, ageYears: 13 }],
  openSuggestions: [],
  outsideAid: [{ id: 'a1', organisation: 'Red Crescent', aidType: 'Food parcel', amount: null, currency: null, fromDate: '2026-01-10', toDate: null, note: null, createdAt: '2026-01-10T00:00:00Z' }],
};
let calls: Array<{ method: string; path: string; body: unknown }>;
let fit: ProgramFit;

const mount = () => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<MemoryRouter><QueryClientProvider client={qc}><I18nextProvider i18n={createI18n('en')}><ProgramFitView countryId="c1" householdId="h1" /></I18nextProvider></QueryClientProvider></MemoryRouter>);
};

beforeEach(() => {
  calls = [];
  fit = FIT;
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    calls.push({ method, path: String(input), body: init.body ? JSON.parse(String(init.body)) : null });
    return new Response(JSON.stringify(fit), { status: 200 });
  }));
  mount();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const card = (name: string) => screen.getByRole('region', { name });
const pickIn = (name: string, label: string) => fireEvent.click(within(card(name)).getByRole('button', { name: label }));

describe('Program fit', () => {
  it('shows strength with ✓ and ? reasons', async () => {
    await screen.findByText('Housing Support');
    expect(within(card('Orphan Sponsorship')).getByText(T.strength.strong)).toBeTruthy();
    const housing = card('Housing Support');
    expect(within(housing).getByText(T.strength.possible)).toBeTruthy();
    expect(within(housing).getByText('?')).toBeTruthy();
    expect(within(card('General Cash Assistance')).getByText(T.strength.available)).toBeTruthy();
  });

  it('web: outside aid shown', async () => {
    const aid = await screen.findByRole('region', { name: T.outsideAid });
    expect(within(aid).getByText('Red Crescent')).toBeTruthy();
  });

  it('send for approval stays disabled until every program is decided', async () => {
    await screen.findByText('Housing Support');
    expect(screen.getByRole('button', { name: T.decideFirst }).hasAttribute('disabled')).toBe(true);
    pickIn('Orphan Sponsorship', T.decision.confirm);
    fireEvent.click(screen.getByRole('button', { name: 'Omar, 13' }));
    pickIn('Housing Support', T.decision.waitlist);
    pickIn('General Cash Assistance', T.decision.not_now);
    fireEvent.change(within(card('General Cash Assistance')).getByLabelText(T.reason), { target: { value: 'no_funding' } });
    const send = screen.getByRole('button', { name: T.send });
    expect(send.hasAttribute('disabled')).toBe(false);
    fireEvent.click(send);
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.path.endsWith('/program-fit/submit'))).toBe(true));
    const put = calls.find((c) => c.method === 'PUT')!;
    expect(put.body).toEqual({ decisions: [
      { programId: 'orph', decision: 'confirm', childPersonIds: ['k1'] },
      { programId: 'housing', decision: 'waitlist' },
      { programId: 'cash', decision: 'not_now', reason: 'no_funding' },
    ] });
  });

  it('general cash confirm asks purpose and amount; not now asks a reason', async () => {
    await screen.findByText('Housing Support');
    pickIn('General Cash Assistance', T.decision.confirm);
    expect(within(card('General Cash Assistance')).getByLabelText(T.cashPurpose)).toBeTruthy();
    expect(within(card('General Cash Assistance')).getByLabelText(T.cashAmount)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: T.save }));
    expect(await screen.findByText(T.err.cash)).toBeTruthy();
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
    expect(draftProblem({ extras: null }, { decision: 'not_now', reason: '', reasonText: '', purpose: '', amount: '', kids: [] })).toBe('programFit.err.reason');
  });

  it('a program with both settings asks the children and the cash details, and sends both', () => {
    const d = { decision: 'confirm' as const, reason: '' as const, reasonText: '', purpose: 'Fees', amount: '50', kids: [] as string[] };
    expect(draftProblem({ extras: 'both' }, d)).toBe('programFit.err.kids');
    expect(draftProblem({ extras: 'both' }, { ...d, purpose: '', kids: ['k'] })).toBe('programFit.err.cash');
    expect(draftProblem({ extras: 'both' }, { ...d, kids: ['k'] })).toBeNull();
    expect(toInput({ programId: 'p', extras: 'both' }, { ...d, kids: ['k'] })).toEqual({ programId: 'p', decision: 'confirm', extra: { purpose: 'Fees', amount: '50' }, childPersonIds: ['k'] });
  });

  it('nothing chosen: a notice says approval adds the family with no enrolments, and sending stays possible', async () => {
    await screen.findByText('Housing Support');
    for (const name of ['Orphan Sponsorship', 'Housing Support', 'General Cash Assistance']) {
      pickIn(name, T.decision.not_now);
      fireEvent.change(within(card(name)).getByLabelText(T.reason), { target: { value: 'no_funding' } });
    }
    expect(screen.getByRole('status').textContent).toBe(T.noneChosen);
    expect(screen.getByRole('button', { name: T.send }).hasAttribute('disabled')).toBe(false);
  });

  it('+ Add a program the rules didn\'t suggest', async () => {
    await screen.findByText('Housing Support');
    fireEvent.click(screen.getByRole('button', { name: T.add }));
    fireEvent.change(screen.getByLabelText(T.addChoose), { target: { value: 'food' } });
    fireEvent.click(screen.getByRole('button', { name: T.addConfirm }));
    expect(within(card('Food Parcels')).getByText(T.strength.available)).toBeTruthy();
  });
});

describe('Program fit of an approved family', () => {
  const approved = (openSuggestions: string[]) => { cleanup(); calls = []; fit = { ...FIT, householdStatus: 'active', openSuggestions }; mount(); };

  it('only a suggested program takes its details; the others stay closed and are not sent', async () => {
    approved(['orph', 'housing']);
    expect(await screen.findByText(T.detailsOnly)).toBeTruthy();
    const enabled = (name: string, label: string) => !(within(card(name)).getByRole('button', { name: label }) as HTMLButtonElement).disabled;
    expect(enabled('Orphan Sponsorship', T.decision.confirm)).toBe(true);
    expect(enabled('Orphan Sponsorship', T.decision.not_now)).toBe(false);
    expect(enabled('Housing Support', T.decision.confirm)).toBe(false); // nothing to fill in: approved in Needs review
    expect(enabled('General Cash Assistance', T.decision.confirm)).toBe(false);
    expect(screen.queryByRole('button', { name: T.decideFirst })).toBeNull();
    pickIn('Orphan Sponsorship', T.decision.confirm);
    fireEvent.click(screen.getByRole('button', { name: 'Omar, 13' }));
    fireEvent.click(screen.getByRole('button', { name: T.save }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ decisions: [{ programId: 'orph', decision: 'confirm', childPersonIds: ['k1'] }] }));
  });

  it('without a suggestion it stays closed', async () => {
    approved([]);
    expect(await screen.findByText(T.closed)).toBeTruthy();
    expect(screen.queryByRole('button', { name: T.save })).toBeNull();
  });
});
