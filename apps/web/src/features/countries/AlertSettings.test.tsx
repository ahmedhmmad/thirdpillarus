import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, expect, it, vi } from 'vitest';
import en from '../../../../../packages/shared/src/i18n/en.json';
import { createI18n } from '../../i18n';
import { AlertSettings } from './AlertSettings';

const W = en.countries.alerts;
function setup(settings: Record<string, unknown>, reply: { status: number; body: unknown } = { status: 200, body: {} }) {
  const patches: unknown[] = [];
  vi.stubGlobal('fetch', vi.fn(async (_input: string, init: RequestInit = {}) => {
    patches.push(JSON.parse(String(init.body)));
    return new Response(JSON.stringify(reply.body), { status: reply.status });
  }));
  render(
    <QueryClientProvider client={new QueryClient()}><I18nextProvider i18n={createI18n('en')}>
      <AlertSettings country={{ id: 'c1', code: 'GZ', nameAr: 'غزة', nameEn: 'Gaza', currency: 'ILS', phoneCode: '+970', timeZone: 'Asia/Gaza', settings, lockedAt: null }} />
    </I18nextProvider></QueryClientProvider>,
  );
  return patches;
}
const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const save = () => fireEvent.click(screen.getByRole('button', { name: W.save }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('shows the saved values, and beside each its default', () => {
  setup({ alertOpensPerHour: 90, workEnd: '20:00' });
  const hint = (label: string) => document.getElementById(field(label).getAttribute('aria-describedby')!)!.textContent;
  for (const [label, value, normal] of [
    [W.alertOpensPerHour, '90', '60'], [W.alertExportsPerDay, '20', '20'], [W.alertExportRowsPerDay, '500', '500'], [W.alertIdsPerDay, '10', '10'],
    [W.alertOffHours, '5', '5'], [W.workStart, '06:00', '06:00'], [W.workEnd, '20:00', '22:00'],
  ] as const) {
    expect(field(label).value).toBe(value);
    expect(hint(label)).toBe(`Default: ${normal}`);
  }
});

it('saves numbers and hours together', async () => {
  const patches = setup({});
  fireEvent.change(field(W.alertIdsPerDay), { target: { value: '٣' } });
  fireEvent.change(field(W.workEnd), { target: { value: '21:00' } });
  save();
  expect(await screen.findByText(W.saved)).toBeTruthy();
  expect(patches).toEqual([{ settings: { alertOpensPerHour: 60, alertExportsPerDay: 20, alertExportRowsPerDay: 500, alertIdsPerDay: 3, alertOffHours: 5, workStart: '06:00', workEnd: '21:00' } }]);
});

it('a refused limit is named in words, with the range; equal hours say why', async () => {
  const patches = setup({}, { status: 422, body: { error: 'alert_limit_invalid', params: { setting: 'alertOpensPerHour', max: '100,000' } } });
  fireEvent.change(field(W.alertOpensPerHour), { target: { value: '0' } });
  save();
  const text = (await screen.findByRole('alert')).textContent!;
  expect(text).toContain(W.alertOpensPerHour);
  expect(text).toContain('from 1 to 100,000');
  expect(patches).toHaveLength(1);
  cleanup();
  setup({}, { status: 422, body: { error: 'work_hours_invalid', params: {} } });
  save();
  await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(en.errors.work_hours_invalid));
});
