import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { COLLECTION_FILE_KINDS } from '@bms/shared';
import ar from '../../../../../packages/shared/src/i18n/ar.json';
import en from '../../../../../packages/shared/src/i18n/en.json';
import { applyDocumentLang, createI18n } from '../../i18n';
import { CloseBar } from './CloseBar';
import type { DistView } from './detail-model';

const dist = (o: Partial<DistView> = {}) => ({ id: 'd1', status: 'scheduled', live: true, closedWithoutSheet: false, ...o }) as DistView;
interface Call { path: string; body: unknown }

function setup(opts: { canReopen: boolean; lang?: 'en' | 'ar'; dist?: DistView; closes: Array<{ status: number; body: unknown }> }) {
  const calls: Call[] = [];
  const queue = [...opts.closes];
  vi.stubGlobal('fetch', vi.fn(async (path: string, init: RequestInit = {}) => {
    calls.push({ path: new URL(path, 'http://localhost').pathname, body: typeof init.body === 'string' ? JSON.parse(init.body) : null });
    const r = queue.shift() ?? { status: 200, body: {} };
    return new Response(JSON.stringify(r.body), { status: r.status });
  }));
  const lang = opts.lang ?? 'en';
  applyDocumentLang(lang);
  const onChanged = vi.fn();
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <I18nextProvider i18n={createI18n(lang)}>
        <CloseBar dist={opts.dist ?? dist()} pendingRateCount={0} sheetCount={1} countryId="c1" canReopen={opts.canReopen} onChanged={onChanged} />
      </I18nextProvider>
    </QueryClientProvider>,
  );
  return { calls, onChanged, view };
}
const pending = { status: 409, body: { error: 'files_pending', params: { count: 3 } } };
afterEach(() => { cleanup(); vi.unstubAllGlobals(); applyDocumentLang('en'); });

describe('close with files still missing', () => {
  it('says how many files are missing and offers Close anyway to a Country Manager, with a reason', async () => {
    const { calls, onChanged } = setup({ canReopen: true, closes: [pending, { status: 200, body: {} }] });
    fireEvent.click(screen.getByRole('button', { name: en.distributions.detail.close.close }));
    expect(await screen.findByText(/Files still missing: 3 \(signatures, thumbprints, family photos or documents/)).toBeTruthy();
    const anyway = screen.getByRole('button', { name: en.distributions.detail.close.closeAnywayConfirm });
    expect((anyway as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(en.distributions.detail.close.closeAnywayReason), { target: { value: 'The phone was lost' } });
    fireEvent.click(anyway);
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(calls[1]!.body).toEqual({ closeWithMissingFiles: true, reason: 'The phone was lost' });
  });

  it('tells anyone else the count and who can close it, with no Close anyway', async () => {
    setup({ canReopen: false, closes: [pending] });
    fireEvent.click(screen.getByRole('button', { name: en.distributions.detail.close.close }));
    expect(await screen.findByText(/Files still missing: 3 \(signatures, thumbprints, family photos or documents/)).toBeTruthy();
    expect(screen.getByText(/A Country Manager can close it anyway/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: en.distributions.detail.close.closeAnywayConfirm })).toBeNull();
  });

  it('says in Arabic, right to left, with Latin digits', async () => {
    const { view } = setup({ canReopen: true, lang: 'ar', closes: [pending] });
    fireEvent.click(screen.getByRole('button', { name: ar.distributions.detail.close.close }));
    expect(await screen.findByText(/ملفات ناقصة: 3/)).toBeTruthy();
    expect(document.documentElement.dir).toBe('rtl');
    expect(view.container.textContent).not.toMatch(/[\u0660-\u0669]/);
  });

  it('lists the files missing when it was closed, labelled as that, and the count still missing now', () => {
    setup({
      canReopen: true, closes: [],
      dist: dist({ status: 'closed', live: false, filesPendingCount: 1, filesMissing: [{ collectionId: 'abcdef12-0000-4000-8000-000000000000', kind: 'signature' }] }),
    });
    expect(screen.getByText(en.distributions.detail.close.missingTitle)).toBeTruthy();
    expect(screen.getByText(/abcdef12/)).toBeTruthy();
    expect(screen.getByText(/1 file is still waiting/)).toBeTruthy();
  });

  it.each(['en', 'ar'] as const)('names every kind of missing file in words (%s), and one it does not know yet as a file', (lang) => {
    const kinds = [...COLLECTION_FILE_KINDS, 'video'];
    setup({
      canReopen: true, closes: [], lang,
      dist: dist({ status: 'closed', live: false, filesMissing: kinds.map((kind) => ({ collectionId: 'abcdef12-0000-4000-8000-000000000000', kind })) as DistView['filesMissing'] }),
    });
    const rows = within(screen.getByRole('region')).getAllByRole('listitem').map((li) => li.textContent ?? '');
    expect(rows).toHaveLength(kinds.length);
    expect(new Set(rows).size).toBe(kinds.length);
    for (const r of rows) expect(r).not.toMatch(/missingKind|family_photo|signature_strokes|video/);
    const words = (lang === 'ar' ? ar : en).distributions.detail.close.missingKind;
    expect(rows[kinds.indexOf('family_photo')]).toContain(words.family_photo);
    expect(rows[kinds.indexOf('document')]).toContain(words.document);
    expect(rows[kinds.indexOf('video')]).toContain(words.other);
  });
});
