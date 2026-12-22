import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ar from '../../../../../packages/shared/src/i18n/ar.json';
import en from '../../../../../packages/shared/src/i18n/en.json';
import { createI18n } from '../../i18n';
import { Queue } from './Review';

const GZ = '11111111-1111-4111-8111-111111111111';
const HH = 'a1111111-1111-4111-8111-111111111111';
const I = 'b1111111-1111-4111-8111-111111111111';
const CASE_WORKER = ['beneficiaries', 'records', 'records_edit', 'intake', 'invitations'];
const base = {
  id: I, status: 'open', household: { id: HH, refCode: 'TP-GZ-00211', status: 'active', familyType: null, source: 'staff', people: 4, head: { nameAr: 'مريم', nameEn: 'Mariam' } },
  person: null, zakat: null, missingDocuments: null, assignedTo: null, assignee: null, decider: null, createdAt: new Date().toISOString(), decidedAt: null, decidedBy: null, decision: null,
};
let items: unknown[];
let calls: Array<{ method: string; path: string; body: unknown; headers: Headers }>;
let refuse: { status: number; body: unknown } | null;

beforeEach(() => {
  calls = [];
  refuse = null;
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    const url = new URL(input, 'http://localhost');
    const method = init.method ?? 'GET';
    calls.push({ method, path: url.pathname, body: init.body ? JSON.parse(String(init.body)) : null, headers: new Headers(init.headers) });
    if (method !== 'GET') return refuse ? new Response(JSON.stringify(refuse.body), { status: refuse.status }) : new Response('{}', { status: 201 });
    if (url.pathname === '/api/review') return new Response(JSON.stringify({ items, nextCursor: null }), { status: 200 });
    return new Response(JSON.stringify({ items: [], nextCursor: null }), { status: 200 });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const mount = (item: object, perms: string[] = CASE_WORKER, lang: 'en' | 'ar' = 'en') => {
  items = [{ ...base, ...item }];
  render(
    <MemoryRouter><QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nextProvider i18n={createI18n(lang)}><Queue country={{ countryId: GZ, permissions: perms }} kind="" mine={false} lang={lang} /></I18nextProvider>
    </QueryClientProvider></MemoryRouter>,
  );
};
const button = (name: string) => screen.findByRole('button', { name });
const none = (name: string) => expect(screen.queryByRole('button', { name })).toBeNull();
const posted = () => calls.filter((c) => c.method === 'POST');

describe('outside aid review', () => {
  const aid = (o: object = {}) => ({ kind: 'outside_aid', outsideAid: { reviewedOn: '2025-11-20', dueOn: '2026-11-20', days: 14, current: [{ organisation: 'Zakat committee', aidType: 'Food parcels' }], ...o } });

  it('says when it was last reviewed, when it is due and what the family receives', async () => {
    mount(aid());
    expect(await screen.findByText('Outside aid last reviewed 20 Nov 2025 · review due 20 Nov 2026 (in 14 days) · receives Food parcels (Zakat committee)')).toBeTruthy();
    expect(screen.queryByText(en.review.overdue)).toBeNull();
  });

  it('past its due date it is overdue; never reviewed and nothing recorded are said', async () => {
    mount(aid({ reviewedOn: null, days: -3, current: [] }));
    expect(await screen.findByText('Outside aid not reviewed since approval · review was due 20 Nov 2026 · no outside aid recorded')).toBeTruthy();
    expect(screen.getByText(en.review.overdue)).toBeTruthy();
  });

  it('Arabic keeps Latin digits', async () => {
    mount(aid({ current: null }), CASE_WORKER, 'ar');
    expect((await screen.findByText(/آخر مراجعة للمساعدات الخارجية/)).textContent).toMatch(/2025.*2026.*خلال 14 يومًا/);
    expect(await button(ar.review.aid.noChanges)).toBeTruthy();
  });

  it('"Reviewed · no changes" posts once; opening outside aid shows the entries and "Complete review"', async () => {
    mount(aid());
    fireEvent.click(await button(en.review.aid.open));
    expect(await button(en.review.aid.complete)).toBeTruthy();
    expect(calls.some((c) => c.path === `/api/households/${HH}/outside-aid`)).toBe(true);
    fireEvent.click(await button(en.review.aid.noChanges));
    await waitFor(() => expect(posted()).toHaveLength(1));
    expect(posted()[0]!.path).toBe(`/api/review/${I}/outside-aid`);
    expect(posted()[0]!.headers.get('idempotency-key')).toBeTruthy();
  });

  it('someone who may not edit the family sees the item without the review button', async () => {
    mount(aid(), ['beneficiaries', 'records', 'approve_applications']);
    expect(await button(en.review.aid.open)).toBeTruthy();
    none(en.review.aid.noChanges);
  });
});
