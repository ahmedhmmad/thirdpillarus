import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import en from '../../../../../packages/shared/src/i18n/en.json';
import { adminMe } from '../../../e2e/helpers';
import { createI18n } from '../../i18n';
import { MessagesPage } from './MessagesPage';

const GZ = '11111111-1111-4111-8111-111111111111';
const admin = { ...adminMe, countries: [{ ...adminMe.countries[0]!, permissions: ['messages', 'messaging_settings'] }] };
const viewer = { ...adminMe, countries: [{ ...adminMe.countries[0]!, permissions: ['messages'] }] };
const T = en.messages.types;

type View = { purpose: string; enabled: boolean; timing: string; repeat?: string; templateMapped: boolean; byEmail?: boolean };
const base = (): View[] => [
  { purpose: 'invitation', enabled: true, timing: 'immediate', templateMapped: true },
  { purpose: 'application_received', enabled: true, timing: 'immediate', templateMapped: true },
  { purpose: 'approval_digital_id', enabled: true, timing: 'immediate', templateMapped: true },
  { purpose: 'distribution_reminder', enabled: false, timing: 'd2', repeat: 'none', templateMapped: true },
  { purpose: 'waiting_list', enabled: false, timing: 'immediate', templateMapped: false },
  { purpose: 'not_approved', enabled: false, timing: 'next_morning', templateMapped: true },
  { purpose: 'additional_document', enabled: false, timing: 'immediate', templateMapped: true },
];
let views: View[];
let calls: string[];
let puts: unknown[];

function setup(me = admin) {
  calls = [];
  puts = [];
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    const url = new URL(input, 'http://localhost');
    const method = init.method ?? 'GET';
    calls.push(`${method} ${url.pathname}${url.search}`);
    const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
    if (url.pathname === '/api/countries') return json({ items: [{ id: GZ, code: 'GZ', nameEn: 'Gaza', nameAr: 'غزة' }], nextCursor: null });
    if (url.pathname === '/api/messages') return json({ items: [], nextCursor: null });
    if (url.pathname === '/api/messages/summary') return json({ sent: 200, delivered: 188, failed: 9, whatsapp: 150, sms: 50, costMicros: 8_640_000, sentByPurpose: { application_received: 31 }, quietStart: '22:00', quietEnd: '06:30', paused: true, providers: { whatsapp: 'connected', sms: 'not_set' } });
    if (url.pathname === '/api/messaging/types' && method === 'PUT') {
      const body = JSON.parse(String(init.body));
      puts.push(body);
      views = views.map((v) => (v.purpose === body.purpose ? { ...v, enabled: body.enabled, timing: body.timing, ...(body.repeat ? { repeat: body.repeat } : {}) } : v));
      return json(views);
    }
    if (url.pathname === '/api/messaging/types') return json(views);
    return new Response('{}', { status: 404 });
  }));
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qc.setQueryData(['me'], me);
  render(<QueryClientProvider client={qc}><I18nextProvider i18n={createI18n('en')}><MemoryRouter><MessagesPage /></MemoryRouter></I18nextProvider></QueryClientProvider>);
}
const open = async () => { await screen.findByRole('switch', { name: T.names.invitation }); };
const rule = (name: string) => screen.getByRole('switch', { name }).closest('li')!;

