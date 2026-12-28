import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import en from '../../../../../packages/shared/src/i18n/en.json';
import { createI18n } from '../../i18n';
import { Documents } from './Documents';
import type { Household } from './types';

const T = en.beneficiaries.docs;
const GZ = '11111111-1111-4111-8111-111111111111';
const doc = (id: string, contentType: string) => ({
  id, personId: 'p1', documentType: { id: 'dt', nameAr: 'بطاقة', nameEn: 'ID card', area: 'general' }, status: 'uploaded', missingReason: null, contentType, size: 10, uploadedAt: '2026-12-02T10:00:00Z',
});
const household = { members: [{ id: 'p1', nameEn: 'Fatima', nameAr: null }], documents: [doc('img', 'image/jpeg'), doc('pdf', 'application/pdf')] } as unknown as Household;

let calls: string[];
let status: number;
const open = vi.fn();
beforeEach(() => {
  calls = [];
  status = 200;
  open.mockReset();
  vi.stubGlobal('open', open);
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    calls.push(input);
    return new Response(JSON.stringify(status === 200 ? { url: `https://s3.example${input}?save`, viewUrl: `https://s3.example${input}?show`, expiresInSeconds: 300 } : { error: 'not_uploaded' }), { status });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function show() {
  render(
    <I18nextProvider i18n={createI18n('en')}>
      <QueryClientProvider client={new QueryClient()}>
        <Documents household={household} countryId={GZ} canEdit={false} onChanged={() => undefined} />
      </QueryClientProvider>
    </I18nextProvider>,
  );
  return screen.getAllByRole('button', { name: T.view });
}

it('View shows a picture inside the page: one request, no new tab, nothing saved', async () => {
  const [image] = show();
  fireEvent.click(image!);
  const dialog = await screen.findByRole('dialog', { name: /ID card.*Fatima/ });
  expect((await within(dialog).findByRole('img')).getAttribute('src')).toBe('https://s3.example/api/documents/img/url?show');
  expect(calls).toEqual(['/api/documents/img/url']);
  expect(open).not.toHaveBeenCalled();
});

it('View shows a PDF in a frame inside the page', async () => {
  const [, pdf] = show();
  fireEvent.click(pdf!);
  const frame = await screen.findByTitle(/ID card.*Fatima/);
  expect(frame.tagName).toBe('IFRAME');
  expect(frame.getAttribute('src')).toBe('https://s3.example/api/documents/pdf/url?show');
  expect(open).not.toHaveBeenCalled();
});

it('only Download saves the file', async () => {
  const [image] = show();
  fireEvent.click(image!);
  fireEvent.click(await screen.findByRole('button', { name: T.download }));
  await waitFor(() => expect(open).toHaveBeenCalledWith('https://s3.example/api/documents/img/url?save', '_blank', 'noopener,noreferrer'));
});

it('Escape and Close both close the viewer and give the focus back to its View button', async () => {
  const [image] = show();
  for (const close of [(d: HTMLElement) => fireEvent.keyDown(d, { key: 'Escape' }), (d: HTMLElement) => fireEvent.click(within(d).getByRole('button', { name: T.close }))]) {
    image!.focus();
    fireEvent.click(image!);
    close(await screen.findByRole('dialog'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(image);
  }
});

it('says so when the file cannot be opened or shown', async () => {
  const [image] = show();
  fireEvent.click(image!);
  fireEvent.error(await screen.findByRole('img'));
  expect(screen.getByRole('alert').textContent).toContain(T.errShow);
  fireEvent.click(screen.getByRole('button', { name: T.close }));
  status = 409;
  fireEvent.click(image!);
  expect((await screen.findByRole('alert')).textContent).toContain(en.beneficiaries.err.notUploaded);
  expect(screen.queryByRole('img')).toBeNull();
});
