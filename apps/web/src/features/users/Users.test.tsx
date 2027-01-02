import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultPermissions } from '@bms/shared';
import ar from '../../../../../packages/shared/src/i18n/ar.json';
import en from '../../../../../packages/shared/src/i18n/en.json';
import { createI18n } from '../../i18n';
import { Users } from './Users';

const GZ = '11111111-1111-4111-8111-111111111111';
const countries = { items: [{ id: GZ, code: 'GZ', nameAr: 'غزة', nameEn: 'Gaza', currency: 'ILS', phoneCode: '+970', timeZone: 'Asia/Gaza', settings: {}, lockedAt: null }], nextCursor: null };
const users = { items: [{ id: 'u2', email: 'omar@example.org', nameEn: 'Omar', nameAr: null, locale: 'en', deactivatedAt: null, roles: [] }], nextCursor: null };

type Reply = { status?: number; body?: unknown };
interface Call { method: string; path: string; body: unknown }

function setup(routes: Record<string, () => Reply> = {}, lang: 'en' | 'ar' = 'en') {
  const calls: Call[] = [];
  const all: Record<string, () => Reply> = {
    'GET /api/users': () => ({ body: users }),
    'GET /api/countries': () => ({ body: countries }),
    'POST /api/users/create': () => ({ status: 201, body: { id: 'new' } }),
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
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nextProvider i18n={createI18n(lang)}>
        <MemoryRouter><Users /></MemoryRouter>
      </I18nextProvider>
    </QueryClientProvider>,
  );
  return calls;
}

const change = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the role list', () => {
  it('in Arabic says "office manager" with no country in it, and the country stands beside each role that is added', async () => {
    const EG = '22222222-2222-4222-8222-222222222222';
    const two = { items: [{ ...countries.items[0]!, id: EG, code: 'EG', nameAr: 'مصر', nameEn: 'Egypt' }, ...countries.items], nextCursor: null };
    setup({ 'GET /api/countries': () => ({ body: two }) }, 'ar');
    fireEvent.click(screen.getByRole('tab', { name: ar.users.createTab }));
    await screen.findByRole('option', { name: 'مصر' });
    for (const country of [EG, GZ]) {
      change(screen.getByLabelText(ar.common.country), country);
      expect(screen.getByRole('option', { name: 'مدير مكتب' })).toBeTruthy();
      change(screen.getByLabelText(ar.common.role), 'country_manager');
      fireEvent.click(screen.getByRole('button', { name: ar.users.addGrant }));
    }
    expect(screen.getByText('مصر · مدير مكتب')).toBeTruthy();
    expect(screen.getByText('غزة · مدير مكتب')).toBeTruthy();
  });
});

