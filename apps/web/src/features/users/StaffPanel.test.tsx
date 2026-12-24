import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultPermissions, type PermissionName } from '@bms/shared';
import ar from '../../../../../packages/shared/src/i18n/ar.json';
import en from '../../../../../packages/shared/src/i18n/en.json';
import { createI18n } from '../../i18n';
import { Users } from './Users';

const GZ = '11111111-1111-4111-8111-111111111111';
const EG = '22222222-2222-4222-8222-222222222222';
const country = (id: string, code: string, nameEn: string, nameAr: string) => ({ id, code, nameAr, nameEn, currency: 'ILS', phoneCode: '+970', timeZone: 'Asia/Gaza', settings: {}, lockedAt: null });

type Reply = { status?: number; body?: unknown };
interface Call { method: string; path: string; body: unknown }

/** The Users page of a Country Manager of Gaza and Egypt who may register staff in Gaza only. */
async function setup(routes: Record<string, () => Reply> = {}, o: { lang?: 'en' | 'ar'; deactivatedAt?: string } = {}) {
  const lang = o.lang ?? 'en';
  const calls: Call[] = [];
  const manager = defaultPermissions(['country_manager']);
  const all: Record<string, () => Reply> = {
    'GET /api/me': () => ({ body: { id: 'u1', email: 'cm@example.org', name_ar: null, name_en: 'CM', locale: lang, isSystemAdmin: false, countries: [
      { countryId: GZ, code: 'GZ', roles: ['country_manager'], permissions: [...manager, 'staff_accounts'] },
      { countryId: EG, code: 'EG', roles: ['country_manager'], permissions: manager }] } }),
    'GET /api/countries': () => ({ body: { items: [country(EG, 'EG', 'Egypt', 'مصر'), country(GZ, 'GZ', 'Gaza', 'غزة')], nextCursor: null } }),
    'GET /api/users': () => ({ body: { items: [{ id: 'u2', email: 'omar@example.org', nameEn: 'Omar', nameAr: null, locale: 'en', deactivatedAt: o.deactivatedAt ?? null, access: [{ countryId: GZ, roles: ['case_worker'], permissions: defaultPermissions(['case_worker']) }] }], nextCursor: null } }),
    'GET /api/users/u2/sign-in-status': () => ({ body: { applicable: true, firstSignInPending: true } }),
    'POST /api/users': () => ({ status: 201, body: { id: 'new', email: 'new@example.org' } }),
    'POST /api/users/create': () => ({ status: 201, body: { id: 'new' } }),
    'POST /api/users/u2/overrides': () => ({ body: { ok: true } }),
    'POST /api/users/u2/deactivate': () => ({ body: { ok: true } }),
    'POST /api/users/u2/resend-invite': () => ({ body: { ok: true } }),
    ...routes,
  };
  vi.stubGlobal('fetch', vi.fn(async (path: string, init: RequestInit = {}) => {
    const url = new URL(path, 'http://localhost');
    const method = (init.method ?? 'GET').toUpperCase();
    calls.push({ method, path: url.pathname, body: typeof init.body === 'string' ? JSON.parse(init.body) : null });
    const r = all[`${method} ${url.pathname}`]?.() ?? { status: 404, body: { message: 'no route' } };
    return new Response(JSON.stringify(r.body ?? {}), { status: r.status ?? 200 });
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(['me'], all['GET /api/me']!().body); // the shell has it before any page opens
  render(
    <QueryClientProvider client={client}>
      <I18nextProvider i18n={createI18n(lang)}><MemoryRouter><Users /></MemoryRouter></I18nextProvider>
    </QueryClientProvider>,
  );
  const T = (lang === 'ar' ? ar : en) as typeof en;
  await screen.findByRole('button', { name: T.users.manage });
  const open = () => {
    fireEvent.click(screen.getByRole('button', { name: T.users.manage }));
    return screen.getByRole('region', { name: 'omar@example.org' });
  };
  return { calls, open, T };
}
const change = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });
const options = (label: string) => within(screen.getByLabelText(label)).getAllByRole('option').map((o) => o.textContent);
const label = (p: PermissionName) => en.users.perms[p].label;
const removeButton = (p: PermissionName) => screen.getByRole('button', { name: en.users.removePermAria.replace('{permission}', label(p)).replace('{country}', 'Gaza') });
const sent = (calls: Call[], path: string) => calls.filter((c) => c.method === 'POST' && c.path === path).map((c) => c.body);

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('adding staff, as a Country Manager who may register staff', () => {
  it('both tabs offer the held country and the three staff roles only, and no System Admin', async () => {
    await setup();
    for (const tab of [en.users.inviteTab, en.users.createTab]) {
      fireEvent.click(screen.getByRole('tab', { name: tab }));
      expect(options(en.common.country)).toEqual(['Gaza']);
      expect(options(en.common.role)).toEqual(['Case worker', 'Intake only', 'View only']);
      expect(screen.queryByLabelText(en.users.systemAdminAll)).toBeNull();
    }
  });

  it('a held country that is locked is not offered', async () => {
    await setup({ 'GET /api/countries': () => ({ body: { items: [country(EG, 'EG', 'Egypt', 'مصر'), { ...country(GZ, 'GZ', 'Gaza', 'غزة'), lockedAt: '2026-12-20T00:00:00Z' }], nextCursor: null } }) });
    expect(within(screen.getByLabelText(en.common.country)).queryAllByRole('option')).toEqual([]);
  });

  it('an invitation needs a country and a role, and carries them', async () => {
    const { calls } = await setup();
    change(screen.getByLabelText(en.users.email), 'new@example.org');
    change(screen.getByLabelText(en.users.nameEn), 'New');
    fireEvent.click(screen.getByRole('button', { name: en.users.inviteButton }));
    expect(screen.getByText(en.users.err.staffRoleRequired)).toBeTruthy();
    expect(sent(calls, '/api/users')).toEqual([]);
    change(screen.getByLabelText(en.common.role), 'view_only');
    fireEvent.click(screen.getByRole('button', { name: en.users.addGrant }));
    expect(screen.queryByText(en.users.err.staffRoleRequired)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: en.users.inviteButton }));
    expect(await screen.findByText(en.users.inviteDone.replace('{email}', 'new@example.org'))).toBeTruthy();
    expect(sent(calls, '/api/users')).toEqual([{ email: 'new@example.org', nameEn: 'New', locale: 'ar', roles: [{ countryId: GZ, role: 'view_only' }] }]);
    expect(screen.queryByRole('listitem')).toBeNull();
  });

  const create = async (reply?: Reply) => {
    const r = await setup(reply ? { 'POST /api/users/create': () => reply } : {});
    fireEvent.click(screen.getByRole('tab', { name: en.users.createTab }));
    change(screen.getByLabelText(en.users.email), 'new@example.org');
    change(screen.getByLabelText(en.users.nameEn), 'New');
    change(screen.getByLabelText(en.users.tempPassword), 'Abcdefgh1234!');
    fireEvent.click(screen.getByRole('button', { name: en.users.createButton }));
    expect(screen.getByText(en.users.err.staffRoleRequired)).toBeTruthy();
    expect(sent(r.calls, '/api/users/create')).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: en.users.addGrant }));
    fireEvent.click(screen.getByRole('button', { name: en.users.createButton }));
    return r;
  };
  it('direct creation sends the role', async () => {
    const { calls } = await create();
    await screen.findByText(en.users.created);
    expect(sent(calls, '/api/users/create')).toEqual([{ email: 'new@example.org', nameEn: 'New', locale: 'ar', roles: [{ countryId: GZ, role: 'case_worker' }], temporaryPassword: 'Abcdefgh1234!' }]);
  });
  it.each([
    [409, 'user_exists', en.users.err.userExists], [403, 'staff_role_not_allowed', en.users.err.staffRoleNotAllowed],
    [403, 'staff_country_not_allowed', en.users.err.staffCountryNotAllowed], [403, 'permission_denied', en.users.err.needsAdmin],
  ])('creation refused with %i %s says why and who can', async (status, error, text) => {
    await create({ status, body: { error, message: 'x' } });
    expect(await screen.findByText(text)).toBeTruthy();
  });
  it('an invitation to an email that exists does not send them to a list they cannot see', async () => {
    await setup({ 'POST /api/users': () => ({ status: 409, body: { error: 'user_exists', message: 'x' } }) });
    change(screen.getByLabelText(en.users.email), 'new@example.org');
    change(screen.getByLabelText(en.users.nameEn), 'New');
    fireEvent.click(screen.getByRole('button', { name: en.users.addGrant }));
    fireEvent.click(screen.getByRole('button', { name: en.users.inviteButton }));
    expect(await screen.findByText(en.users.err.userExists)).toBeTruthy();
  });
});

