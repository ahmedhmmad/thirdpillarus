import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ar from '../../../../../packages/shared/src/i18n/ar.json';
import en from '../../../../../packages/shared/src/i18n/en.json';
import { createI18n } from '../../i18n';
import { Household } from './Household';

const GZ = '11111111-1111-4111-8111-111111111111';
const HH = 'a1111111-1111-4111-8111-111111111111';
const W = en.review.waitingFamily;

let posts: Array<{ path: string; headers: Headers }>;
let permissions: string[];
let status: string;
let answer: () => Response;
beforeEach(() => {
  posts = [];
  permissions = ['records', 'approve_applications'];
  status = 'waiting_list';
  answer = () => new Response(JSON.stringify({ id: 'n1', status: 'open', household: { id: HH, status: 'pending_review' } }), { status: 201 });
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    const { pathname } = new URL(input, 'http://localhost');
    if (init.method === 'POST') {
      posts.push({ path: pathname, headers: new Headers(init.headers) });
      return answer();
    }
    if (pathname === '/api/me') return new Response(JSON.stringify({ id: 'u1', email: 'a@b.c', name_ar: null, name_en: 'Amal', locale: 'en', isSystemAdmin: false, countries: [{ countryId: GZ, code: 'GZ', roles: ['country_manager'], permissions }] }));
    if (pathname === `/api/households/${HH}`) {
      return new Response(JSON.stringify({ id: HH, refCode: null, status, familyType: null, intakeSource: 'staff', approvedAt: null, createdAt: '2026-12-01T08:00:00.000Z', members: [], links: [], notes: [], documents: [] }));
    }
    return new Response('{}', { status: 404 });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function Where() {
  const l = useLocation();
  return <p data-testid="where">{l.pathname + l.search}</p>;
}
const mount = (lang: 'en' | 'ar' = 'en') => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <I18nextProvider i18n={createI18n(lang)}>
      <MemoryRouter initialEntries={[`/beneficiaries/${HH}`]}><Routes><Route path="/beneficiaries/:id" element={<Household />} /><Route path="/review" element={<Where />} /></Routes></MemoryRouter>
    </I18nextProvider>
  </QueryClientProvider>,
);

describe('a family on the waiting list, on its profile', () => {
  it('an approver reviews it again: one post, then Needs review of the family\'s country', async () => {
    mount();
    expect(await screen.findByText(W.text)).toBeTruthy();
    expect(screen.getByText(W.help)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: W.again }));
    expect((await screen.findByTestId('where')).textContent).toBe(`/review?kind=application&country=${GZ}`);
    expect(posts.map((p) => p.path)).toEqual([`/api/households/${HH}/application/reopen`]);
    expect(posts[0]!.headers.get('x-country-id')).toBe(GZ);
    expect(posts[0]!.headers.get('Idempotency-Key')).toBeTruthy();
  });

  it('a reader sees only the text', async () => {
    permissions = ['records'];
    mount();
    expect(await screen.findByText(W.text)).toBeTruthy();
    expect(screen.queryByText(W.help)).toBeNull();
    expect(screen.queryByRole('button', { name: W.again })).toBeNull();
  });

  it('an active family shows neither', async () => {
    status = 'active';
    mount();
    await screen.findByText(en.beneficiaries.statuses.active);
    expect(screen.queryByText(W.text)).toBeNull();
    expect(screen.queryByRole('button', { name: W.again })).toBeNull();
  });

  it('under review again: whoever may read or change the answers can open Program fit; on the waiting list there is no link', async () => {
    status = 'pending_review';
    permissions = ['records', 'intake'];
    mount();
    expect((await screen.findByRole('link', { name: en.programBacklog.fit })).getAttribute('href')).toBe(`/intake/program-fit/${HH}?country=${GZ}`);
    cleanup();
    permissions = ['records'];
    mount('ar');
    expect(await screen.findByRole('link', { name: ar.programBacklog.fit })).toBeTruthy();
    cleanup();
    status = 'waiting_list';
    mount();
    await screen.findByText(W.text);
    expect(screen.queryByRole('link', { name: en.programBacklog.fit })).toBeNull();
  });

  it('an approved family keeps the way to Program fit', async () => {
    status = 'active';
    permissions = ['records'];
    mount();
    expect((await screen.findByRole('link', { name: en.programBacklog.fit })).getAttribute('href')).toBe(`/intake/program-fit/${HH}?country=${GZ}`);
  });

  it('under review: the profile says what happens next and who decides; only an approver gets the link to Needs review', async () => {
    status = 'pending_review';
    permissions = ['records', 'beneficiaries', 'approve_applications'];
    mount('ar');
    const P = ar.review.pendingFamily;
    expect(await screen.findByText(P.title)).toBeTruthy();
    for (const step of [P.fit, P.decide, P.after]) expect(screen.getByText(step)).toBeTruthy();
    expect(screen.getByRole('link', { name: P.open }).getAttribute('href')).toBe(`/review?kind=application&country=${GZ}`);
    cleanup();
    permissions = ['records', 'beneficiaries'];
    mount();
    expect(await screen.findByText(en.review.pendingFamily.title)).toBeTruthy();
    expect(screen.queryByRole('link', { name: en.review.pendingFamily.open })).toBeNull();
    cleanup();
    status = 'active';
    mount();
    await screen.findByText(en.beneficiaries.statuses.active);
    expect(screen.queryByText(en.review.pendingFamily.title)).toBeNull();
  });

  it('a refusal says why and stays on the profile; in Arabic too', async () => {
    answer = () => new Response(JSON.stringify({ error: 'own_intake' }), { status: 403 });
    mount('ar');
    fireEvent.click(await screen.findByRole('button', { name: ar.review.waitingFamily.again }));
    expect(await screen.findByText(ar.review.err.own_intake)).toBeTruthy();
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(screen.queryByTestId('where')).toBeNull();
  });
});
