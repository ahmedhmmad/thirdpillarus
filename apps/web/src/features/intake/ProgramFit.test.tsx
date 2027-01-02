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
  programId, code: programId, nameEn, nameAr: nameEn, strength, addedByHand: false, extras, anyMember: false, decision: null, enrolment: null,
  reasons: strength === 'possible' ? [{ textEn: 'Family type is two_parents', textAr: 'x', met: true as const }, { textEn: 'Anyone has a medical condition is yes', textAr: 'y', met: 'unknown' as const }]
    : [{ textEn: 'Family type is two_parents', textAr: 'x', met: true as const }],
});
const FIT: ProgramFit = {
  householdId: 'h1', householdStatus: 'pending_review', submittedAt: null,
  snapshot: { familyType: 'two_parents', memberCount: 6, governorate: 'Gaza', housing: 'displaced', tags: [{ key: 'orphan', nameEn: 'Orphan', nameAr: 'يتيم' }] },
  programs: [prog('orph', 'Orphan Sponsorship', 'strong', 'orphan'), prog('housing', 'Housing Support', 'possible'), prog('cash', 'General Cash Assistance', 'available', 'general_cash')],
  others: [{ programId: 'food', nameEn: 'Food Parcels', nameAr: 'طرود' }],
  orphanChildren: [{ personId: 'k1', nameEn: 'Omar', nameAr: null, ageYears: 13 }],
  members: [{ personId: 'k1', nameEn: 'Omar', nameAr: null, ageYears: 13 }, { personId: 'k2', nameEn: 'Lina', nameAr: null, ageYears: 9 }, { personId: 'k3', nameEn: 'Sami', nameAr: null, ageYears: 20 }, { personId: 'k4', nameEn: 'Hana', nameAr: null, ageYears: null }],
  openSuggestions: [],
  decidable: [],
  outsideAid: [{ id: 'a1', organisation: 'Red Crescent', aidType: 'Food parcel', frequency: null, givenToName: null, amount: null, currency: null, fromDate: '2026-01-10', toDate: null, note: null, createdAt: '2026-01-10T00:00:00Z' }],
};
let calls: Array<{ method: string; path: string; body: unknown }>;
let fit: ProgramFit;

