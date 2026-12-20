import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import en from '../../../../../packages/shared/src/i18n/en.json';
import { createI18n } from '../../i18n';
import { DocumentTypes } from './DocumentTypes';

const T = en.documentTypes;
const items = [
  { id: 'a', nameEn: 'Lease Agreement', nameAr: 'عقد إيجار', area: 'general', active: true, defaultFor: ['lease'] },
  { id: 'b', nameEn: 'Surgical Records', nameAr: 'سجلات جراحية', area: 'medical', active: false, defaultFor: [] },
];
let calls: Array<{ method: string; path: string; body: unknown }>;

beforeEach(() => {
  calls = [];
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    calls.push({ method, path: String(input), body: init.body ? JSON.parse(String(init.body)) : undefined });
    return new Response(JSON.stringify(method === 'GET' ? { items, nextCursor: null } : items[0]), { status: method === 'POST' ? 201 : 200 });
  }));
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={qc}><I18nextProvider i18n={createI18n('en')}><DocumentTypes /></I18nextProvider></QueryClientProvider>);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('Document types', () => {
  it('adds a type with Arabic and English names', async () => {
    await screen.findByText('Lease Agreement');
    fireEvent.click(screen.getByRole('button', { name: T.new }));
    const save = screen.getByRole('button', { name: T.add }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(T.nameEn), { target: { value: 'Utility bill' } });
    expect(save.disabled).toBe(true); // both names are required
    fireEvent.change(screen.getByLabelText(T.nameAr), { target: { value: 'فاتورة كهرباء' } });
    fireEvent.change(screen.getByLabelText(T.area), { target: { value: 'medical' } });
    fireEvent.click(save);
    await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true));
    expect(calls.find((c) => c.method === 'POST')).toMatchObject({ path: '/api/document-types', body: { nameEn: 'Utility bill', nameAr: 'فاتورة كهرباء', area: 'medical' } });
  });

  it('switching off asks first, then calls PATCH active:false', async () => {
    await screen.findByText('Lease Agreement');
    fireEvent.click(screen.getByRole('switch', { name: 'Lease Agreement: active' }));
    expect(screen.getByRole('alertdialog').textContent).toContain(T.confirmText);
    expect(calls.some((c) => c.method === 'PATCH')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: T.confirmYes }));
    await waitFor(() => expect(calls.some((c) => c.method === 'PATCH')).toBe(true));
    expect(calls.find((c) => c.method === 'PATCH')).toMatchObject({ path: '/api/document-types/a', body: { active: false } });
  });

  it('switching on needs no confirmation', async () => {
    await screen.findByText('Surgical Records');
    fireEvent.click(screen.getByRole('switch', { name: 'Surgical Records: active' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')).toMatchObject({ path: '/api/document-types/b', body: { active: true } }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});
