import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ar from '../../../../../packages/shared/src/i18n/ar.json';
import en from '../../../../../packages/shared/src/i18n/en.json';
import { applyDocumentLang, createI18n } from '../../i18n';
import { DevicesTab } from './DevicesTab';
import { Users } from './Users';
import { canSeeDevices, deviceState } from './devices-model';

const GZ = '11111111-1111-4111-8111-111111111111';
const countries = { items: [{ id: GZ, code: 'GZ', nameAr: 'غزة', nameEn: 'Gaza', currency: 'ILS', phoneCode: '+970', timeZone: 'Asia/Gaza', settings: {}, lockedAt: null }], nextCursor: null };
const users = { items: [{ id: 'u2', email: 'omar@example.org', nameEn: 'Omar', nameAr: null, locale: 'en', deactivatedAt: null, roles: [] }], nextCursor: null };
const device = (o: object = {}) => ({
  id: 'dev1', userId: 'u2', platform: 'android', model: 'Pixel 7', osVersion: '14', appVersion: '1.2.0', registeredAt: '2026-12-01T08:00:00Z', lastSeenAt: '2026-12-10T09:30:00Z',
  revokedAt: null, revokeReason: null, wipeRequestedAt: null, wipeReason: null, wipedAt: null, ...o,
});
const adminMe = { id: 'a', email: 'a@x.org', name_ar: null, name_en: 'Admin', locale: 'en', isSystemAdmin: true, countries: [{ countryId: GZ, code: 'GZ', roles: ['system_admin'], permissions: ['users'] }] };
const workerMe = { ...adminMe, isSystemAdmin: false, countries: [{ countryId: GZ, code: 'GZ', roles: ['case_worker'], permissions: ['beneficiaries'] }] };

type Reply = { status?: number; body?: unknown };
interface Call { method: string; path: string; body: unknown }

function setup(ui: 'tab' | 'users', routes: Record<string, () => Reply> = {}, lang: 'en' | 'ar' = 'en') {
  const calls: Call[] = [];
  const all: Record<string, () => Reply> = {
    'GET /api/me': () => ({ body: adminMe }),
    'GET /api/users': () => ({ body: users }),
    'GET /api/countries': () => ({ body: countries }),
    'GET /api/users/u2/devices': () => ({ body: { items: [device()] } }),
    ...routes,
  };
  vi.stubGlobal('fetch', vi.fn(async (path: string, init: RequestInit = {}) => {
    const url = new URL(path, 'http://localhost');
    const method = (init.method ?? 'GET').toUpperCase();
    calls.push({ method, path: url.pathname, body: typeof init.body === 'string' ? JSON.parse(init.body) : null });
    const h = all[`${method} ${url.pathname}`];
    const r = h ? h() : { status: 404, body: { message: 'no route' } };
    return new Response(JSON.stringify(r.body ?? {}), { status: r.status ?? 200 });
  }));
  applyDocumentLang(lang);
  const view = render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nextProvider i18n={createI18n(lang)}>
        <MemoryRouter>{ui === 'tab' ? <DevicesTab userId="u2" /> : <Users />}</MemoryRouter>
      </I18nextProvider>
    </QueryClientProvider>,
  );
  return { calls, view };
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); applyDocumentLang('en'); });

describe('device state', () => {
  it('reads the furthest step reached', () => {
    expect(deviceState(device())).toBe('active');
    expect(deviceState(device({ revokedAt: 'x' }))).toBe('revoked');
    expect(deviceState(device({ revokedAt: 'x', wipeRequestedAt: 'y' }))).toBe('wipeOrdered');
    expect(deviceState(device({ revokedAt: 'x', wipeRequestedAt: 'y', wipedAt: 'z' }))).toBe('wiped');
  });
  it('is shown to a System Admin or a users holder only', () => {
    expect(canSeeDevices(adminMe as never)).toBe(true);
    expect(canSeeDevices(workerMe as never)).toBe(false);
    expect(canSeeDevices(undefined)).toBe(false);
  });
});

