import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ar from '../../../../../packages/shared/src/i18n/ar.json';
import en from '../../../../../packages/shared/src/i18n/en.json';
import { createI18n } from '../../i18n';
import { Audit } from './Audit';

const GZ = '11111111-1111-4111-8111-111111111111';
const alert = (o: object = {}) => ({
  id: 'a1', countryId: GZ, person: { nameEn: 'Rana Saleh', nameAr: 'رنا صالح' }, aboutYou: false, signal: 'opens', count: 61, limit: 60, from: '2026-11-10T12:00:00.000Z', to: '2026-11-10T13:00:00.000Z',
  createdAt: '2026-11-10T12:30:00.000Z', reviewedAt: null, reviewedBy: null, note: null, ...o,
});
const detail = (o: object = {}) => ({ ...alert(o), events: [{ at: '2026-11-10T12:29:00.000Z', kind: 'open', refCode: 'TP-GZ-1', rows: null }, { at: '2026-11-10T12:20:00.000Z', kind: 'csv_families', refCode: null, rows: 12 }], more: false, opensKept: true, ...o });

function show(url: string, o: { permissions?: string[]; one?: object; lang?: 'en' | 'ar'; review?: { status: number; body: object } } = {}) {
  const posts: Array<{ path: string; body: unknown }> = [];
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    const path = String(input);
    if (init.method === 'POST') {
      posts.push({ path, body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify(o.review?.body ?? {}), { status: o.review?.status ?? 200 });
    }
    const body = path.startsWith('/api/me') ? { id: 'u', email: 'a@b.c', name_ar: null, name_en: 'A', locale: 'en', isSystemAdmin: true, countries: [{ countryId: GZ, code: 'GZ', roles: ['system_admin'], permissions: o.permissions ?? ['audit', 'users'] }] }
      : path.startsWith('/api/countries') ? { items: [{ id: GZ, code: 'GZ', nameAr: 'غزة', nameEn: 'Gaza', currency: 'ILS', phoneCode: '+970', timeZone: 'Asia/Gaza', settings: {}, lockedAt: null }], nextCursor: null }
        : path.startsWith('/api/alerts/') ? o.one ?? detail()
          : path.startsWith('/api/alerts') ? { items: [alert()], nextCursor: null } : { items: [], nextCursor: null };
    return new Response(JSON.stringify(body));
  }));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nextProvider i18n={createI18n(o.lang ?? 'en')}><MemoryRouter initialEntries={[url]}><Audit /></MemoryRouter></I18nextProvider>
    </QueryClientProvider>,
  );
  return posts;
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('misuse alerts', () => {
  it('are a tab for a System Admin only', async () => {
    show('/audit?tab=alerts', { permissions: ['audit'] });
    await waitFor(() => expect(screen.getByText(en.common.none)).toBeTruthy()); // the log
    expect(screen.queryByRole('tab')).toBeNull();
    cleanup();
    show('/audit');
    fireEvent.click(await screen.findByRole('tab', { name: en.audit.tabs.alerts }));
    expect(await screen.findByRole('cell', { name: /Rana Saleh opened 61 families between 10 Nov 2026, 14:00 and 10 Nov 2026, 15:00/ })).toBeTruthy();
    expect(screen.getByText('More than 60 in an hour')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: en.audit.alerts.open }));
    expect(await screen.findByText(/This can be normal, for example before a distribution\./)).toBeTruthy();
  });

  it('one alert shows what is behind it and is marked reviewed with a note', async () => {
    const posts = show('/audit?tab=alerts&alert=a1');
    const table = await screen.findByRole('table');
    expect(within(table).getByText('TP-GZ-1')).toBeTruthy();
    expect(within(table).getByText('12 families')).toBeTruthy();
    fireEvent.change(screen.getByLabelText(en.audit.alerts.note), { target: { value: 'Distribution day' } });
    fireEvent.click(screen.getByRole('button', { name: en.audit.alerts.review }));
    await waitFor(() => expect(posts).toEqual([{ path: '/api/alerts/a1/review', body: { note: 'Distribution day' } }]));
  });

  it('about you: no button, and who must review it; the API says the same', async () => {
    show('/audit?tab=alerts&alert=a1', { one: detail({ aboutYou: true }) });
    expect(await screen.findByText('This alert is about you. Another System Admin must review it.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: en.audit.alerts.review })).toBeNull();
    cleanup();
    show('/audit?tab=alerts&alert=a1', { review: { status: 403, body: { error: 'alert_about_you', params: {} } } });
    fireEvent.click(await screen.findByRole('button', { name: en.audit.alerts.review }));
    expect((await screen.findByRole('alert')).textContent).toBe(en.errors.alert_about_you);
  });

  it('a reviewed one names the reviewer; openings older than 90 days are said to be gone', async () => {
    show('/audit?tab=alerts&alert=a1', { one: detail({ reviewedAt: '2026-11-11T08:00:00.000Z', reviewedBy: { nameEn: 'Omar', nameAr: null }, note: 'Checked', events: [], opensKept: false }) });
    expect(await screen.findByText(/^Reviewed by Omar, 11 Nov 2026, 10:00/)).toBeTruthy();
    expect(screen.getByText('Checked')).toBeTruthy();
    expect(screen.getByText(/no longer kept/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: en.audit.alerts.review })).toBeNull();
  });

  it('reads in Arabic, for every signal', async () => {
    for (const signal of ['opens', 'exports', 'export_rows', 'ids', 'off_hours'] as const) {
      show('/audit?tab=alerts&alert=a1', { lang: 'ar', one: detail({ signal }) });
      const text = (await screen.findByText(new RegExp(ar.audit.alerts.normal))).textContent!;
      expect(text).toContain('رنا صالح');
      expect(text).toMatch(/: 61\./);
      cleanup();
    }
  });
});