describe('create user: System Admin in all countries', () => {
  it('hides the role picker and sends systemAdmin with no roles', async () => {
    const calls = setup();
    fireEvent.click(screen.getByRole('tab', { name: en.users.createTab }));
    await screen.findByRole('option', { name: 'Gaza' });
    change(screen.getByLabelText(en.users.email), 'new@example.org');
    change(screen.getByLabelText(en.users.nameEn), 'New Admin');
    change(screen.getByLabelText(en.users.tempPassword), 'Abcdefgh1234!');
    expect(screen.getByRole('button', { name: en.users.addGrant })).toBeTruthy();
    fireEvent.click(screen.getByLabelText(en.users.systemAdminAll));
    expect(screen.getByText(en.users.systemAdminAllHint)).toBeTruthy();
    expect(screen.queryByRole('button', { name: en.users.addGrant })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: en.users.createButton }));
    await screen.findByText(en.users.created);
    const create = calls.find((c) => c.path === '/api/users/create')!;
    expect(create.body).toMatchObject({ email: 'new@example.org', systemAdmin: true, roles: [] });
  });

  it('without the box, the create body has no systemAdmin field (unchanged from before)', async () => {
    const calls = setup();
    fireEvent.click(screen.getByRole('tab', { name: en.users.createTab }));
    await screen.findByRole('option', { name: 'Gaza' });
    change(screen.getByLabelText(en.users.email), 'new@example.org');
    change(screen.getByLabelText(en.users.nameEn), 'New');
    change(screen.getByLabelText(en.users.tempPassword), 'Abcdefgh1234!');
    fireEvent.click(screen.getByRole('button', { name: en.users.addGrant }));
    fireEvent.click(screen.getByRole('button', { name: en.users.createButton }));
    await screen.findByText(en.users.created);
    const create = calls.find((c) => c.path === '/api/users/create')!;
    expect(create.body).not.toHaveProperty('systemAdmin');
  });

  it('a role in one country next to System Admin in another combines duties: warned, confirmed and sent', async () => {
    const EG = '22222222-2222-4222-8222-222222222222';
    const calls = setup({ 'GET /api/countries': () => ({ body: { items: [...countries.items, { ...countries.items[0], id: EG, code: 'EG', nameEn: 'Egypt' }], nextCursor: null } }) });
    fireEvent.click(screen.getByRole('tab', { name: en.users.createTab }));
    await screen.findByRole('option', { name: 'Egypt' });
    change(screen.getByLabelText(en.users.email), 'new@example.org');
    change(screen.getByLabelText(en.users.nameEn), 'New');
    change(screen.getByLabelText(en.users.tempPassword), 'Abcdefgh1234!');
    const add = (c: string, r: string) => {
      change(screen.getByLabelText(en.common.country), c);
      change(screen.getByLabelText(en.common.role), r);
      fireEvent.click(screen.getByRole('button', { name: en.users.addGrant }));
    };
    add(GZ, 'case_worker');
    expect(screen.queryByText(en.users.dutiesWarning)).toBeNull();
    add(EG, 'system_admin');
    expect(screen.getByText(en.users.dutiesWarning).closest('p')!.textContent).toContain('In: Gaza.');
    fireEvent.click(screen.getByRole('button', { name: en.users.createButton }));
    expect(await screen.findByText(en.users.err.duties)).toBeTruthy();
    expect(calls.some((c) => c.path === '/api/users/create')).toBe(false);
    fireEvent.click(screen.getByLabelText(en.users.dutiesConfirm));
    fireEvent.click(screen.getByRole('button', { name: en.users.createButton }));
    await screen.findByText(en.users.created);
    expect(calls.find((c) => c.path === '/api/users/create')!.body).toMatchObject({ confirmDuties: true });
  });

  it('without the box, no roles is refused before sending, with the new text', async () => {
    const calls = setup();
    fireEvent.click(screen.getByRole('tab', { name: en.users.createTab }));
    change(screen.getByLabelText(en.users.email), 'new@example.org');
    change(screen.getByLabelText(en.users.nameEn), 'New');
    change(screen.getByLabelText(en.users.tempPassword), 'Abcdefgh1234!');
    fireEvent.click(screen.getByRole('button', { name: en.users.createButton }));
    expect(await screen.findByText(en.users.needGrant)).toBeTruthy();
    expect(calls.some((c) => c.path === '/api/users/create')).toBe(false);
  });
});

