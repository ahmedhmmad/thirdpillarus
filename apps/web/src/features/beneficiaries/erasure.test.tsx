import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import en from '../../../../../packages/shared/src/i18n/en.json';
import { createI18n } from '../../i18n';
import { Household } from './Household';

const GZ = '11111111-1111-4111-8111-111111111111';
const HH = 'a1111111-1111-4111-8111-111111111111';
const E = en.erasure;
const WAITING = { id: 'e1', status: 'waiting', requestedAt: '2026-12-25T08:00:00.000Z', requestedBy: { nameEn: 'Amal', nameAr: null }, runAfter: '2027-01-01T08:00:00.000Z', blockers: [], erasedAt: null };

let posts: Array<{ path: string; body: unknown }>;
let permissions: string[];
let erasure: object | null;
let answer: () => Response;
beforeEach(() => {
  posts = [];
  permissions = ['records', 'records_edit', 'approve_applications'];
  erasure = null;
  answer = () => { erasure = WAITING; return new Response(JSON.stringify(WAITING), { status: 201 }); };
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    const { pathname } = new URL(input, 'http://localhost');
    if (init.method === 'POST') {
      posts.push({ path: pathname, body: init.body ? JSON.parse(init.body as string) : null });
      return answer();
    }
    if (pathname === '/api/me') return new Response(JSON.stringify({ id: 'u1', email: 'a@b.c', name_ar: null, name_en: 'Amal', locale: 'en', isSystemAdmin: false, countries: [{ countryId: GZ, code: 'GZ', roles: ['country_manager'], permissions }] }));
    if (pathname === `/api/households/${HH}`) {
      return new Response(JSON.stringify({ id: HH, refCode: 'GZ-00123', status: 'active', familyType: null, intakeSource: 'staff', approvedAt: null, createdAt: '2026-12-01T08:00:00.000Z', erasure, members: [], links: [], notes: [], documents: [] }));
    }
    return new Response('{}', { status: 404 });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const mount = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <I18nextProvider i18n={createI18n('en')}>
      <MemoryRouter initialEntries={[`/beneficiaries/${HH}`]}><Routes><Route path="/beneficiaries/:id" element={<Household />} /></Routes></MemoryRouter>
    </I18nextProvider>
  </QueryClientProvider>,
);
const fill = async (code: string) => {
  fireEvent.click(await screen.findByRole('button', { name: E.start }));
  fireEvent.change(screen.getByLabelText(en.common.reason, { selector: '#er-reason' }), { target: { value: 'request' } });
  fireEvent.change(screen.getByLabelText(E.typeCode), { target: { value: code } });
  fireEvent.click(screen.getByRole('button', { name: E.submit }));
};

describe('deleting a family\'s personal data, on its page', () => {
  it('the Country Manager types the code; then the page shows the date and the way back', async () => {
    mount();
    await fill('gz-00123');
    expect(await screen.findByText(E.waitingTitle)).toBeTruthy();
    expect(posts).toEqual([{ path: `/api/households/${HH}/erasure`, body: { reason: 'request', refCode: 'gz-00123' } }]);
    expect(screen.queryByText(E.title)).toBeNull();
    answer = () => { erasure = null; return new Response('{"ok":true}'); };
    fireEvent.click(screen.getByRole('button', { name: E.cancel }));
    await waitFor(() => expect(screen.queryByText(E.waitingTitle)).toBeNull());
    expect(posts[1]!.path).toBe('/api/erasures/e1/cancel');
  });

  it('a wrong code sends nothing', async () => {
    mount();
    await fill('GZ-00124');
    expect(await screen.findByText(E.err.refMismatch)).toBeTruthy();
    expect(posts).toEqual([]);
  });

  it('says each thing that must be settled, and who settles it', async () => {
    answer = () => new Response(JSON.stringify({ error: 'erasure_blocked', params: { blockers: [{ code: 'held_balance', clearsOn: null }, { code: 'recent_distribution', clearsOn: '2027-01-08' }] } }), { status: 422 });
    mount();
    await fill('GZ-00123');
    expect(await screen.findByText(E.blockers.held_balance)).toBeTruthy();
    expect(screen.getByText(/possible from .*2027/)).toBeTruthy();
  });

  it.each([[['records', 'records_edit']], [['records', 'approve_applications']]])('is not offered to %j, who still sees that it is coming and whom to ask', async (p) => {
    permissions = p;
    erasure = WAITING;
    mount();
    expect(await screen.findByText(E.whoCancels)).toBeTruthy();
    expect(screen.queryByRole('button', { name: E.cancel })).toBeNull();
    expect(screen.queryByText(E.title)).toBeNull();
  });

  it('after the deletion only the aid history is left', async () => {
    erasure = { ...WAITING, status: 'done', erasedAt: '2027-01-02T22:00:00.000Z' };
    mount();
    expect(await screen.findByText(/was deleted on/)).toBeTruthy();
    expect(screen.getAllByRole('tab').map((t) => t.id)).toEqual(['tab-history']);
    expect(screen.queryByText(E.title)).toBeNull();
  });
});
