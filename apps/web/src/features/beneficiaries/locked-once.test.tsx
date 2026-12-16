import { QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { I18nextProvider, useTranslation } from 'react-i18next';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import en from '../../../../../packages/shared/src/i18n/en.json';
import { apiErrorText } from '../../api/error-text';
import { ApiError } from '../../api/client';
import { clearLocked, errorText, reportRefusal, useLockedRefusal } from '../../api/locked';
import { createI18n } from '../../i18n';
import { IdCardPrint } from './IdCardPrint';
import { TokenBatchPrint } from './TokenBatchPrint';

const CID = 'c0000000-0000-4000-8000-000000000001';
const HID = 'a2000000-0000-4000-8000-000000000001';
const DID = 'd4000000-0000-4000-8000-000000000001';
const me = { id: 'u1', email: 'a@b.c', name_ar: null, name_en: 'Amal', locale: 'en', isSystemAdmin: false, countries: [{ countryId: CID, code: 'EG', roles: ['case_worker'], permissions: ['records', 'records_edit', 'distributions'] }] };
const LOCKED = { error: 'country_locked', params: { countryName: 'Egypt' } };

vi.mock('qrcode', () => ({ default: { toDataURL: vi.fn(async () => 'data:image/png;base64,QR') } }));
vi.mock('./qr', async (importActual) => ({ ...(await importActual<typeof import('./qr')>()), preloadQr: vi.fn(async () => {}) }));
vi.mock('../../app/workspace', () => ({ useWorkspace: () => ({ value: CID }) }));

/** Stands for the app shell's one notice. */
function ShellNotice() {
  const { t } = useTranslation();
  const locked = useLockedRefusal();
  return locked ? <p role="status">{apiErrorText(locked, t)}</p> : null;
}

function mount(path: string, el: JSX.Element, route: string) {
  vi.stubGlobal('fetch', vi.fn(async (p: string) => {
    const u = new URL(p, 'http://localhost');
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
    if (u.pathname === '/api/me') return json(me);
    if (u.pathname === '/api/countries') return json({ items: [{ id: CID, code: 'EG', nameEn: 'Egypt', nameAr: 'مصر' }], nextCursor: null });
    if (u.pathname === `/api/households/${HID}` || u.pathname === `/api/distributions/${DID}`) return json(LOCKED, 423);
    return json({}, 404);
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } }, queryCache: new QueryCache({ onError: reportRefusal }) });
  return render(
    <QueryClientProvider client={client}>
      <I18nextProvider i18n={createI18n('en')}>
        <MemoryRouter initialEntries={[path]}><ShellNotice /><Routes><Route path={route} element={el} /></Routes></MemoryRouter>
      </I18nextProvider>
    </QueryClientProvider>,
  );
}
afterEach(() => { cleanup(); clearLocked(); vi.unstubAllGlobals(); });


describe('a locked country is said once, by the shell notice', () => {
  it('a screen that returns early with its error block (family card) shows no second copy', async () => {
    mount(`/households/${HID}/id-card?country=${CID}`, <IdCardPrint />, '/households/:id/id-card');
    await screen.findByText(en.idCard.back); // the screen has left loading and shown its error branch
    expect(screen.getAllByText(/Egypt is locked/)).toHaveLength(1);
    expect(screen.getByRole('status').textContent).toContain('Egypt is locked');
  });

  it('a screen that words the failure with apiErrorText (token batch) shows no second copy', async () => {
    mount(`/distributions/${DID}/tokens?country=${CID}`, <TokenBatchPrint />, '/distributions/:id/tokens');
    await screen.findByText(en.tokens.back);
    expect(screen.getAllByText(/Egypt is locked/)).toHaveLength(1);
  });

  it('errorText gives a caught failure to the shell and returns no text of its own', () => {
    const t = createI18n('en').getFixedT('en');
    const e = new ApiError(423, LOCKED);
    expect(errorText(e, t)).toBeNull();
    expect(errorText(new ApiError(403, {}), t)).toBe(en.common.forbiddenAction);
  });
});