beforeEach(() => { views = base(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('Message types panel', () => {
  it('is shown only to people who can change messaging settings', async () => {
    setup(viewer);
    await screen.findByText(en.messages.providers.title);
    expect(screen.queryByRole('switch')).toBeNull();
    expect(calls.some((c) => c.includes('/api/messaging/types'))).toBe(false);
  });

  it('a type with no template can be switched on when it goes by email, and says so', async () => {
    views = base().map((v) => (v.purpose === 'waiting_list' ? { ...v, byEmail: true } : v));
    setup();
    await open();
    const row = rule(T.names.waiting_list);
    expect(within(row).getByText(T.byEmail)).toBeTruthy();
    expect(within(row).queryByText(T.noTemplate)).toBeNull();
    fireEvent.click(within(row).getByRole('switch'));
    await waitFor(() => expect(puts).toMatchObject([{ purpose: 'waiting_list', enabled: true }]));
  });

  it('lists the seven types with the mockup names and triggers, asking the API for the working country', async () => {
    setup();
    await open();
    const names = [T.names.application_received, T.names.approval_digital_id, T.names.distribution_reminder, T.names.waiting_list, T.names.not_approved, T.names.additional_document, T.names.invitation];
    expect(screen.getAllByRole('switch').map((s) => s.getAttribute('aria-label'))).toEqual(names);
    for (const k of ['application_received', 'approval_digital_id', 'distribution_reminder', 'waiting_list', 'not_approved', 'additional_document'] as const) {
      expect(within(rule(T.names[k])).getByText(T.triggers[k])).toBeTruthy();
    }
    expect(calls).toContain(`GET /api/messaging/types?countryId=${GZ}`);
    expect(await within(rule(T.names.application_received)).findByText('31 sent this month')).toBeTruthy();
    expect(within(rule(T.names.waiting_list)).getByText('0 sent this month')).toBeTruthy();
  });

  it('shows the invitation as manual, with no timing select', async () => {
    setup();
    await open();
    const li = rule(T.names.invitation);
    expect(within(li).getByText(T.manual)).toBeTruthy();
    expect(within(li).queryByRole('combobox')).toBeNull();
  });

  it('gives the reminder a five-option timing select and the "also" select', async () => {
    setup();
    await open();
    const li = rule(T.names.distribution_reminder);
    const timing = within(li).getByLabelText(T.timingLabel) as HTMLSelectElement;
    expect([...timing.options].map((o) => o.textContent)).toEqual([T.timing.immediate, T.timing.d7, T.timing.d3, T.timing.d2, T.timing.d1]);
    const also = within(li).getByLabelText(T.repeatLabel) as HTMLSelectElement;
    expect([...also.options].map((o) => o.textContent)).toEqual([T.repeat.none, T.repeat.day, T.repeat.late]);
    expect(T.repeat.none).toBe('no other reminder');
    expect(T.repeat.day).toBe('again on the morning of the distribution');
    expect(T.repeat.late).toBe('again on the day, and every 3 days during late collection');
  });

  it('says a new timing applies to new schedules', async () => {
    setup();
    await open();
    expect(within(rule(T.names.distribution_reminder)).getByText(T.appliesToNew)).toBeTruthy();
    expect(T.appliesToNew).toBe('Applies to new schedules');
  });

  it('saves one change with a single PUT', async () => {
    setup();
    await open();
    fireEvent.change(within(rule(T.names.distribution_reminder)).getByLabelText(T.timingLabel), { target: { value: 'd3' } });
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]).toEqual({ countryId: GZ, purpose: 'distribution_reminder', enabled: false, timing: 'd3', repeat: 'none' });
    fireEvent.click(screen.getByRole('switch', { name: T.names.not_approved }));
    await waitFor(() => expect(puts).toHaveLength(2));
    expect(puts[1]).toEqual({ countryId: GZ, purpose: 'not_approved', enabled: true, timing: 'next_morning' });
  });

  it('disables the switch of a type with no approved template and says what to do', async () => {
    setup();
    await open();
    const li = rule(T.names.waiting_list);
    expect((within(li).getByRole('switch') as HTMLButtonElement).disabled).toBe(true);
    expect(within(li).getByText(T.noTemplate)).toBeTruthy();
    expect(T.noTemplate).toBe('No approved template is mapped, so this cannot be switched on. A System Admin can map one in Admin & settings → Messaging.');
  });

  it('makes one API call for each part of the page: the country, the figures, the types and the list', async () => {
    setup();
    await open();
    await waitFor(() => expect(calls.filter((c) => c.startsWith('GET /api/messages')).length).toBeGreaterThan(0));
    expect(calls.length).toBeLessThanOrEqual(4);
  });
});
