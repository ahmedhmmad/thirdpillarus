import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import en from '../../../../../packages/shared/src/i18n/en.json';
import { createI18n } from '../../i18n';
import { IdCardPrint } from './IdCardPrint';
import * as qr from './qr';
import { TokenBatchPrint } from './TokenBatchPrint';

const CID = 'c0000000-0000-4000-8000-000000000001';
const HID = 'a2000000-0000-4000-8000-000000000001';
const DID = 'd4000000-0000-4000-8000-000000000001';
const TOKEN = 'tp1.xYz_0123456789abcdefghijklmnopqrstuvwxyzABCD';
const me = { id: 'u1', email: 'a@b.c', name_ar: null, name_en: 'Amal', locale: 'en', isSystemAdmin: false, countries: [{ countryId: CID, code: 'EG', roles: ['case_worker'], permissions: ['records', 'records_edit', 'distributions'] }] };

vi.mock('qrcode', () => ({ default: { toDataURL: vi.fn(async (t: string) => `data:image/png;base64,QR-${t.length}`) } }));
vi.mock('./qr', async (importActual) => ({ ...(await importActual<typeof import('./qr')>()), preloadQr: vi.fn(async () => {}) }));
vi.mock('../../app/workspace', () => ({ useWorkspace: () => ({ value: CID }) }));

const household = { id: HID, documents: [], refCode: 'TP-GZ-00418', status: 'active', approvedAt: '2026-02-14T00:00:00Z', members: [{ id: 'p1', roleInHousehold: 'head', nameEn: 'Fatima Abu Hasan', nameAr: 'فاطمة أبو حسن' }] };
const dist = { id: DID, refCode: 'DST-GZ-0031', title: 'Winter parcels', status: 'scheduled', date: '2026-12-12', locationName: 'Centre' };
const recs = { items: [{ id: 'r1', householdId: HID, householdRef: 'TP-GZ-00418', name: 'Fatima Abu Hasan', status: 'waiting' }], nextCursor: null };

type Call = { method: string; path: string; headers: Headers };
function stub(over: Record<string, () => Response> = {}) {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', vi.fn(async (path: string, init?: RequestInit) => {
    const u = new URL(path, 'http://localhost');
    const method = (init?.method ?? 'GET').toUpperCase();
    calls.push({ method, path: u.pathname, headers: new Headers(init?.headers) });
    const hit = over[`${method} ${u.pathname}`];
    if (hit) return hit();
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
    switch (`${method} ${u.pathname}`) {
      case 'GET /api/me': return json(me);
      case 'GET /api/countries': return json({ items: [{ id: CID, code: 'EG', nameEn: 'Egypt', nameAr: 'مصر', settings: {} }], nextCursor: null });
      case `GET /api/households/${HID}`: return json(household);
      case `POST /api/households/${HID}/family-token`: { const c = { tokenId: 't1', token: TOKEN, ref: 'TP-GZ-00418', issuedAt: '2026-12-15T00:00:00Z', holder: { personId: 'p1', name: 'فاطمة أبو حسن', role: 'head' } }; return json({ ...c, cards: [c] }, 201); }
      case `GET /api/distributions/${DID}`: return json(dist);
      case `GET /api/distributions/${DID}/recipients`: return json(recs);
      case `POST /api/distributions/${DID}/tokens`: return json({ items: [{ recipientId: 'r1', householdId: HID, token: TOKEN }], warnOfflinePhones: false }, 201);
    }
    return json({}, 404);
  }));
  return calls;
}
function mount(path: string, el: JSX.Element, route: string) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nextProvider i18n={createI18n('en')}>
        <MemoryRouter initialEntries={[path]}><Routes><Route path={route} element={el} /></Routes></MemoryRouter>
      </I18nextProvider>
    </QueryClientProvider>,
  );
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

describe('family card', () => {
  it('asks first, says the old card stops working, then encodes exactly the issued token and prints the family ref', async () => {
    const calls = stub();
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    mount(`/households/${HID}/id-card?country=${CID}`, <IdCardPrint />, '/households/:id/id-card');
    fireEvent.click(await screen.findByRole('button', { name: en.idCard.issue }));
    expect(screen.getByText(en.idCard.confirmBody)).toBeTruthy();
    expect(en.idCard.confirmBody).toMatch(/old card stops working/);
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: en.idCard.confirm }));
    await waitFor(() => expect(screen.getByTestId('card-ref').textContent).toBe('TP-GZ-00418'));
    const qrcode = (await import('qrcode')).default;
    expect(vi.mocked(qrcode.toDataURL).mock.calls[0]![0]).toBe(TOKEN);
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);
    // nothing of the plaintext reaches storage or the page text
    for (const [, v] of setItem.mock.calls) expect(String(v)).not.toContain(TOKEN);
    expect(document.body.textContent).not.toContain(TOKEN);
  });

  it('a household that is not active gets no issue button and the reason', async () => {
    stub({ [`GET /api/households/${HID}`]: () => new Response(JSON.stringify({ ...household, status: 'draft' }), { status: 200 }) });
    mount(`/households/${HID}/id-card?country=${CID}`, <IdCardPrint />, '/households/:id/id-card');
    expect(await screen.findByText(/is not active, so it cannot have a card or receive aid/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: en.idCard.issue })).toBeNull();
  });
});

