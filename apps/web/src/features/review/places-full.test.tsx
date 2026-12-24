import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { createI18n } from '../../i18n';
import { ApplicationPanel, type QueueItem } from './DecisionPanel';
import { SuggestionActions } from './KindPanels';

const GZ = '11111111-1111-4111-8111-111111111111';
const item = {
  id: 'r1', kind: 'application', status: 'open', household: { id: 'h1', refCode: null, status: 'pending_review', familyType: null, head: null, source: 'staff', people: 1 },
  missingDocuments: null, assignee: null, decider: null, person: null, zakat: null, assignedTo: null, createdAt: '2026-12-01T00:00:00Z', decidedAt: null, decidedBy: null, decision: null,
} as QueueItem;
const prog = (id: string, nameEn: string, slots: number | null) => ({ id, code: id, nameEn, nameAr: nameEn, active: true, countryIds: [GZ], settings: [{ countryId: GZ, frequency: 'monthly', amount: null, slots, startMonth: null, endMonth: null }] });

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const stub = () => vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    const path = new URL(input, 'http://localhost').pathname;
    if (path === '/api/programs') return new Response(JSON.stringify({ items: [prog('full', 'Orphans', 20), prog('room', 'Rent', 30), prog('open', 'Cash', null)], nextCursor: null }));
    if (path === '/api/programs/active-counts') return new Response(JSON.stringify({ counts: { full: 20, room: 29, open: 500 } }));
    if (path === '/api/review/r1/duplicates') return new Response(JSON.stringify({ items: [] }));
    return new Response('{}', { status: 404 });
  }));
const WARNING = 'Orphans has 20 places in this country and 20 families are already active. You can still approve; to change the places, ask a System Admin.';

it('approving into a program with no places left warns and still lets the approver go on', async () => {
  stub();
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nextProvider i18n={createI18n('en')}><MemoryRouter><ApplicationPanel item={item} countryId={GZ} mode="approve" onClose={() => {}} /></MemoryRouter></I18nextProvider>
    </QueryClientProvider>,
  );
  for (const name of ['Rent', 'Cash', 'Orphans']) fireEvent.click(await screen.findByLabelText(name));
  expect(await screen.findByText(WARNING)).toBeTruthy();
  expect(screen.queryByText(/^Rent has|^Cash has/)).toBeNull();
  // the committee meeting is what approving always needs; the warning adds nothing to it
  fireEvent.change(document.getElementById('mdate-r1')!, { target: { value: '2026-12-01' } });
  fireEvent.change(document.getElementById('mmethod-r1')!, { target: { value: 'in_person' } });
  expect((screen.getByRole('button', { name: 'Confirm approval' }) as HTMLButtonElement).disabled).toBe(false);
});

it('a suggested program with no places left warns beside its Approve button', async () => {
  stub();
  const suggestion = (id: string) => ({ ...item, id, kind: 'program_suggestion', program: { id, nameEn: id, nameAr: id, extras: null, ready: false } }) as QueueItem;
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nextProvider i18n={createI18n('en')}><MemoryRouter>{['full', 'room'].map((id) => <SuggestionActions key={id} item={suggestion(id)} countryId={GZ} canIntake onDeny={() => {}} />)}</MemoryRouter></I18nextProvider>
    </QueryClientProvider>,
  );
  expect(await screen.findByText(WARNING)).toBeTruthy();
  expect(screen.getAllByRole('status')).toHaveLength(1);
  expect(screen.getAllByRole('button', { name: 'Approve' }).every((x) => !(x as HTMLButtonElement).disabled)).toBe(true);
});
