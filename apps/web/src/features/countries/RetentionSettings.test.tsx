import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, expect, it, vi } from 'vitest';
import en from '../../../../../packages/shared/src/i18n/en.json';
import { createI18n } from '../../i18n';
import { RetentionSettings } from './RetentionSettings';

const W = en.countries.retention;
function setup(settings: Record<string, unknown>, reply: { status: number; body: unknown } = { status: 200, body: {} }) {
  const patches: unknown[] = [];
  vi.stubGlobal('fetch', vi.fn(async (_input: string, init: RequestInit = {}) => {
    patches.push(JSON.parse(String(init.body)));
    return new Response(JSON.stringify(reply.body), { status: reply.status });
  }));
  render(
    <QueryClientProvider client={new QueryClient()}><I18nextProvider i18n={createI18n('en')}>
      <RetentionSettings country={{ id: 'c1', code: 'GZ', nameAr: 'غزة', nameEn: 'Gaza', currency: 'ILS', phoneCode: '+970', timeZone: 'Asia/Gaza', settings, lockedAt: null }} />
    </I18nextProvider></QueryClientProvider>,
  );
  return patches;
}
const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('shows the saved value, or the default when it is missing or unusable, and saves both as numbers', async () => {
  const patches = setup({ purgeDeniedMonths: 24, purgeDraftDays: 3 });
  expect(field(W.purgeDeniedMonths).value).toBe('24');
  expect(field(W.purgeDraftDays).value).toBe('90');
  fireEvent.change(field(W.purgeDraftDays), { target: { value: '٣٠' } });
  fireEvent.click(screen.getByRole('button', { name: W.save }));
  expect(await screen.findByText(W.saved)).toBeTruthy();
  expect(patches).toEqual([{ settings: { purgeDeniedMonths: 24, purgeDraftDays: 30 } }]);
});

it('a refused period is named in words, with its range', async () => {
  setup({}, { status: 422, body: { error: 'retention_setting_invalid', params: { setting: 'purgeDraftDays', min: 7, max: 365 } } });
  fireEvent.click(screen.getByRole('button', { name: W.save }));
  const text = (await screen.findByRole('alert')).textContent!;
  expect(text).toContain(W.purgeDraftDays);
  expect(text).toContain('from 7 to 365');
});
