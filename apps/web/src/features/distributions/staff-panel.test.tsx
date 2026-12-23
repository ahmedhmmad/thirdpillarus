import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ar from '../../../../../packages/shared/src/i18n/ar.json';
import en from '../../../../../packages/shared/src/i18n/en.json';
import { applyDocumentLang, createI18n } from '../../i18n';
import type { DistView } from './detail-model';
import { StaffPanel } from './StaffPanel';

const STAFF = [{ id: 'u1', name: 'Amal Saleh' }, { id: 'u2', name: 'Karim Adel' }];
const live = (o: Partial<DistView> = {}) => ({ id: 'd1', status: 'scheduled', live: true, fundingSource: 'pool', staff: [{ userId: 'u1', nameEn: 'Amal Saleh' }], ...o }) as DistView;

function show(o: { dist?: DistView; readOnly?: boolean; lang?: 'en' | 'ar'; refuse?: () => boolean } = {}) {
  const lang = o.lang ?? 'en';
  applyDocumentLang(lang);
  const calls: { method: string; path: string; body: unknown }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (path: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    calls.push({ method, path: new URL(path, 'http://localhost').pathname, body: typeof init.body === 'string' ? JSON.parse(init.body) : null });
    if (method === 'GET') return new Response(JSON.stringify(STAFF), { status: 200 });
    return o.refuse?.() ? new Response(JSON.stringify({ error: 'staff_without_permission', message: 'x', params: { names: 'Karim Adel' } }), { status: 422 }) : new Response('{}', { status: 200 });
  }));
  const onChanged = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <I18nextProvider i18n={createI18n(lang)}><StaffPanel dist={o.dist ?? live()} countryId="c1" onChanged={onChanged} readOnly={o.readOnly ?? false} /></I18nextProvider>
    </QueryClientProvider>,
  );
  return { calls, onChanged };
}
const T = en.distributions.detail.staff;
afterEach(() => { cleanup(); vi.unstubAllGlobals(); applyDocumentLang('en'); });

describe('the assigned staff on the distribution page', () => {
  it('can be changed while the distribution is live, and sends only the staff', async () => {
    const { calls, onChanged } = show();
    expect(screen.getByRole('region', { name: en.distributions.form.staff }).textContent).toContain('Amal Saleh');
    expect(calls).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: T.change }));
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Karim Adel' }));
    fireEvent.click(screen.getByRole('button', { name: T.save }));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(calls.filter((c) => c.method !== 'GET')).toEqual([{ method: 'PATCH', path: '/api/distributions/d1', body: { staffIds: ['u1', 'u2'] } }]);
    await waitFor(() => expect(screen.queryByRole('checkbox')).toBeNull());
    expect(document.activeElement).toBe(screen.getByRole('button', { name: T.change }));
  });

  it('keeps the choice when the server refuses and says why', async () => {
    const { onChanged } = show({ refuse: () => true });
    fireEvent.click(screen.getByRole('button', { name: T.change }));
    const karim = await screen.findByRole('checkbox', { name: 'Karim Adel' });
    fireEvent.click(karim);
    fireEvent.click(screen.getByRole('button', { name: T.save }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/do not have the Edit distributions permission.*Karim Adel/);
    expect((karim as HTMLInputElement).checked).toBe(true);
    expect(onChanged).not.toHaveBeenCalled();
  });

  it('needs at least one person for held zakat, and says so', async () => {
    const { calls } = show({ dist: live({ fundingSource: 'held_trust' }) });
    fireEvent.click(screen.getByRole('button', { name: T.change }));
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Amal Saleh' }));
    expect(screen.getByRole('alert').textContent).toBe(en.distributions.form.block.noStaff);
    expect((screen.getByRole('button', { name: T.save }) as HTMLButtonElement).disabled).toBe(true);
    expect(calls.some((c) => c.method === 'PATCH')).toBe(false);
  });

  it.each([
    ['closed', { dist: live({ status: 'closed', live: false }) }], ['cancelled', { dist: live({ status: 'cancelled', live: false }) }], ['view only', { readOnly: true }],
  ] as const)('only shows the names: %s', (_, o) => {
    show(o);
    expect(screen.getByText('Amal Saleh')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByText(T.intro)).toBeNull();
  });

  it('says in Arabic that nobody is assigned', () => {
    show({ dist: live({ staff: [] }), lang: 'ar' });
    expect(screen.getByText(ar.distributions.detail.staff.none)).toBeTruthy();
    expect(screen.getByRole('button', { name: ar.distributions.detail.staff.change })).toBeTruthy();
  });
});
