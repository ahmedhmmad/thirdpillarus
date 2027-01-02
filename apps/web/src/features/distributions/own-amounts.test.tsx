import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createI18n } from '../../i18n';
import type { DistView, FundingSummaryData, RecipientData } from './detail-model';
import { FundingTable } from './FundingTable';
import { RecipientRow } from './RecipientRow';

const egp = (amount: string) => ({ amount, currency: 'EGP' as const });
const dist = (o: Partial<DistView> = {}) => ({
  id: 'd1', status: 'pending', programId: 'p1', unit: 'household', fundRule: 'zakat_and_sadaqah', fundingSource: 'pool', currency: 'EGP', recipientsTotal: 3, recipientsCollected: 0,
  items: [{ id: 'i1', kind: 'cash', money: egp('100.00'), item: null, quantity: null }], stations: [], listedValue: egp('350.00'), givenValue: egp('0.00'), ownAmounts: true, ...o,
}) as DistView;
const row = (o: Partial<RecipientData> = {}) => ({
  id: 'r1', householdId: 'h1', householdRef: 'TP-EG-1', personId: null, name: 'Mona Khalil', size: 4, status: 'waiting', stationId: 's', stationName: 'S', via: 'listed', fund: 'zakat', amount: null,
  heldBalance: null, collectors: [], collection: null, deniedReason: null, ...o,
}) as RecipientData;
const PROGRAMS = { items: [{ id: 'p1', aidKind: 'cash', settings: [{ countryId: 'c1', pay: { currency: 'EGP', choices: ['100.00', '125.00'], rateDate: null, rateMissing: false } }] }] };
const SUMMARY = { runNo: 0, stored: false, funders: [
  { fundingId: 'f1', partnerId: 'm1', name: 'Masjid', budget: null, familiesLimit: 2, fund: 'sadaqah', covered: egp('200.00'), families: 2, unspent: null },
  { fundingId: 'f0', partnerId: null, name: null, budget: null, familiesLimit: null, fund: null, covered: egp('150.00'), families: 1, unspent: null },
] } as FundingSummaryData;

const show = (el: JSX.Element) => {
  const calls: { method: string; path: string; body: unknown }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (path: string, init: RequestInit = {}) => {
    const url = new URL(path, 'http://localhost').pathname;
    if ((init.method ?? 'GET') !== 'GET') { calls.push({ method: init.method!, path: url, body: JSON.parse(String(init.body)) }); return new Response('{}'); }
    return new Response(JSON.stringify(url === '/api/programs' ? PROGRAMS : { items: [] }));
  }));
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><I18nextProvider i18n={createI18n('en')}><MemoryRouter>{el}</MemoryRouter></I18nextProvider></QueryClientProvider>);
  return calls;
};
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const perms = { collecting: false, afterMainDay: false, canReverse: false };
const recipient = (d: DistView, r: RecipientData) => show(<RecipientRow row={r} dist={d} countryId="c1" lang="en" tz="UTC" perms={perms} onChanged={() => {}} />);

describe('the cash of one family', () => {
  it('is picked from the program’s amounts, or typed, while the distribution is pending', async () => {
    const calls = recipient(dist(), row());
    fireEvent.click(screen.getByRole('button', { name: 'Change amount · Mona Khalil' }));
    const pick = screen.getByLabelText('Cash for Mona Khalil');
    await screen.findByRole('option', { name: /125/ });
    fireEvent.change(pick, { target: { value: 'other' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save amount' }));
    expect(screen.getByText('Enter a number greater than zero.')).toBeTruthy();
    expect(calls).toEqual([]);
    fireEvent.change(screen.getByLabelText('Another amount for Mona Khalil'), { target: { value: '٩٠' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save amount' }));
    await waitFor(() => expect(calls).toEqual([{ method: 'PUT', path: '/api/distributions/d1/recipients/r1/amount', body: { amount: '90' } }]));
  });

  it('is shown but cannot change once scheduled', () => {
    recipient(dist({ status: 'scheduled' }), row({ amount: '125.00' }));
    expect(screen.getByText(/^Cash:/).textContent).toContain('125');
    expect(screen.queryByRole('button', { name: /Change amount/ })).toBeNull();
  });
});

describe('a partner’s share', () => {
  it('is a number of families or an amount, and totals count each family’s own cash', async () => {
    const calls = show(<FundingTable dist={dist()} summary={SUMMARY} countryId="c1" lang="en" onSaved={() => {}} />);
    expect(screen.getByText(/some have their own amount/).textContent).toContain('350');
    const families = screen.getByLabelText('Number of families for Masjid') as HTMLInputElement;
    expect(families.value).toBe('2');
    fireEvent.change(families, { target: { value: '0' } });
    expect(screen.getByRole('alert').textContent).toMatch(/Enter the share of Masjid/);
    expect((screen.getByRole('button', { name: 'Save funding' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(families, { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save funding' }));
    await waitFor(() => expect(calls[0]!.body).toEqual({ rows: [{ partnerId: 'm1', families: 3, fund: 'sadaqah' }] }));
  });
});