describe('invite user', () => {
  const invite = async (reply: Reply) => {
    setup({ 'POST /api/users': () => reply });
    change(screen.getByLabelText(en.users.email), 'typed@example.org');
    change(screen.getByLabelText(en.users.nameEn), 'Invited Person');
    fireEvent.click(screen.getByRole('button', { name: en.users.inviteButton }));
  };
  const done = (email: string) => en.users.inviteDone.replace('{email}', email);

  it('an email that exists says so', async () => {
    await invite({ status: 409, body: { message: 'a user with this email already exists' } });
    expect(await screen.findByText(en.users.exists)).toBeTruthy();
    expect(screen.queryByText(en.common.error)).toBeNull();
  });

  it('a mail that could not be sent says the person was not added', async () => {
    await invite({ status: 502, body: { error: 'invite_not_sent', message: 'x' } });
    expect(await screen.findByText(en.users.err.inviteNotSent)).toBeTruthy();
    expect(screen.queryByText(en.common.error)).toBeNull();
    expect((screen.getByLabelText(en.users.email) as HTMLInputElement).value).toBe('typed@example.org');
  });

  it('success names the email and the temporary password', async () => {
    await invite({ status: 201, body: { id: 'new', email: 'saved@example.org' } });
    expect(await screen.findByText(done('saved@example.org'))).toBeTruthy();
    expect((screen.getByLabelText(en.users.email) as HTMLInputElement).value).toBe('');
  });

  it('success without an email in the answer shows the typed address', async () => {
    await invite({ status: 201, body: { ok: true } });
    expect(await screen.findByText(done('typed@example.org'))).toBeTruthy();
  });
});