describe('Devices tab', () => {
  it('lists the phone with model, system, app version, last seen and status', async () => {
    setup('tab');
    expect(await screen.findByText('Pixel 7')).toBeTruthy();
    expect(screen.getByText('Android')).toBeTruthy();
    expect(screen.getByText('1.2.0')).toBeTruthy();
    expect(screen.getByText(en.users.devices.state.active)).toBeTruthy();
  });

  it('revoking asks for a reason, sends it, and shows Revoked', async () => {
    let revoked = false;
    const { calls } = setup('tab', {
      'GET /api/users/u2/devices': () => ({ body: { items: [device(revoked ? { revokedAt: '2026-12-11T10:00:00Z', revokeReason: 'Lost' } : {})] } }),
      'POST /api/devices/dev1/revoke': () => { revoked = true; return { body: device({ revokedAt: '2026-12-11T10:00:00Z' }) }; },
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Revoke Pixel 7' }));
    fireEvent.click(screen.getByRole('button', { name: en.users.devices.revokeConfirm }));
    expect(await screen.findByText(en.users.devices.reasonRequired)).toBeTruthy();
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(0);
    fireEvent.change(screen.getByLabelText(en.users.devices.reasonLabel), { target: { value: 'Phone lost' } });
    fireEvent.click(screen.getByRole('button', { name: en.users.devices.revokeConfirm }));
    await waitFor(() => expect(screen.getByText(en.users.devices.state.revoked)).toBeTruthy());
    expect(calls.find((c) => c.method === 'POST')).toMatchObject({ path: '/api/devices/dev1/revoke', body: { reason: 'Phone lost' } });
  });

  it('ordering a wipe asks for a reason and shows Wipe ordered', async () => {
    let ordered = false;
    const { calls } = setup('tab', {
      'GET /api/users/u2/devices': () => ({ body: { items: [device(ordered ? { wipeRequestedAt: '2026-12-11T10:00:00Z' } : {})] } }),
      'POST /api/devices/dev1/wipe': () => { ordered = true; return { body: {} }; },
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Order a wipe of Pixel 7' }));
    fireEvent.change(screen.getByLabelText(en.users.devices.reasonLabel), { target: { value: 'Stolen' } });
    fireEvent.click(screen.getByRole('button', { name: en.users.devices.wipeConfirm }));
    await waitFor(() => expect(screen.getByText(en.users.devices.state.wipeOrdered)).toBeTruthy());
    expect(calls.find((c) => c.method === 'POST')).toMatchObject({ path: '/api/devices/dev1/wipe', body: { reason: 'Stolen' } });
  });

  it('says so in the confirmation when the phone is the signed-in user own', async () => {
    setup('tab', { 'GET /api/me': () => ({ body: { ...adminMe, id: 'u2' } }) });
    fireEvent.click(await screen.findByRole('button', { name: 'Revoke Pixel 7' }));
    expect(await screen.findByText(en.users.devices.ownPhone)).toBeTruthy();
  });

  it('does not say so for someone else\'s phone', async () => {
    setup('tab');
    fireEvent.click(await screen.findByRole('button', { name: 'Revoke Pixel 7' }));
    expect(screen.queryByText(en.users.devices.ownPhone)).toBeNull();
  });

  it('a refusal for a user outside the caller\'s countries says who can do it', async () => {
    setup('tab', {
      'POST /api/devices/dev1/revoke': () => ({ status: 403, body: { error: 'device_scope', params: { needsRole: 'Country Manager' } } }),
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Revoke Pixel 7' }));
    fireEvent.change(screen.getByLabelText(en.users.devices.reasonLabel), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: en.users.devices.revokeConfirm }));
    expect(await screen.findByText(/Ask a Country manager of one of their countries, or a System Admin/i)).toBeTruthy();
  });

  it('renders in Arabic, right to left, with Latin digits and the Arabic status', async () => {
    const { view } = setup('tab', {}, 'ar');
    expect(await screen.findByText(ar.users.devices.state.active)).toBeTruthy();
    expect(document.documentElement.dir).toBe('rtl');
    expect(view.container.textContent).not.toMatch(/[\u0660-\u0669]/);
    expect(view.container.textContent).toMatch(/2026|10/);
  });
});

describe('the tab on the Users page', () => {
  it('is offered to a System Admin and opens the phones', async () => {
    setup('users');
    fireEvent.click(await screen.findByRole('button', { name: en.users.manage }));
    fireEvent.click(await screen.findByRole('tab', { name: en.users.devicesTab }));
    expect(await screen.findByText('Pixel 7')).toBeTruthy();
  });
  it('is not offered to a case worker', async () => {
    const { calls } = setup('users', { 'GET /api/me': () => ({ body: workerMe }) });
    fireEvent.click(await screen.findByRole('button', { name: en.users.manage }));
    await screen.findByText(en.users.grantTitle);
    expect(screen.queryByRole('tab', { name: en.users.devicesTab })).toBeNull();
    expect(calls.some((c) => c.path.endsWith('/devices'))).toBe(false);
  });
});
