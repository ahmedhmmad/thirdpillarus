import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import en from '../../../../../packages/shared/src/i18n/en.json';
import { createI18n } from '../../i18n';
import type { CountryRow } from '../../api/hooks';
import { CountryMessagingSettings } from './CountryMessagingSettings';

const R = en.countries.reach;
const country = (settings: Record<string, unknown> = {}): CountryRow => ({ id: 'c1', code: 'GZ', nameAr: 'غزة', nameEn: 'Gaza', currency: 'ILS', phoneCode: '+970', timeZone: 'Asia/Gaza', settings, lockedAt: null });

let patches: Array<{ path: string; body: { settings: Record<string, unknown>; reason?: string } }>;
let reply: { status: number; body: unknown };

function setup(c: CountryRow = country()) {
  patches = [];
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    if (init.method === 'PATCH') patches.push({ path: String(input), body: JSON.parse(String(init.body)) });
    return new Response(JSON.stringify(reply.body), { status: reply.status });
  }));
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={qc}><I18nextProvider i18n={createI18n('en')}><CountryMessagingSettings country={c} /></I18nextProvider></QueryClientProvider>);
}
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const save = () => { fireEvent.click(screen.getByRole('button', { name: R.save })); };

beforeEach(() => { reply = { status: 200, body: { notices: [] } }; });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('Country settings: Messaging & public', () => {
  it('shows the country\'s values, or the defaults for a key it does not have', () => {
    setup(country({ quietStart: '22:00', helpline: '+970 59 000 0000' }));
    expect((screen.getByLabelText(R.quietStart) as HTMLInputElement).value).toBe('22:00');
    expect((screen.getByLabelText(R.quietEnd) as HTMLInputElement).value).toBe('07:00');
    expect((screen.getByLabelText(R.helpline) as HTMLInputElement).value).toBe('+970 59 000 0000');
    expect((screen.getByLabelText(R.messagingPaused) as HTMLInputElement).checked).toBe(false); // not paused unless paused: the global switch is the kill switch
    expect((screen.getByLabelText(R.spouseCards) as HTMLInputElement).checked).toBe(false);
  });

  it('saves without asking for a reason', async () => {
    setup();
    save();
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]!.body.reason).toBeUndefined();
    expect(screen.queryByLabelText(en.common.reason)).toBeNull();
  });

  it('saving a quiet hour end before the start (overnight) sends it and says saved', async () => {
    setup();
    type(R.quietStart, '22:00');
    type(R.quietEnd, '06:00');
    save();
    await waitFor(() => expect(screen.getByText(R.saved)).toBeTruthy());
    expect(patches[0]!.path).toBe('/api/countries/c1/settings');
    expect(patches[0]!.body.settings).toMatchObject({ quietStart: '22:00', quietEnd: '06:00', messagingPaused: false, monthlyBudgetUsd: null, warnPercent: 80, hourlyCap: 200, helpline: '' });
  });

  it('equal quiet hours come back refused in words that say why and who can act', async () => {
    reply = { status: 422, body: { error: 'quiet_hours_invalid', message: 'x', params: {} } };
    setup();
    type(R.quietStart, '08:00');
    type(R.quietEnd, '08:00');
    save();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(en.errors.quiet_hours_invalid);
    expect(alert.textContent).toMatch(/same time/);
    expect(alert.textContent).toMatch(/System Admin/);
  });

  it('a budget below this month\'s spend is saved and the warning is shown with both amounts', async () => {
    reply = { status: 200, body: { notices: [{ code: 'budget_below_spent', params: { spentUsd: 6, budgetUsd: 4 } }] } };
    setup();
    type(R.monthlyBudgetUsd, '4');
    save();
    await waitFor(() => expect(screen.getByText(R.saved)).toBeTruthy());
    expect(patches[0]!.body.settings.monthlyBudgetUsd).toBe(4);
    expect(screen.getByText(/\$4\b.*\$6\b/).textContent).toMatch(/saved/);
  });

  it('turning spouse cards on says existing households get no card until their ID is reissued', async () => {
    reply = { status: 200, body: { notices: [{ code: 'spouse_cards_not_retroactive', params: {} }] } };
    setup();
    fireEvent.click(screen.getByLabelText(R.spouseCards));
    save();
    await waitFor(() => expect(screen.getByText(/already approved do not get a spouse card yet/)).toBeTruthy());
    expect(patches[0]!.body.settings.spouseCards).toBe(true);
    expect(screen.getByText(/reissue their digital ID/)).toBeTruthy();
  });

  it('email to families: the wording starts not approved; the switch and the footer details are saved trimmed', async () => {
    setup();
    const approved = screen.getByLabelText(R.familyEmailWordingApproved) as HTMLInputElement;
    expect(approved.checked).toBe(false);
    fireEvent.click(approved);
    type(R.postalAddress, ' 12 Nile St, Cairo ');
    type(R.contactEmail, 'office@example.org');
    type(R.privacyUrl, 'https://example.org/privacy');
    save();
    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]!.body.settings).toMatchObject({ familyEmailWordingApproved: true, postalAddress: '12 Nile St, Cairo', contactEmail: 'office@example.org', privacyUrl: 'https://example.org/privacy', termsUrl: '' });
  });

  it('an empty budget is sent as no limit, and the ID display toggles are sent', async () => {
    setup();
    fireEvent.click(screen.getByLabelText(R.idShow.photo));
    save();
    await waitFor(() => expect(screen.getByText(R.saved)).toBeTruthy());
    expect(patches[0]!.body.settings).toMatchObject({ monthlyBudgetUsd: null, idDisplay: { photo: true, coveredMembers: true } });
  });
});