describe('own staff, as a Country Manager who may register staff', () => {
  it('shows what the person holds, and none of what only a System Admin does', async () => {
    const { open } = await setup();
    expect(screen.getByText(en.users.staffListNote)).toBeTruthy();
    const panel = open();
    expect(document.activeElement).toBe(within(panel).getByRole('heading', { name: en.users.editTitle }));
    for (const p of defaultPermissions(['case_worker'])) expect(removeButton(p)).toBeTruthy();
    expect(within(panel).queryByText(label('export'))).toBeNull();
    expect(within(panel).queryByRole('checkbox')).toBeNull();
    expect(within(panel).queryByRole('combobox')).toBeNull();
    expect(within(panel).queryByRole('tab')).toBeNull();
    await screen.findByRole('button', { name: en.users.resendInvite });
    for (const b of [en.users.saveChanges, en.users.makeSystemAdmin, en.users.resetMfa, en.users.resetPassword, en.users.reactivate]) expect(screen.queryByRole('button', { name: b })).toBeNull();
  });

  it('takes one permission away after a question that says only a System Admin can give it back', async () => {
    const { calls, open } = await setup();
    open();
    change(screen.getByLabelText(en.common.reasonOptional), 'New duties');
    fireEvent.click(removeButton('assistance_log'));
    const block = screen.getByRole('group', { name: 'Take “Log assistance” in Gaza away from omar@example.org? Only a System Admin can give it back.' });
    expect(document.activeElement).toBe(block);
    expect(within(block).queryByText(/This also takes away/)).toBeNull();
    expect(sent(calls, '/api/users/u2/overrides')).toEqual([]);
    fireEvent.click(within(block).getByRole('button', { name: en.users.removePermYes }));
    expect(await screen.findByText('“Log assistance” was taken away and stops now.')).toBeTruthy();
    expect(sent(calls, '/api/users/u2/overrides')).toEqual([{ countryId: GZ, permission: 'assistance_log', effect: 'revoke', reason: 'New duties' }]);
  });

  it('names what goes with it: the edit of a view, and a view that only came with its edit', async () => {
    const { calls, open } = await setup();
    open();
    fireEvent.click(removeButton('records'));
    expect(screen.getByText(`This also takes away: ${label('records_edit')}.`)).toBeTruthy();
    fireEvent.click(removeButton('distributions'));
    expect(screen.getByText(`This also takes away: ${label('distributions_view')}.`)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: en.common.cancel }));
    expect(screen.queryByRole('button', { name: en.users.removePermYes })).toBeNull();
    expect(sent(calls, '/api/users/u2/overrides')).toEqual([]);
  });

  it('sends the invitation again after a question', async () => {
    const { calls, open } = await setup();
    open();
    fireEvent.click(await screen.findByRole('button', { name: en.users.resendInvite }));
    expect(sent(calls, '/api/users/u2/resend-invite')).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: en.users.resendInviteYes }));
    expect(await screen.findByText(en.users.resendInviteDone.replace('{email}', 'omar@example.org'))).toBeTruthy();
    expect(sent(calls, '/api/users/u2/resend-invite')).toHaveLength(1);
  });

  it('someone who has signed in gets no invitation, and no password reset either', async () => {
    const { calls, open } = await setup({ 'GET /api/users/u2/sign-in-status': () => ({ body: { applicable: true, firstSignInPending: false } }) });
    open();
    await waitFor(() => expect(calls.some((c) => c.path.endsWith('/sign-in-status'))).toBe(true));
    await act(() => new Promise((r) => { setTimeout(r, 50); })); // the answer is on screen
    expect(screen.queryByRole('button', { name: en.users.resendInvite })).toBeNull();
    expect(screen.queryByRole('button', { name: en.users.resetPassword })).toBeNull();
  });

  it('deactivates only after a question that says who can undo it', async () => {
    const { calls, open } = await setup();
    open();
    fireEvent.click(screen.getByRole('button', { name: en.users.deactivate }));
    const block = screen.getByRole('group', { name: en.users.deactivateConfirm.replace('{email}', 'omar@example.org') });
    expect(within(block).getByText(en.users.deactivateUndo)).toBeTruthy();
    expect(sent(calls, '/api/users/u2/deactivate')).toEqual([]);
    fireEvent.click(within(block).getByRole('button', { name: en.users.deactivateYes }));
    expect(await screen.findByText(en.users.done)).toBeTruthy();
    expect(sent(calls, '/api/users/u2/deactivate')).toEqual([{ reason: '' }]);
  });

  it('a case worker with families: the count, the link and who can undo it, before deactivating anyway', async () => {
    let first = true;
    const { calls, open } = await setup({ 'POST /api/users/u2/deactivate': () => {
      if (!first) return { body: { ok: true } };
      first = false;
      return { status: 409, body: { error: 'holds_families', message: 'x', params: { count: 7, countries: [{ countryId: GZ, families: 7 }] } } };
    } });
    open();
    fireEvent.click(screen.getByRole('button', { name: en.users.deactivate }));
    fireEvent.click(screen.getByRole('button', { name: en.users.deactivateYes }));
    const block = await screen.findByRole('group', { name: en.users.holdsFamilies.replace('{count}', '7') });
    expect(within(block).getByText(en.users.deactivateUndo)).toBeTruthy();
    expect(within(block).getByRole('link', { name: 'Reassign families in Gaza' })).toBeTruthy();
    fireEvent.click(within(block).getByRole('button', { name: en.users.deactivateAnyway }));
    expect(await screen.findByText(en.users.done)).toBeTruthy();
    expect(sent(calls, '/api/users/u2/deactivate')).toEqual([{ reason: '' }, { reason: '', confirmFamilies: true }]);
  });

  it.each([
    ['other_role', en.users.err.staffOutOfReach.other_role], ['other_country', en.users.err.staffOutOfReach.other_country], ['self', en.users.err.staffOutOfReach.self],
    ['something_new', en.users.err.needsAdmin],
  ])('out of reach meanwhile (%s): says why', async (reason, text) => {
    const { open } = await setup({ 'POST /api/users/u2/deactivate': () => ({ status: 403, body: { error: 'staff_out_of_reach', message: 'x', params: { reason } } }) });
    open();
    fireEvent.click(screen.getByRole('button', { name: en.users.deactivate }));
    fireEvent.click(screen.getByRole('button', { name: en.users.deactivateYes }));
    expect(await screen.findByText(text)).toBeTruthy();
  });

  it('the permission was taken from them meanwhile: does not talk about registering', async () => {
    const gone = () => ({ status: 403, body: { error: 'staff_country_not_allowed', message: 'x', params: {} } });
    const { open } = await setup({ 'POST /api/users/u2/overrides': gone });
    open();
    fireEvent.click(removeButton('intake'));
    fireEvent.click(screen.getByRole('button', { name: en.users.removePermYes }));
    expect(await screen.findByText(en.users.err.needsAdmin)).toBeTruthy();
    expect(screen.queryByText(en.users.err.staffCountryNotAllowed)).toBeNull();
  });

  it('a question is read out with what follows from it, and Cancel goes back to the button that asked it', async () => {
    const { open } = await setup();
    open();
    const cancel = () => fireEvent.click(screen.getAllByRole('button', { name: en.common.cancel }).at(-1)!);
    fireEvent.click(screen.getByRole('button', { name: en.users.deactivate }));
    const said = document.getElementById(document.activeElement!.getAttribute('aria-describedby')!);
    expect(said?.textContent).toBe(en.users.deactivateUndo);
    cancel();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: en.users.deactivate })));
    fireEvent.click(await screen.findByRole('button', { name: en.users.resendInvite }));
    expect(document.activeElement!.hasAttribute('aria-describedby')).toBe(false);
    cancel();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: en.users.resendInvite })));
    fireEvent.click(removeButton('records'));
    cancel();
    await waitFor(() => expect(document.activeElement).toBe(removeButton('records')));
  });

  it('the list refused, when the permission was taken away: says why and who can', async () => {
    let first = true;
    const { open } = await setup({ 'GET /api/users': () => {
      if (!first) return { status: 403, body: { error: 'permission_denied', message: 'x' } };
      first = false;
      return { body: { items: [{ id: 'u2', email: 'omar@example.org', nameEn: 'Omar', nameAr: null, locale: 'en', deactivatedAt: null, access: [{ countryId: GZ, roles: ['view_only'], permissions: defaultPermissions(['view_only']) }] }], nextCursor: null } };
    } });
    open();
    fireEvent.click(removeButton('records'));
    fireEvent.click(screen.getByRole('button', { name: en.users.removePermYes }));
    expect(await screen.findByText(en.users.err.needsAdmin)).toBeTruthy();
    expect(screen.queryByText(en.common.error)).toBeNull();
  });

  it('a deactivated person: only a System Admin can reactivate them', async () => {
    const { open } = await setup({}, { deactivatedAt: '2026-12-01T00:00:00Z' });
    const panel = open();
    expect(within(panel).getByText(en.users.reactivateWho)).toBeTruthy();
    for (const b of [en.users.reactivate, en.users.deactivate, en.users.resendInvite]) expect(screen.queryByRole('button', { name: b })).toBeNull();
  });

  it('reads in Arabic', async () => {
    const { open, T } = await setup({}, { lang: 'ar' });
    expect(options(T.common.role)).toEqual(['أخصائي الحالات', 'استقبال فقط', 'عرض فقط']);
    const panel = open();
    expect(within(panel).getByText('غزة · أخصائي الحالات')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: T.users.deactivate }));
    expect(screen.getByText('لا يستطيع التراجع عن هذا إلا مدير النظام.')).toBeTruthy();
  });
});