const mount = (canEdit = true) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<MemoryRouter><QueryClientProvider client={qc}><I18nextProvider i18n={createI18n('en')}><ProgramFitView countryId="c1" householdId="h1" canEdit={canEdit} /></I18nextProvider></QueryClientProvider></MemoryRouter>);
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

  it('a program for any member offers everyone, adults and people without a date of birth too, and one without a rule needs no decision before sending', async () => {
    cleanup();
    fit = { ...FIT, programs: [{ ...FIT.programs[0]!, anyMember: true }, { ...FIT.programs[2]!, extras: null }] };
    mount();
    await screen.findByText('General Cash Assistance');
    expect(within(card('General Cash Assistance')).getByText(T.optional)).toBeTruthy();
    expect(screen.queryByRole('button', { name: T.send })).toBeNull();
    pickIn('Orphan Sponsorship', T.decision.confirm);
    expect(within(card('Orphan Sponsorship')).getByRole('button', { name: 'Lina, 9' })).toBeTruthy();
    for (const n of ['Sami, 20', 'Hana']) expect(within(card('Orphan Sponsorship')).getByRole('button', { name: n })).toBeTruthy();
    expect((screen.getByRole('button', { name: T.send }) as HTMLButtonElement).disabled).toBe(false);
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

  const matched = (over: Partial<ProgramFit>, canEdit = true) => { cleanup(); calls = []; fit = { ...FIT, householdStatus: 'active', ...over }; mount(canEdit); };
  const isOn = (name: string, label: string) => !(within(card(name)).getByRole('button', { name: label }) as HTMLButtonElement).disabled;

  it('a program it matches can be put forward or told "Not now", never put on the waiting list here; only that is sent', async () => {
    matched({ decidable: ['housing', 'cash'], programs: [{ ...FIT.programs[0]!, decision: { decision: 'confirm', reason: null, reasonText: null, extra: {}, childPersonIds: [] } }, ...FIT.programs.slice(1)] });
    expect(await screen.findByText(T.decidable)).toBeTruthy();
    expect(screen.queryByText(T.approvalNote)).toBeNull();
    expect([isOn('Housing Support', T.decision.confirm), isOn('Housing Support', T.decision.waitlist), isOn('Housing Support', T.decision.not_now)]).toEqual([true, false, true]);
    expect(isOn('Orphan Sponsorship', T.decision.confirm)).toBe(false);
    pickIn('Housing Support', T.decision.confirm);
    pickIn('General Cash Assistance', T.decision.not_now);
    fireEvent.change(within(card('General Cash Assistance')).getByLabelText(T.reason), { target: { value: 'no_funding' } });
    fireEvent.click(screen.getByRole('button', { name: T.save }));
    // an old answer on a closed program (no children chosen) neither blocks the save nor travels with it
    await waitFor(() => expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ decisions: [{ programId: 'housing', decision: 'confirm' }, { programId: 'cash', decision: 'not_now', reason: 'no_funding' }] }));
    expect(await screen.findByText(T.putForward)).toBeTruthy();
  });

  it('a program the family is in says so and suggests nothing; one put forward says where it waits', async () => {
    matched({ openSuggestions: ['housing'], programs: [{ ...FIT.programs[0]!, enrolment: 'active' }, FIT.programs[1]!, { ...FIT.programs[2]!, enrolment: 'waiting_list' }] });
    await screen.findByText('Housing Support');
    expect(within(card('Orphan Sponsorship')).getByText(T.enrolment.active)).toBeTruthy();
    expect(within(card('Orphan Sponsorship')).queryByText(T.strength.strong)).toBeNull();
    expect(within(card('Orphan Sponsorship')).queryByRole('button')).toBeNull();
    expect(within(card('General Cash Assistance')).getByText(T.enrolment.waiting_list)).toBeTruthy();
    expect(within(card('Housing Support')).getByText(T.inReview)).toBeTruthy();
  });

  it('a program without a rule can be put forward too, and its card says it needs no answer', async () => {
    matched({ decidable: ['housing', 'cash'] });
    await screen.findByText('Housing Support');
    expect(within(card('General Cash Assistance')).getByText(T.optional)).toBeTruthy();
    expect(within(card('Housing Support')).queryByText(T.optional)).toBeNull();
    matched({ decidable: ['housing'] }); // not one to answer here: no note about answering it
    await screen.findByText('Housing Support');
    expect(screen.queryByText(T.optional)).toBeNull();
  });

  it('an old answer on a program that is closed raises no error; an application still waiting keeps every choice', async () => {
    matched({ decidable: ['housing'], programs: [{ ...FIT.programs[0]!, decision: { decision: 'confirm', reason: null, reasonText: null, extra: {}, childPersonIds: [] } }, ...FIT.programs.slice(1)] });
    await screen.findByText('Housing Support');
    pickIn('Housing Support', T.decision.not_now);
    fireEvent.click(screen.getByRole('button', { name: T.save }));
    expect(await screen.findByText(T.err.reason)).toBeTruthy();
    expect(screen.queryByText(T.err.kids)).toBeNull();
    matched({ householdStatus: 'pending_review', programs: [{ ...FIT.programs[1]!, enrolment: 'active' }] });
    await screen.findByText('Housing Support');
    expect(isOn('Housing Support', T.decision.waitlist)).toBe(true);
    expect(screen.getByRole('button', { name: T.decideFirst })).toBeTruthy();
  });

  it('someone without intake reads the page: every choice is off and it says who can give the permission', async () => {
    matched({ decidable: ['housing'] }, false);
    expect(await screen.findByText(T.viewOnly)).toBeTruthy();
    expect(isOn('Housing Support', T.decision.confirm)).toBe(false);
    expect(screen.queryByRole('button', { name: T.save })).toBeNull();
    expect(screen.queryByText(T.decidable)).toBeNull();
  });

  it('with nothing to answer it says so, never that program fit can no longer change; a denied application stays closed', async () => {
    approved([]);
    expect(await screen.findByText(T.nothingOpen)).toBeTruthy();
    expect(screen.queryByText(T.closed)).toBeNull();
    expect(screen.queryByRole('button', { name: T.save })).toBeNull();
    expect(screen.queryByRole('region', { name: T.yourDecisions })).toBeNull();
    matched({ householdStatus: 'denied' });
    expect(await screen.findByText(T.closed)).toBeTruthy();
    expect(screen.queryByText(T.locked)).toBeNull();
  });

  it('a program it waits for that asks for details takes Confirm, the fields and a working Save, and nothing else', async () => {
    const waiting = { ...FIT.programs[2]!, enrolment: 'waiting_list' as const, decision: { decision: 'waitlist' as const, reason: null, reasonText: null, extra: {}, childPersonIds: [] } };
    matched({ programs: [waiting, { ...FIT.programs[1]!, enrolment: 'waiting_list' }] });
    expect(await screen.findByText(T.detailsWaiting)).toBeTruthy();
    expect(screen.queryByText(T.detailsOnly)).toBeNull();
    expect(screen.queryByText(T.nothingOpen)).toBeNull();
    expect(screen.queryByText(T.locked)).toBeNull();
    expect(within(card('General Cash Assistance')).getByText(T.enrolment.waiting_list)).toBeTruthy();
    expect([isOn('General Cash Assistance', T.decision.confirm), isOn('General Cash Assistance', T.decision.waitlist), isOn('General Cash Assistance', T.decision.not_now)]).toEqual([true, false, false]);
    expect(within(card('Housing Support')).queryByRole('button')).toBeNull(); // nothing to fill in: enrolled under By program
    const saveButton = () => screen.getByRole('button', { name: T.save }) as HTMLButtonElement;
    expect(saveButton().disabled).toBe(true);
    pickIn('General Cash Assistance', T.decision.confirm);
    fireEvent.change(within(card('General Cash Assistance')).getByLabelText(T.cashPurpose), { target: { value: 'Rent' } });
    fireEvent.change(within(card('General Cash Assistance')).getByLabelText(T.cashAmount), { target: { value: '150' } });
    expect(saveButton().disabled).toBe(false);
    fireEvent.click(saveButton());
    await waitFor(() => expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ decisions: [{ programId: 'cash', decision: 'confirm', extra: { purpose: 'Rent', amount: '150' } }] }));
  });

  it('a program it waits for with no child to choose says it stays on the waiting list, never to deny a suggestion', async () => {
    matched({ programs: [{ ...FIT.programs[0]!, enrolment: 'waiting_list' }], orphanChildren: [] });
    await screen.findByText(T.detailsWaiting);
    pickIn('Orphan Sponsorship', T.decision.confirm);
    expect(screen.getByText(T.noKidsWaiting)).toBeTruthy();
    expect(screen.queryByText(T.noKidsSuggested)).toBeNull();
  });

  it('a family on the waiting list is told who can open its review again', async () => {
    matched({ householdStatus: 'waiting_list' });
    expect(await screen.findByText(T.waitingFamily)).toBeTruthy();
    expect(screen.queryByText(T.closed)).toBeNull();
  });

  it('says why a program with grey buttons cannot be answered, and only when there is one', async () => {
    matched({ decidable: ['housing'] });
    expect(await screen.findByText(T.locked)).toBeTruthy();
    matched({ decidable: ['housing', 'cash'], openSuggestions: ['orph'] }); // the last one waits in Needs review, and its card says so
    await screen.findByText('Housing Support');
    expect(screen.queryByText(T.locked)).toBeNull();
  });

  it('without a child to put forward it offers only what is possible: Not now here, or the approver in Needs review', async () => {
    matched({ decidable: ['orph'], orphanChildren: [] });
    await screen.findByText('Housing Support');
    pickIn('Orphan Sponsorship', T.decision.confirm);
    expect(screen.getByText(T.noKidsApproved)).toBeTruthy();
    matched({ openSuggestions: ['orph'], orphanChildren: [] });
    await screen.findByText('Housing Support');
    pickIn('Orphan Sponsorship', T.decision.confirm);
    expect(screen.getByText(T.noKidsSuggested)).toBeTruthy();
    expect(screen.queryByText(T.noKids)).toBeNull();
  });
});