describe('manage user', () => {
  async function openManage() {
    fireEvent.click(await screen.findByRole('button', { name: en.users.manage }));
    change(screen.getByLabelText(en.common.reasonOptional), 'Lost phone');
  }

  it('makes the user System Admin in all countries after a confirmation, and says how many were added', async () => {
    const calls = setup({ 'POST /api/users/u2/system-admin': () => ({ body: { ok: true, added: 3 } }) });
    await openManage();
    fireEvent.click(screen.getByRole('button', { name: en.users.makeSystemAdmin }));
    expect(calls.some((c) => c.path === '/api/users/u2/system-admin')).toBe(false);
    expect(screen.getByText('Give omar@example.org full access to the whole system, in every country?')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: en.users.makeSystemAdminYes }));
    expect(await screen.findByText('System Admin added in 3 countries.')).toBeTruthy();
    expect(calls.find((c) => c.path === '/api/users/u2/system-admin')!.body).toEqual({ reason: 'Lost phone' });
  });

  it('make System Admin that combines duties: the server asks, the warning names the country, and the tick is sent', async () => {
    let asked = 0;
    const calls = setup({ 'POST /api/users/u2/system-admin': () => (++asked === 1
      ? { status: 409, body: { error: 'duties_confirmation_required', message: 'x', params: { countryIds: [GZ] } } }
      : { body: { ok: true, added: 1 } }) });
    await openManage();
    fireEvent.click(screen.getByRole('button', { name: en.users.makeSystemAdmin }));
    fireEvent.click(screen.getByRole('button', { name: en.users.makeSystemAdminYes }));
    expect((await screen.findByText(en.users.dutiesWarning)).closest('p')!.textContent).toContain('In: Gaza.');
    const yes = () => screen.getByRole('button', { name: en.users.makeSystemAdminYes }) as HTMLButtonElement;
    expect(yes().disabled).toBe(true);
    fireEvent.click(screen.getByLabelText(en.users.dutiesConfirm));
    fireEvent.click(yes());
    expect(await screen.findByText('System Admin added in 1 country.')).toBeTruthy();
    expect(calls.filter((c) => c.path === '/api/users/u2/system-admin').map((c) => c.body)).toEqual([{ reason: 'Lost phone' }, { reason: 'Lost phone', confirmDuties: true }]);
  });

  it('make System Admin can be cancelled, and nothing is sent', async () => {
    const calls = setup();
    await openManage();
    fireEvent.click(screen.getByRole('button', { name: en.users.makeSystemAdmin }));
    const group = screen.getByRole('group', { name: 'Give omar@example.org full access to the whole system, in every country?' });
    fireEvent.click(within(group).getByRole('button', { name: en.common.cancel }));
    expect(screen.queryByRole('button', { name: en.users.makeSystemAdminYes })).toBeNull();
    expect(calls.some((c) => c.path === '/api/users/u2/system-admin')).toBe(false);
  });

  it('reset two-step asks to confirm, then shows the refusal text by code', async () => {
    const calls = setup({ 'POST /api/users/u2/mfa-reset': () => ({ status: 409, body: { error: 'mfa_not_applicable', message: 'x' } }) });
    await openManage();
    fireEvent.click(screen.getByRole('button', { name: en.users.resetMfa }));
    expect(calls.some((c) => c.path === '/api/users/u2/mfa-reset')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: en.users.resetMfaYes }));
    expect(await screen.findByText(en.users.err.mfaNotApplicable)).toBeTruthy();
    expect(screen.queryByText(/mfa_not_applicable/)).toBeNull();
    expect(calls.find((c) => c.path === '/api/users/u2/mfa-reset')!.body).toEqual({ reason: 'Lost phone' });
  });

  it('shows Resend invite (not Reset password) while first sign-in is pending, after a confirm naming the email', async () => {
    const calls = setup({
      'GET /api/users/u2/sign-in-status': () => ({ body: { applicable: true, firstSignInPending: true } }),
      'POST /api/users/u2/resend-invite': () => ({ body: { ok: true } }),
    });
    await openManage();
    expect(await screen.findByRole('button', { name: en.users.resendInvite })).toBeTruthy();
    expect(screen.queryByRole('button', { name: en.users.resetPassword })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: en.users.resendInvite }));
    expect(calls.some((c) => c.path === '/api/users/u2/resend-invite')).toBe(false);
    expect(screen.getByText(/Cognito will email a new temporary password to omar@example.org/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: en.users.resendInviteYes }));
    expect(await screen.findByText(/Invite sent\. omar@example\.org/)).toBeTruthy();
    expect(calls.find((c) => c.path === '/api/users/u2/resend-invite')!.body).toEqual({ reason: 'Lost phone' });
  });

  it('shows Reset password after first sign-in; the refusal for your own account is shown by code', async () => {
    const calls = setup({
      'GET /api/users/u2/sign-in-status': () => ({ body: { applicable: true, firstSignInPending: false } }),
      'POST /api/users/u2/reset-password': () => ({ status: 409, body: { error: 'cannot_reset_own_password', message: 'x' } }),
    });
    await openManage();
    fireEvent.click(await screen.findByRole('button', { name: en.users.resetPassword }));
    expect(screen.queryByRole('button', { name: en.users.resendInvite })).toBeNull();
    expect(screen.getByText(/omar@example.org will get a code by email and must choose a new password at the next sign-in/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: en.users.resetPasswordYes }));
    expect(await screen.findByText(en.users.err.cannotResetOwn)).toBeTruthy();
    expect(calls.find((c) => c.path === '/api/users/u2/reset-password')!.body).toEqual({ reason: 'Lost phone' });
  });

  it('shows neither button for a user without a password sign-in', async () => {
    setup({ 'GET /api/users/u2/sign-in-status': () => ({ body: { applicable: false, firstSignInPending: false } }) });
    await openManage();
    await screen.findByRole('button', { name: en.users.resetMfa });
    expect(screen.queryByRole('button', { name: en.users.resetPassword })).toBeNull();
    expect(screen.queryByRole('button', { name: en.users.resendInvite })).toBeNull();
  });

  it('reset two-step success says what happens next', async () => {
    setup({ 'POST /api/users/u2/mfa-reset': () => ({ status: 200, body: { ok: true } }) });
    await openManage();
    fireEvent.click(screen.getByRole('button', { name: en.users.resetMfa }));
    fireEvent.click(screen.getByRole('button', { name: en.users.resetMfaYes }));
    await waitFor(() => expect(screen.getByText(en.users.resetMfaDone)).toBeTruthy());
  });

  const holds = { status: 409, body: { error: 'holds_families', message: 'x', params: { count: 7, countries: [{ countryId: GZ, families: 7 }] } } };
  it('deactivating a case worker first says how many families they have, with a link to them; then deactivates anyway', async () => {
    let first = true;
    const calls = setup({ 'POST /api/users/u2/deactivate': () => { const r = first ? holds : { body: { ok: true } }; first = false; return r; } });
    await openManage();
    fireEvent.click(screen.getByRole('button', { name: en.users.deactivate }));
    const block = await screen.findByRole('group', { name: en.users.holdsFamilies.replace('{count}', '7') });
    // the button pressed is gone: the question takes the focus, so it is read out and the keyboard goes on from it
    expect(document.activeElement).toBe(block);
    expect(within(block).getByRole('link', { name: 'Reassign families in Gaza' }).getAttribute('href')).toBe(`/beneficiaries?country=${GZ}&worker=u2`);
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(within(block).getByRole('button', { name: en.users.deactivateAnyway }));
    expect(await screen.findByText(en.users.done)).toBeTruthy();
    expect(calls.filter((c) => c.path === '/api/users/u2/deactivate').map((c) => c.body)).toEqual([{ reason: 'Lost phone' }, { reason: 'Lost phone', confirmFamilies: true }]);
    expect(screen.queryByRole('button', { name: en.users.deactivateAnyway })).toBeNull();
  });

  it('Cancel leaves the case worker active', async () => {
    const calls = setup({ 'POST /api/users/u2/deactivate': () => holds });
    await openManage();
    fireEvent.click(screen.getByRole('button', { name: en.users.deactivate }));
    const block = await screen.findByRole('group', { name: /families: 7/ });
    fireEvent.click(within(block).getByRole('button', { name: en.common.cancel }));
    expect(screen.getByRole('button', { name: en.users.deactivate })).toBeTruthy();
    expect(calls.filter((c) => c.path === '/api/users/u2/deactivate')).toHaveLength(1);
  });

  it('another refusal is shown as before, without the families question', async () => {
    setup({ 'POST /api/users/u2/deactivate': () => ({ status: 409, body: { error: 'admin_floor' } }) });
    await openManage();
    fireEvent.click(screen.getByRole('button', { name: en.users.deactivate }));
    expect(await screen.findByText(en.users.err.adminFloor)).toBeTruthy();
    expect(screen.queryByRole('button', { name: en.users.deactivateAnyway })).toBeNull();
  });
});

