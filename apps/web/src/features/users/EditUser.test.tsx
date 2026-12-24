import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultPermissions, PERMISSIONS, type PermissionName, type Role } from '@bms/shared';
import ar from '../../../../../packages/shared/src/i18n/ar.json';
import en from '../../../../../packages/shared/src/i18n/en.json';
import { createI18n } from '../../i18n';
import { ORDER } from './EditUser';
import { Users } from './Users';

const GZ = '11111111-1111-4111-8111-111111111111';
const EG = '22222222-2222-4222-8222-222222222222';
const country = (id: string, code: string, nameEn: string, nameAr: string) => ({ id, code, nameAr, nameEn, currency: 'ILS', phoneCode: '+970', timeZone: 'Asia/Gaza', settings: {}, lockedAt: null });
const at = (countryId: string, roles: Role[], add: PermissionName[] = []) => ({ countryId, roles, permissions: [...defaultPermissions(roles), ...add] });

/** The Users page on a server that keeps what PUT /access sends. */
function setup(access: ReturnType<typeof at>[], o: { me?: string; lang?: 'en' | 'ar'; refuse?: { status: number; body: unknown } } = {}) {
  const T = (o.lang === 'ar' ? ar : en) as typeof en;
  const puts: { access: ReturnType<typeof at>[]; opened?: ReturnType<typeof at>[]; confirmDuties?: boolean; reason?: string }[] = [];
  let now = access;
  vi.stubGlobal('fetch', vi.fn(async (path: string, init: RequestInit = {}) => {
    const url = new URL(path, 'http://localhost');
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    if (init.method === 'PUT' && url.pathname === '/api/users/u2/access') {
      puts.push(JSON.parse(String(init.body)));
      if (o.refuse) return json(o.refuse.body, o.refuse.status);
      now = puts.at(-1)!.access;
      return json({ ok: true });
    }
    if (url.pathname === '/api/me') return json({ id: o.me ?? 'u1', email: 'a@example.org', name_ar: null, name_en: 'A', locale: 'en', isSystemAdmin: true, countries: [] });
    if (url.pathname === '/api/countries') return json({ items: [country(GZ, 'GZ', 'Gaza', 'غزة'), country(EG, 'EG', 'Egypt', 'مصر')], nextCursor: null });
    if (url.pathname === '/api/users') return json({ items: [{ id: 'u2', email: 'reem@example.org', nameEn: 'Reem', nameAr: null, locale: 'en', deactivatedAt: null, access: now }], nextCursor: null });
    return json({ message: 'no route' }, 404);
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <I18nextProvider i18n={createI18n(o.lang ?? 'en')}><MemoryRouter><Users /></MemoryRouter></I18nextProvider>
    </QueryClientProvider>,
  );
  const open = async () => {
    fireEvent.click(await screen.findByRole('button', { name: T.users.manage }));
    return screen.findByRole('form', { name: T.users.editTitle });
  };
  /** Another admin changes the person, and the page reads the list again. */
  const elsewhere = async (access: ReturnType<typeof at>[], reload = true) => { now = access; if (reload) await act(() => client.invalidateQueries({ queryKey: ['users'] })); };
  return { puts, open, elsewhere, T };
}
const label = (p: PermissionName) => en.users.perms[p].label;
const box = (form: HTMLElement, p: PermissionName) => within(form).getByRole('checkbox', { name: new RegExp(`^${label(p)}`) }) as HTMLInputElement;
const save = (form: HTMLElement) => fireEvent.click(within(form).getByRole('button', { name: en.users.saveChanges }));

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('Edit user: permissions', () => {
  it('a tick makes the person Customised, on the form and in the list; Reset to role defaults undoes it', async () => {
    const { puts, open } = setup([at(GZ, ['case_worker'])]);
    const form = await open();
    expect(within(form).queryByText(en.users.customised)).toBeNull();
    expect(box(form, 'programs_view').checked).toBe(true);
    fireEvent.click(box(form, 'programs'));
    expect(within(form).getByText(en.users.customised)).toBeTruthy();
    expect(within(form).getByText(en.users.programsGlobal)).toBeTruthy();
    save(form);
    expect(await screen.findByRole('cell', { name: 'Case worker · customised' })).toBeTruthy();
    expect(puts[0]!.access[0]!.permissions).toEqual(expect.arrayContaining(['programs', 'programs_view']));

    fireEvent.click(within(form).getByRole('button', { name: en.users.reset }));
    expect(box(form, 'programs').checked).toBe(false);
    expect(within(form).queryByText(en.users.customised)).toBeNull();
    save(form);
    expect(await screen.findByRole('cell', { name: 'Case worker' })).toBeTruthy();
    expect(puts[1]!.access).toEqual([at(GZ, ['case_worker'])]);
  });

  it('ticking edit ticks view, unticking view unticks edit', async () => {
    const form = await setup([at(GZ, ['view_only', 'finance'])]).open();
    fireEvent.click(box(form, 'distributions'));
    expect(box(form, 'distributions_view').checked).toBe(true);
    fireEvent.click(box(form, 'distributions_view'));
    expect(box(form, 'distributions').checked).toBe(false);
  });

  it('choosing a role fills in its permissions, and what it can never hold is off with the reason', async () => {
    const form = await setup([at(GZ, ['case_worker'], ['programs'])]).open();
    fireEvent.change(within(form).getByLabelText(en.common.role), { target: { value: 'view_only' } });
    const ticked = within(form).getAllByRole('checkbox').filter((c) => (c as HTMLInputElement).checked);
    expect(ticked).toHaveLength(defaultPermissions(['view_only']).length);
    expect(box(form, 'export').disabled).toBe(false);
    expect(box(form, 'distributions').disabled).toBe(true);
    expect(within(form).getAllByText('Not available to people whose role is View only').length).toBeGreaterThan(5);
    expect(box(form, 'document_types').disabled).toBe(true);
    expect(within(form).getAllByText('Only available to: System admin').length).toBeGreaterThan(1);
  });

  it('every permission has its box; registering staff is unticked, and only for a Country Manager', async () => {
    expect([...ORDER].sort()).toEqual([...PERMISSIONS].sort());
    const { open, puts } = setup([at(GZ, ['country_manager'])]);
    const form = await open();
    expect(box(form, 'staff_accounts').checked).toBe(false);
    fireEvent.click(box(form, 'staff_accounts'));
    save(form);
    await waitFor(() => expect(puts[0]?.access[0]?.permissions).toContain('staff_accounts'));
    fireEvent.change(within(form).getByLabelText(new RegExp(`^${en.common.role}`)), { target: { value: 'case_worker' } });
    expect(box(form, 'staff_accounts').disabled).toBe(true);
    expect(box(form, 'staff_accounts').checked).toBe(false);
  });

  it('register + approve + pay: warns, needs the confirmation, and sends it', async () => {
    const { puts, open } = setup([at(GZ, ['case_worker'])]);
    const form = await open();
    fireEvent.change(within(form).getByLabelText(en.common.role), { target: { value: 'country_manager' } });
    expect(within(form).getByText(en.users.dutiesWarning)).toBeTruthy();
    save(form);
    expect(await within(form).findByText(en.users.err.duties)).toBeTruthy();
    expect(puts).toHaveLength(0);
    fireEvent.click(within(form).getByLabelText(en.users.dutiesConfirm));
    save(form);
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]).toMatchObject({ confirmDuties: true });
  });

  it('countries: the same access is saved for each, or its own per country', async () => {
    const { puts, open } = setup([at(GZ, ['case_worker'])]);
    const form = await open();
    fireEvent.click(within(form).getByRole('button', { name: 'Egypt' }));
    fireEvent.click(within(form).getByLabelText(en.users.sameEverywhere));
    fireEvent.click(within(within(form).getByRole('group', { name: en.users.showing })).getByRole('button', { name: 'Egypt' }));
    fireEvent.click(box(form, 'medical'));
    save(form);
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]!.access.map((a) => [a.countryId, a.permissions.includes('medical')])).toEqual([[GZ, false], [EG, true]]);
    expect(puts[0]).not.toHaveProperty('confirmDuties');
  });

  it('a person with no access yet: a country and a role are asked for before anything is sent', async () => {
    const { puts, open } = setup([]);
    const form = await open();
    save(form);
    expect(await within(form).findByText(en.users.needCountry)).toBeTruthy();
    fireEvent.click(within(form).getByRole('button', { name: 'Gaza' }));
    save(form);
    expect(await within(form).findByText(en.users.needRole)).toBeTruthy();
    expect(puts).toHaveLength(0);
  });

  it('the person changed while the form was open: the form shows what they have now, and says so', async () => {
    const { puts, open, elsewhere } = setup([at(GZ, ['case_worker'])]);
    const form = await open();
    fireEvent.click(box(form, 'medical'));
    await elsewhere([at(GZ, ['finance'])]);
    expect(await within(form).findByText(en.users.reloaded)).toBeTruthy();
    expect((within(form).getByLabelText(en.common.role) as HTMLSelectElement).value).toBe('finance');
    expect(within(form).queryByText(en.users.customised)).toBeNull();
    fireEvent.click(box(form, 'medical'));
    expect(within(form).queryByText(en.users.reloaded)).toBeNull();
    save(form);
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]!.opened).toEqual([at(GZ, ['finance'])]); // what the server compares with
    expect(await within(form).findByText(en.users.saved)).toBeTruthy();
    expect(within(form).queryByText(en.users.reloaded)).toBeNull(); // what was saved from here is not news
  });

  it('changed by someone else and changed back after a save: the form follows both times', async () => {
    const { puts, open, elsewhere } = setup([at(GZ, ['case_worker'])]);
    const form = await open();
    const role = () => (within(form).getByLabelText(en.common.role) as HTMLSelectElement).value;
    fireEvent.click(box(form, 'medical'));
    save(form);
    expect(await within(form).findByText(en.users.saved)).toBeTruthy();
    const mine = puts[0]!.access;
    await elsewhere([at(GZ, ['finance'])]);
    await waitFor(() => expect(role()).toBe('finance'));
    await elsewhere(mine);
    await waitFor(() => expect(role()).toBe('case_worker'));
    expect(box(form, 'medical').checked).toBe(true);
  });

  it('refused because the person changed: the form reloads and says nothing was saved', async () => {
    const { open, elsewhere } = setup([at(GZ, ['case_worker'])], { refuse: { status: 409, body: { error: 'access_changed', message: 'x' } } });
    const form = await open();
    await elsewhere([at(GZ, ['view_only'])], false);
    fireEvent.click(box(form, 'medical'));
    save(form);
    expect(await within(form).findByText(en.users.err.accessChanged)).toBeTruthy();
    await waitFor(() => expect((within(form).getByLabelText(en.common.role) as HTMLSelectElement).value).toBe('view_only'));
    expect(within(form).queryByText(en.users.reloaded)).toBeNull();
  });

  it('Cancel closes the form and the keyboard goes back to the person\u2019s row', async () => {
    const { open } = setup([at(GZ, ['case_worker'])]);
    const form = await open();
    fireEvent.click(within(form).getByRole('button', { name: en.common.cancel }));
    expect(screen.queryByRole('form', { name: en.users.editTitle })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: en.users.manage }));
  });

  it('your own permissions cannot be changed here', async () => {
    const form = await setup([at(GZ, ['system_admin'])], { me: 'u2' }).open();
    expect(await within(form).findByText(en.users.err.ownPermissions)).toBeTruthy();
    expect((within(form).getByRole('button', { name: en.users.saveChanges }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('a refusal is told in the reader’s language', async () => {
    const { open } = setup([at(GZ, ['case_worker'])], { lang: 'ar', refuse: { status: 409, body: { error: 'admin_floor', message: 'English' } } });
    const form = await open();
    fireEvent.click(within(form).getByRole('button', { name: ar.users.saveChanges }));
    expect(await within(form).findByText(ar.users.err.adminFloor)).toBeTruthy();
  });
});
