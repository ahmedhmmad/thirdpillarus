import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ar from '../../../../../packages/shared/src/i18n/ar.json';
import en from '../../../../../packages/shared/src/i18n/en.json';
import { createI18n } from '../../i18n';
import { ApplicationPanel, type QueueItem } from './DecisionPanel';

const GZ = '11111111-1111-4111-8111-111111111111';
const EG = '22222222-2222-4222-8222-222222222222';
const A = 'a1111111-1111-4111-8111-111111111111';
const B = 'b1111111-1111-4111-8111-111111111111';
const item = {
  id: 'r1', kind: 'application', status: 'open', household: { id: 'h1', refCode: null, status: 'pending_review', familyType: null, head: null, source: 'public_link', people: 1 },
  missingDocuments: null, assignee: null, decider: null, person: null, zakat: null, assignedTo: null, createdAt: '2026-12-01T00:00:00Z', decidedAt: null, decidedBy: null, decision: null,
} as QueueItem;
const HITS = [
  { householdId: A, countryId: GZ, refCode: 'TP-GZ-00007', status: 'active', personName: 'Mariam Saleh', matchedOn: 'id' },
  { householdId: B, countryId: EG, refCode: null, status: 'denied', personName: 'مريم صالح', matchedOn: 'phone' },
];

let hits: unknown[] | null; // null: the check fails
let perms: Record<string, string[]>;
let posts: Array<{ path: string; body: unknown }>;
let checks: string[];
let gate: Promise<void> | null; // holds the answer of the check back
beforeEach(() => {
  hits = HITS;
  perms = { [GZ]: ['records', 'beneficiaries'], [EG]: ['beneficiaries'] };
  posts = [];
  checks = [];
  gate = null;
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    const { pathname } = new URL(input, 'http://localhost');
    if (init.method === 'POST') {
      posts.push({ path: pathname, body: JSON.parse(String(init.body)) });
      return new Response('{}', { status: 201 });
    }
    if (pathname === '/api/review/r1/duplicates') {
      checks.push(new Headers(init.headers).get('x-country-id') ?? '');
      if (gate) await gate;
      return hits ? new Response(JSON.stringify({ items: hits })) : new Response('{}', { status: 500 });
    }
    if (pathname === '/api/me') return new Response(JSON.stringify({ id: 'u1', countries: Object.entries(perms).map(([countryId, permissions]) => ({ countryId, code: '', roles: [], permissions })) }));
    if (pathname === '/api/programs') return new Response(JSON.stringify({ items: [], nextCursor: null }));
    return new Response('{}', { status: 404 });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const onClose = vi.fn();
const mount = (mode: 'approve' | 'waiting_list' | 'deny', lang: 'en' | 'ar' = 'en') => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <I18nextProvider i18n={createI18n(lang)}><MemoryRouter><ApplicationPanel item={item} countryId={GZ} mode={mode} onClose={onClose} /></MemoryRouter></I18nextProvider>
  </QueryClientProvider>,
);

describe('an application that matches registered families', () => {
  it.each(['approve', 'waiting_list', 'deny'] as const)('%s: each match with its name, number, status and reason', async (mode) => {
    mount(mode);
    const box = within(await screen.findByRole('region', { name: en.review.dup.title }));
    expect(box.getByText(en.review.dup.help.replace('{reason}', en.review.denyReasons.duplicate))).toBeTruthy();
    const rows = box.getAllByRole('listitem').map((r) => r.textContent!);
    expect(rows).toHaveLength(2);
    for (const s of ['Mariam Saleh', 'TP-GZ-00007', en.beneficiaries.statuses.active, en.intake.dup.on.id]) expect(rows[0]).toContain(s);
    for (const s of ['مريم صالح', en.intake.dup.noRef, en.beneficiaries.statuses.denied, en.intake.dup.on.phone]) expect(rows[1]).toContain(s);
    expect(checks).toEqual([GZ]);
  });

  it('links to a family only where the viewer may open records', async () => {
    mount('deny');
    await waitFor(() => expect(screen.getAllByRole('link').map((l) => l.getAttribute('href'))).toEqual([`/beneficiaries/${A}?country=${GZ}`]));
    expect(screen.queryByRole('link', { name: /مريم صالح/ })).toBeNull();
  });

  it('a match opens in a new tab, so a decision being typed is not lost, and says so', async () => {
    mount('deny');
    const link = await screen.findByRole('link', { name: `Mariam Saleh (${en.review.dup.newTab})` });
    expect([link.getAttribute('target'), link.getAttribute('rel')]).toEqual(['_blank', 'noopener noreferrer']);
  });

  it.each([['en', en], ['ar', ar]] as const)('says that it is checking until the answer comes (%s)', async (lang, texts) => {
    let release = () => {};
    gate = new Promise((r) => { release = r; });
    mount('deny', lang);
    expect(screen.getByText(texts.review.dup.checking).getAttribute('role')).toBe('status');
    release();
    expect(await screen.findByText(texts.review.dup.title)).toBeTruthy();
    expect(screen.queryByText(texts.review.dup.checking)).toBeNull();
  });

  it('nothing is shown when nothing matches', async () => {
    hits = [];
    mount('deny');
    await waitFor(() => expect(checks).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText(en.review.dup.title)).toBeNull();
    expect(screen.queryByText(en.review.dup.checking)).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a failed check says so and the decision can still be made, without a second check', async () => {
    hits = null;
    mount('deny');
    expect(await screen.findByText(en.review.dup.failed)).toBeTruthy();
    fireEvent.change(screen.getByLabelText(en.review.denyReason), { target: { value: 'duplicate' } });
    fireEvent.click(screen.getByRole('button', { name: en.review.confirmDeny }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(posts).toEqual([{ path: '/api/review/r1/decision', body: { decision: 'deny', reason: 'duplicate' } }]);
    expect(checks).toHaveLength(1);
  });

  it('Arabic', async () => {
    mount('approve', 'ar');
    expect(await screen.findByText(ar.review.dup.title)).toBeTruthy();
    expect(screen.getByText(ar.review.dup.help.replace('{reason}', ar.review.denyReasons.duplicate))).toBeTruthy();
    expect(screen.getByText(ar.intake.dup.on.id, { exact: false })).toBeTruthy();
  });
});