describe('reactivate a deactivated user', () => {
  const caseWorker = [{ countryId: GZ, roles: ['case_worker'], permissions: [...defaultPermissions(['case_worker']), 'export'] }];
  const gone = (access: unknown[] = caseWorker) => ({ items: [{ ...users.items[0]!, deactivatedAt: '2026-12-01T00:00:00Z', access }], nextCursor: null });
  const PATH = '/api/users/u2/reactivate';
  async function ask(routes: Record<string, () => Reply> = {}, access?: unknown[], T: typeof en = en, lang: 'en' | 'ar' = 'en') {
    const calls = setup({ 'GET /api/users': () => ({ body: gone(access) }), [`POST ${PATH}`]: () => ({ body: { ok: true } }), ...routes }, lang);
    fireEvent.click(await screen.findByRole('button', { name: T.users.manage }));
    fireEvent.click(screen.getByRole('button', { name: T.users.reactivate }));
    return { calls, block: screen.getByRole('group', { name: T.users.reactivateConfirm.replace('{email}', 'omar@example.org') }) };
  }
  const yes = (block: HTMLElement) => fireEvent.click(within(block).getByRole('button', { name: en.users.reactivateYes }));

  it('is offered instead of Deactivate, and an active person has only Deactivate', async () => {
    setup({ 'GET /api/users': () => ({ body: gone() }) });
    fireEvent.click(await screen.findByRole('button', { name: en.users.manage }));
    expect(screen.getByRole('button', { name: en.users.reactivate })).toBeTruthy();
    expect(screen.queryByRole('button', { name: en.users.deactivate })).toBeNull();
    cleanup();
    setup();
    fireEvent.click(await screen.findByRole('button', { name: en.users.manage }));
    expect(screen.queryByRole('button', { name: en.users.reactivate })).toBeNull();
    expect(screen.getByRole('button', { name: en.users.deactivate })).toBeTruthy();
  });

  it('shows the role and country that come back, sends nothing before Yes, then what was shown and the reason', async () => {
    const { calls, block } = await ask();
    expect(document.activeElement).toBe(block);
    expect(within(block).getByText('Case worker · customised: Gaza')).toBeTruthy();
    expect(within(block).getByText(en.users.reactivateNote)).toBeTruthy();
    expect(document.getElementById(block.getAttribute('aria-describedby')!)?.textContent).toContain('Case worker · customised: Gaza');
    expect(within(block).queryByText(en.users.reactivateAdmin)).toBeNull();
    change(screen.getByLabelText(en.common.reasonOptional), 'Back from leave');
    expect(calls.some((c) => c.path === PATH)).toBe(false);
    yes(block);
    expect(await screen.findByText(en.users.reactivateDone)).toBeTruthy();
    expect(calls.find((c) => c.path === PATH)!.body).toEqual({ opened: caseWorker, reason: 'Back from leave' });
  });

  it('warns that a System Admin gets everything back', async () => {
    const { block } = await ask({}, [{ countryId: GZ, roles: ['system_admin'], permissions: defaultPermissions(['system_admin']) }]);
    expect(within(block).getByText(en.users.reactivateAdmin)).toBeTruthy();
  });

  it('says when no role is left', async () => {
    const { block } = await ask({}, []);
    expect(within(block).getByText(en.users.reactivateNoRoles)).toBeTruthy();
  });

  it('shows the saved access, not an unsaved change in the form above', async () => {
    const { block } = await ask();
    change(screen.getByLabelText(new RegExp(`^${en.common.role}`), { selector: 'select[id^="eu-"]' }), 'view_only');
    expect(within(block).getByText('Case worker · customised: Gaza')).toBeTruthy();
    expect(within(block).queryByText(/View only/)).toBeNull();
  });

  it.each([[true, 'reactivateDonePending'], [false, 'reactivateDoneReset']] as const)('first sign-in pending %s: says what to press next', async (firstSignInPending, text) => {
    const { block } = await ask({ 'GET /api/users/u2/sign-in-status': () => ({ body: { applicable: true, firstSignInPending } }) });
    yes(block);
    expect(await screen.findByText(en.users[text])).toBeTruthy();
  });

  it('access changed meanwhile: says so and reads the list again', async () => {
    const { calls, block } = await ask({ [`POST ${PATH}`]: () => ({ status: 409, body: { error: 'access_changed', message: 'x' } }) });
    const reads = () => calls.filter((c) => c.method === 'GET' && c.path === '/api/users').length;
    const before = reads();
    yes(block);
    expect(await screen.findByText(en.users.err.accessChanged)).toBeTruthy();
    expect(reads()).toBe(before + 1);
  });

  it('refused for lack of the permission: names who can', async () => {
    const { block } = await ask({ [`POST ${PATH}`]: () => ({ status: 403, body: { error: 'permission_denied', message: 'x' } }) });
    yes(block);
    expect(await screen.findByText(en.users.err.needsAdmin)).toBeTruthy();
  });

  it('Cancel sends nothing, and another question closes this one', async () => {
    const { calls, block } = await ask();
    fireEvent.click(within(block).getByRole('button', { name: en.common.cancel }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: en.users.reactivate })));
    fireEvent.click(screen.getByRole('button', { name: en.users.reactivate }));
    fireEvent.click(screen.getByRole('button', { name: en.users.resetMfa }));
    expect(screen.queryByRole('button', { name: en.users.reactivateYes })).toBeNull();
    expect(calls.some((c) => c.path === PATH)).toBe(false);
  });

  it('reads in Arabic', async () => {
    const { block } = await ask({}, undefined, ar as typeof en, 'ar');
    expect(within(block).getByText('أخصائي الحالات · مخصّص: غزة')).toBeTruthy();
    expect(within(block).getByRole('button', { name: ar.users.reactivateYes })).toBeTruthy();
  });
});
