import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ar from '../../../../../packages/shared/src/i18n/ar.json';
import en from '../../../../../packages/shared/src/i18n/en.json';
import { ApiError } from '../../api/client';
import { createI18n } from '../../i18n';
import { errorKey } from './errors';
import { OutsideAid } from './OutsideAid';

const HH = 'a1111111-1111-4111-8111-111111111111';
const GZ = '11111111-1111-4111-8111-111111111111';
let items: Array<Record<string, unknown>>;
let posts: Array<{ path: string; body: Record<string, unknown>; headers: Headers }>;

beforeEach(() => {
  items = [{ id: 'e1', organisation: 'Red Crescent', aidType: 'Food parcel', amount: '150.50', currency: 'USD', fromDate: '2026-01-10', toDate: null, note: null, createdAt: '2026-01-10T08:00:00.000Z' }];
  posts = [];
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    const url = new URL(input, 'http://localhost');
    if ((init.method ?? 'GET') === 'POST') {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      posts.push({ path: url.pathname, body, headers: new Headers(init.headers) });
      items = [...items, { id: 'e2', note: null, toDate: null, amount: null, currency: null, createdAt: '2026-02-01T08:00:00.000Z', ...body }];
      return new Response(JSON.stringify(items[items.length - 1]), { status: 201 });
    }
    return new Response(JSON.stringify({ items }), { status: 200 });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const mount = (lang: 'en' | 'ar', canEdit = true) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <I18nextProvider i18n={createI18n(lang)}><OutsideAid householdId={HH} countryId={GZ} currency="USD" canEdit={canEdit} lang={lang} /></I18nextProvider>
  </QueryClientProvider>,
);

describe('outside aid on the profile', () => {
  it('lists entries and adds one', async () => {
    mount('en');
    expect(await screen.findByText('Red Crescent')).toBeTruthy();
    expect(screen.getByText('150.50 USD')).toBeTruthy();
    fireEvent.change(screen.getByLabelText(en.outsideAid.organisation, { selector: 'input' }), { target: { value: 'UNRWA' } });
    fireEvent.change(screen.getByLabelText(en.outsideAid.aidType), { target: { value: 'cash' } });
    fireEvent.change(screen.getByLabelText(en.outsideAid.fromDate), { target: { value: '2026-02-01' } });
    fireEvent.click(screen.getByRole('button', { name: en.outsideAid.save }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]!.path).toBe(`/api/households/${HH}/outside-aid`);
    expect(posts[0]!.headers.get('x-country-id')).toBe(GZ);
    expect(posts[0]!.body).toMatchObject({ organisation: 'UNRWA', aidType: 'cash', fromDate: '2026-02-01', amount: null, currency: null });
    expect(await screen.findByText('UNRWA')).toBeTruthy();
  });

  it('shows what the registration form said: the type in words, how often, and who it was for', async () => {
    items = [{ ...items[0]!, id: 'e2', aidType: 'cash', frequency: 'monthly', givenToName: { ar: null, en: 'Huda Nassar' } }];
    mount('en');
    expect(await screen.findByText(/^Cash.* · Huda Nassar$/)).toBeTruthy();
    expect(screen.getByText(/^150\.50 USD · .*[Mm]onth/)).toBeTruthy();
  });

  it('an end date before the start date is refused on screen and nothing is sent', async () => {
    mount('en');
    await screen.findByText('Red Crescent');
    fireEvent.change(screen.getByLabelText(en.outsideAid.organisation, { selector: 'input' }), { target: { value: 'X' } });
    fireEvent.change(screen.getByLabelText(en.outsideAid.aidType), { target: { value: 'other' } });
    fireEvent.change(screen.getByLabelText(en.outsideAid.fromDate), { target: { value: '2026-02-01' } });
    fireEvent.change(screen.getByLabelText(en.outsideAid.toDateOptional), { target: { value: '2026-01-01' } });
    fireEvent.click(screen.getByRole('button', { name: en.outsideAid.save }));
    expect(await screen.findByText(en.outsideAid.err.dates)).toBeTruthy();
    expect(posts).toHaveLength(0);
  });

  it('read-only staff see the list but no form; the API date code maps to a message in both languages', async () => {
    mount('ar', false);
    expect(await screen.findByText('Red Crescent')).toBeTruthy();
    expect(screen.queryByRole('button', { name: ar.outsideAid.save })).toBeNull();
    const k = errorKey(new ApiError(400, { error: 'outside_aid_dates' }));
    expect(k).toBe('outsideAid.err.dates');
    expect(en.outsideAid.err.dates).not.toBe(ar.outsideAid.err.dates);
  });
});
