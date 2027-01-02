import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createI18n } from '../../i18n';
import { NewDistribution } from './DistributionForm';

const EG = '22222222-2222-4222-8222-222222222222';
const usd = (amount: string) => ({ amount, currency: 'USD' });
const settings = (o: object) => ({ countryId: EG, frequency: 'one_time', slots: null, startMonth: null, endMonth: null, amount: null, amountOptions: [], fundRule: 'zakat_and_sadaqah', payLocal: true, ...o });
const program = (id: string, nameEn: string, s: object) => ({ id, code: id, nameEn, nameAr: nameEn, active: true, aidKind: 'cash', aidUnit: 'household', countryIds: [EG], settings: [settings(s)] });
const PROGRAMS = { items: [
  program('p1', 'General Cash', { amountOptions: [usd('100.00'), usd('125.00')], pay: { currency: 'EGP', choices: ['4950.00', '6188.00'], rateDate: '2026-12-30', rateMissing: false } }),
  program('p2', 'Sponsorship', { frequency: 'monthly_or_quarterly', amount: usd('50.00'), pay: { currency: 'EGP', choices: [], rateDate: null, rateMissing: true } }),
], nextCursor: null };
const ME = { id: 'u', email: 'x@example.org', nameEn: 'X', nameAr: null, preferredLang: 'en', countries: [{ countryId: EG, code: 'EG', roles: ['country_manager'], permissions: ['distributions', 'distributions_create', 'distributions_manage', 'beneficiaries'] }] };
const COUNTRIES = { items: [{ id: EG, code: 'EG', nameEn: 'Egypt', nameAr: 'مصر', currency: 'EGP', phoneCode: '+20', timeZone: 'Africa/Cairo', settings: {}, lockedAt: null }], nextCursor: null };
const FAMILIES = { items: [{ id: 'h1', refCode: 'TP-EG-1', status: 'active', head: { nameEn: 'Mona Khalil', nameAr: null }, dependents: 3, zakat: 'eligible' }], nextCursor: null };

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    const path = new URL(input, 'http://localhost').pathname;
    const body = path === '/api/me' ? ME : path === '/api/countries' ? COUNTRIES : path === '/api/programs' ? PROGRAMS : path === '/api/households' ? FAMILIES : path.includes('staff') ? [] : { items: [], nextCursor: null };
    return new Response(JSON.stringify(body));
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const open = async (p = 'p1') => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(['me'], ME);
  render(<QueryClientProvider client={client}><I18nextProvider i18n={createI18n('en')}><MemoryRouter initialEntries={[`/distributions/new?program=${p}`]}><NewDistribution /></MemoryRouter></I18nextProvider></QueryClientProvider>);
  await screen.findByRole('radiogroup', { name: 'Currency' });
};
const amount = () => document.getElementById('dl-amount-cash') as HTMLInputElement;
const to = (c: string) => fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Currency' })).getByRole('radio', { name: new RegExp(c) }));
const addMona = async () => {
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search households to add' }), { target: { value: 'Mona' } });
  fireEvent.click(await screen.findByRole('button', { name: 'Add · Mona Khalil' }));
  return screen.getByLabelText('Cash for Mona Khalil') as HTMLSelectElement;
};

describe('switching the currency of a new distribution', () => {
  it('a program amount becomes the program’s amount in the other currency, and back', async () => {
    await open();
    expect(amount().value).toBe('4950.00');
    to('USD');
    expect(amount().value).toBe('100.00');
    expect(within(screen.getByRole('group', { name: 'Amounts of this program' })).getAllByRole('button').map((b) => b.textContent)).toEqual([expect.stringContaining('100'), expect.stringContaining('125')]);
    to('EGP');
    expect(amount().value).toBe('4950.00');
  });

  it('an amount staff typed is emptied, never kept as a number of the other currency', async () => {
    await open();
    fireEvent.change(amount(), { target: { value: '5000' } });
    to('USD');
    expect(amount().value).toBe('');
    fireEvent.change(amount(), { target: { value: '90' } });
    to('USD'); // the same currency again changes nothing
    expect(amount().value).toBe('90');
  });

  it('a family’s own amount follows the same rule, and what will be saved is what is shown', async () => {
    await open();
    const pick = await addMona();
    fireEvent.change(pick, { target: { value: '6188.00' } });
    to('USD');
    expect((screen.getByLabelText('Cash for Mona Khalil') as HTMLSelectElement).value).toBe('125.00');
    fireEvent.change(screen.getByLabelText('Cash for Mona Khalil'), { target: { value: 'other' } });
    fireEvent.change(screen.getByLabelText('Another amount for Mona Khalil'), { target: { value: '80' } });
    to('EGP');
    expect((screen.getByLabelText('Cash for Mona Khalil') as HTMLSelectElement).value).toBe('other');
    expect((screen.getByLabelText('Another amount for Mona Khalil') as HTMLInputElement).value).toBe('');
  });

  it('a family’s own amount that the next program does not offer shows as another amount', async () => {
    await open();
    fireEvent.change(await addMona(), { target: { value: '6188.00' } });
    fireEvent.change(screen.getByLabelText(/^Program/), { target: { value: 'p2' } });
    await waitFor(() => expect((screen.getByLabelText('Another amount for Mona Khalil') as HTMLInputElement).value).toBe('6188.00'));
  });

  it('a missing rate is said only for the currency that needs it', async () => {
    await open('p2');
    expect(screen.getByText(/There is no confirmed EGP rate/)).toBeTruthy();
    to('USD');
    expect(screen.queryByText(/There is no confirmed EGP rate/)).toBeNull();
    expect(within(screen.getByRole('group', { name: 'Amounts of this program' })).getAllByRole('button')).toHaveLength(2); // a month, or three together
  });
});
