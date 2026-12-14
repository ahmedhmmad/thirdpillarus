import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import en from '../../../../../packages/shared/src/i18n/en.json';
import { createI18n } from '../../i18n';
import { routes } from '../../app/routes';
import { clearAccessToken, getAccessToken, setAccessToken } from '../auth/cognitoToken';

const me = { id: 'u1', email: 'sara@example.org', name_ar: null, name_en: 'Sara', locale: 'en', isSystemAdmin: false, countries: [] };

function open(path: string) {
  vi.stubGlobal('fetch', vi.fn(async (p: string) => {
    const name = new URL(p, 'http://localhost').pathname;
    if (name === '/api/me') return new Response(JSON.stringify(me), { status: 200 });
    if (name === '/api/me/mfa') return new Response(JSON.stringify({ applicable: true, enabled: false }), { status: 200 });
    if (name === '/api/countries') return new Response(JSON.stringify({ items: [], nextCursor: null }), { status: 200 });
    if (name === '/api/notifications') return new Response(JSON.stringify({ items: [], unread: 0 }), { status: 200 });
    return new Response('{}', { status: 404 });
  }));
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={qc}><I18nextProvider i18n={createI18n('en')}><RouterProvider router={router} /></I18nextProvider></QueryClientProvider>);
  return router;
}
afterEach(async () => {
  cleanup(); vi.unstubAllGlobals();
  await new Promise((r) => setTimeout(r, 5)); // let the token-drop timers of the closed page run before the next test sets one
  clearAccessToken();
});

describe('Settings page', () => {
  it('the sidebar shows Settings and no Two-step item', async () => {
    open('/');
    const settings = await screen.findByRole('link', { name: en.nav.settings });
    expect(settings.getAttribute('href')).toBe('/settings');
    expect(screen.queryByRole('link', { name: 'Two-step sign-in' })).toBeNull();
  });

  it('opens on Profile; ?tab=security opens Security with two-step and the password section', async () => {
    const router = open('/settings');
    expect(await screen.findByRole('heading', { level: 1, name: en.settings.title })).toBeTruthy();
    expect(screen.getByRole('tab', { name: en.settings.tabs.profile }).getAttribute('aria-selected')).toBe('true');
    fireEvent.click(screen.getByRole('tab', { name: en.settings.tabs.security }));
    expect(router.state.location.search).toBe('?tab=security');
    expect(await screen.findByRole('heading', { name: en.twoStep.title })).toBeTruthy();
    expect(screen.getByRole('heading', { name: en.settings.password.title })).toBeTruthy();
  });

  it('the old /account/two-step path redirects to the Security tab', async () => {
    const router = open('/account/two-step');
    expect(await screen.findByRole('heading', { name: en.settings.password.title })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/settings');
    expect(router.state.location.search).toBe('?tab=security');
  });

  it('leaving the Security tab drops the access token', async () => {
    setAccessToken('ACCESS-TOKEN');
    open('/settings?tab=security');
    await screen.findByRole('heading', { name: en.settings.password.title });
    expect(getAccessToken()).toBe('ACCESS-TOKEN');
    fireEvent.click(screen.getByRole('tab', { name: en.settings.tabs.profile }));
    await vi.waitFor(() => expect(getAccessToken()).toBeNull());
  });
});