describe('a QR library that fails to load', () => {
  it('stops the family card before the issue request, so no token is lost', async () => {
    const calls = stub();
    vi.mocked(qr.preloadQr).mockRejectedValueOnce(new Error('chunk'));
    mount(`/households/${HID}/id-card?country=${CID}`, <IdCardPrint />, '/households/:id/id-card');
    fireEvent.click(await screen.findByRole('button', { name: en.idCard.issue }));
    fireEvent.click(screen.getByRole('button', { name: en.idCard.confirm }));
    await waitFor(() => expect(qr.preloadQr).toHaveBeenCalled());
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });
  it('stops the distribution cards before the issue request', async () => {
    const calls = stub();
    vi.mocked(qr.preloadQr).mockRejectedValueOnce(new Error('chunk'));
    mount(`/distributions/${DID}/tokens/print`, <TokenBatchPrint />, '/distributions/:id/tokens/print');
    const issue = await screen.findByRole('button', { name: en.tokens.issue });
    await waitFor(() => expect((issue as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(issue);
    fireEvent.click(await screen.findByRole('button', { name: en.tokens.confirm }));
    await waitFor(() => expect(qr.preloadQr).toHaveBeenCalled());
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });
  it('an issue that returns no items says so', async () => {
    stub({ [`POST /api/distributions/${DID}/tokens`]: () => new Response(JSON.stringify({ items: [], warnOfflinePhones: false }), { status: 201 }) });
    mount(`/distributions/${DID}/tokens/print`, <TokenBatchPrint />, '/distributions/:id/tokens/print');
    const issue = await screen.findByRole('button', { name: en.tokens.issue });
    await waitFor(() => expect((issue as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(issue);
    fireEvent.click(await screen.findByRole('button', { name: en.tokens.confirm }));
    expect(await screen.findByText(en.tokens.none)).toBeTruthy();
  });
});

describe('distribution cards', () => {
  const open = async () => {
    mount(`/distributions/${DID}/tokens/print`, <TokenBatchPrint />, '/distributions/:id/tokens/print');
    const issue = await screen.findByRole('button', { name: en.tokens.issue });
    await waitFor(() => expect((issue as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(issue);
    fireEvent.click(await screen.findByRole('button', { name: en.tokens.confirm }));
  };

  it('prints one card per family from the response, with an Idempotency-Key, and keeps no plaintext', async () => {
    const calls = stub();
    await open();
    await waitFor(() => expect(screen.getByTestId('token-cards').children).toHaveLength(1));
    const post = calls.find((c) => c.method === 'POST')!;
    expect(post.headers.get('Idempotency-Key')).toMatch(/^[0-9a-f-]{36}$/);
    const qrcode = (await import('qrcode')).default;
    expect(vi.mocked(qrcode.toDataURL).mock.calls.map((c) => c[0])).toEqual([TOKEN]);
    expect(document.body.textContent).not.toContain(TOKEN);
  });

  it('a replay (no plaintext) says the tokens were shown once and prints nothing', async () => {
    stub({ [`POST /api/distributions/${DID}/tokens`]: () => new Response(JSON.stringify({ items: [], warnOfflinePhones: false, tokensShownOnce: true }), { status: 201 }) });
    await open();
    expect(await screen.findByText(new RegExp(en.tokens.shownOnce.slice(0, 40)))).toBeTruthy();
    expect(screen.queryByTestId('token-cards')).toBeNull();
  });

  it('a fresh load shows no token and no card, only the issue button', async () => {
    stub();
    mount(`/distributions/${DID}/tokens/print`, <TokenBatchPrint />, '/distributions/:id/tokens/print');
    expect(await screen.findByRole('button', { name: en.tokens.issue })).toBeTruthy();
    expect(screen.queryByTestId('token-cards')).toBeNull();
    expect(document.body.textContent).not.toContain('tp1.');
  });
});
