import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createI18n } from '../i18n';
import { NotificationBell } from './NotificationBell';

const GZ = '11111111-1111-4111-8111-111111111111';
const note = (id: string, kind: string, payload: object) => ({ id, countryId: GZ, kind, payload, readAt: null, createdAt: '2026-12-29T03:30:00Z' });
const NOTES = [
  note('n1', 'schedule_created', { programId: 'p1', distributionId: 'd1', date: '2027-01-05', count: 12, leftOut: 2, programName: 'Orphans' }),
  note('n2', 'schedule_blocked', { programId: 'p1', date: '2027-01-05', reason: 'location_closed', programName: 'Orphans' }),
  note('n3', 'staff_account_created', { actorName: 'Rana', staffName: 'Omar' }),
  note('n4', 'misuse_alert', { actorName: 'Rana', signal: 'opens', count: 61, alertId: 'al1' }),
];
const open = async (permissions: string[], lang: 'en' | 'ar' = 'en') => {
  vi.stubGlobal('fetch', vi.fn(async (input: string) => new Response(JSON.stringify(
    input.startsWith('/api/me') ? { id: 'u', email: 'a@b.c', name_ar: null, name_en: 'A', locale: lang, isSystemAdmin: false, countries: [{ countryId: GZ, code: 'GZ', roles: [], permissions }] } : { items: NOTES, unread: 2 },
  ))));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nextProvider i18n={createI18n(lang)}><MemoryRouter><NotificationBell /></MemoryRouter></I18nextProvider>
    </QueryClientProvider>,
  );
  await screen.findByTestId('bell-count');
  fireEvent.click(screen.getByTestId('bell'));
};
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('schedule notices', () => {
  it('names the distribution made, how many families, and links to it', async () => {
    await open([]);
    const link = screen.getByRole('link', { name: 'The schedule created a distribution of Orphans for 05 Jan 2027: 12 families added. 2 enrolled families were left out fully or partly: check zakat status, dates of birth and children now 18.' });
    expect(link.getAttribute('href')).toBe(`/distributions/d1?country=${GZ}`);
  });
  it('a blocked one says why and who can fix it; only a System Admin gets the link', async () => {
    await open([]);
    const text = 'The distribution of Orphans for 05 Jan 2027 was not created: its location is closed. A System Admin can choose another in Program settings.';
    expect(screen.getByRole('button', { name: text })).toBeTruthy();
    cleanup();
    await open(['programs']);
    expect((await screen.findByRole('link', { name: text })).getAttribute('href')).toBe(`/program-settings?country=${GZ}&program=p1`);
  });
  it('reads in Arabic', async () => {
    await open([], 'ar');
    expect(screen.getByRole('link', { name: /أنشأ الجدول توزيعًا لبرنامج Orphans/ }).textContent).toContain('أُضيفت 12 أسرة');
  });
});

describe('a new account made by a Country Manager', () => {
  it('names who made it and for whom, and leads to the users', async () => {
    await open(['users']);
    expect((await screen.findByRole('link', { name: 'Rana created an account for Omar' })).getAttribute('href')).toBe('/users');
    cleanup();
    await open(['users'], 'ar');
    expect(await screen.findByRole('link', { name: 'أُنشئ حساب جديد باسم Omar من قِبل Rana' })).toBeTruthy();
  });
  it('is no link for someone who can no longer open the users', async () => {
    await open([]);
    expect(screen.getByRole('button', { name: 'Rana created an account for Omar' })).toBeTruthy();
  });
});

describe('a misuse alert', () => {
  it('has its own text and opens the alert', async () => {
    await open(['users']);
    expect((await screen.findByRole('link', { name: 'Unusual activity by Rana. Open the alert to check it.' })).getAttribute('href')).toBe('/audit?tab=alerts&alert=al1');
    cleanup();
    await open(['users'], 'ar');
    expect(await screen.findByRole('link', { name: /نشاط غير معتاد من حساب Rana/ })).toBeTruthy();
  });
});
