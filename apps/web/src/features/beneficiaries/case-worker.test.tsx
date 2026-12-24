import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ar from '../../../../../packages/shared/src/i18n/ar.json';
import en from '../../../../../packages/shared/src/i18n/en.json';
import { WorkspaceProvider } from '../../app/workspace';
import { workspaceKey } from '../../app/workspace-model';
import { createI18n } from '../../i18n';
import type { Me } from '../auth/me';
import { Beneficiaries } from './Beneficiaries';
import { Household } from './Household';

const GZ = '11111111-1111-4111-8111-111111111111';
const EG = '22222222-2222-4222-8222-222222222222';
const ME = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const AMAL = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const GONE = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const W = en.beneficiaries.worker;
const REFUSALS = ar.errors as Record<string, string>;
const id = (n: number) => `d0000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const fill = (s: string, vars: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k]));

const WORKERS = [
  { id: AMAL, nameEn: 'Amal', nameAr: 'أمل', families: 2, eligible: true },
  { id: ME, nameEn: 'Mona', nameAr: 'منى', families: 0, eligible: true },
  { id: GONE, nameEn: 'Gone', nameAr: 'سابق', families: 12, eligible: false },
];
const amal = { id: AMAL, nameEn: 'Amal', nameAr: 'أمل' };
const row = (n: number, caseWorker: typeof amal | null) => ({
  id: id(n), countryId: GZ, refCode: `TP-GZ-${n}`, head: { nameEn: `Head ${n}`, nameAr: `رب ${n}` }, familyType: null, dependents: 0, programs: [], zakat: null, status: 'active',
  approvedAt: null, approvedOn: null, receivedYtdUsd: null, lastAssistanceOn: null, caseWorker,
});

const link = (n: number) => ({ id: `link-${n}`, householdId: id(n), refCode: `TP-GZ-${n}`, head: null, direction: 'to', reason: 'other' });

let me: Me;
let calls: Array<{ method: string; path: string; search: URLSearchParams; country: string | null; body: unknown }>;
let workers: unknown;
let assign: () => Response | Promise<Response>;
let third: ReturnType<typeof row>;
let family: Record<string, unknown>;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const user = (permissions: string[], countries = [GZ]): Me => ({
  id: ME, email: 'm@example.org', name_ar: 'منى', name_en: 'Mona', locale: 'en', isSystemAdmin: false,
  countries: countries.map((countryId) => ({ countryId, code: countryId === GZ ? 'GZ' : 'EG', roles: [], permissions })),
});

beforeEach(() => {
  me = user(['beneficiaries', 'records', 'approve_applications']);
  calls = [];
  workers = WORKERS;
  third = row(3, null);
  assign = () => json({ changed: 2 });
  family = { caseWorkerId: AMAL, caseWorker: { ...amal, active: true } };
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    const url = new URL(input, 'http://localhost');
    const method = (init.method ?? 'GET').toUpperCase();
    calls.push({ method, path: url.pathname, search: url.searchParams, country: new Headers(init.headers).get('x-country-id'), body: typeof init.body === 'string' ? JSON.parse(init.body) : null });
    switch (`${method} ${url.pathname}`) {
      case 'GET /api/me': return json(me);
      case 'GET /api/countries': return json({ items: [{ id: GZ, code: 'GZ', nameEn: 'Gaza', nameAr: 'غزة', currency: 'ILS' }, { id: EG, code: 'EG', nameEn: 'Egypt', nameAr: 'مصر', currency: 'EGP' }], nextCursor: null });
      case 'GET /api/programs': return json({ items: [], nextCursor: null });
      case 'GET /api/households/summary': return json({ adults: 1, dependents: 1, total: 12 });
      case 'GET /api/households/case-workers': return workers instanceof Response ? workers.clone() : json(workers);
      case 'GET /api/households': return json(url.searchParams.get('cursor') ? { items: [third], nextCursor: null } : { items: [row(1, amal), row(2, null)], nextCursor: 'NEXT' });
      case 'POST /api/households/case-worker': return assign();
      case `GET /api/households/${id(1)}`: return json({ id: id(1), refCode: null, status: 'active', familyType: null, intakeSource: 'staff', approvedAt: null, createdAt: '2026-12-01T08:00:00.000Z', members: [], links: [], notes: [], documents: [], ...family });
      case `GET /api/households/${id(2)}`: return json({ id: id(2), refCode: null, status: 'active', familyType: null, intakeSource: 'staff', approvedAt: null, createdAt: '2026-12-01T08:00:00.000Z', members: [], links: [link(1)], notes: [], documents: [], caseWorkerId: null, caseWorker: null });
      default: return json({}, 404);
    }
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear(); });

const mount = (path = '/beneficiaries', lang: 'en' | 'ar' = 'en') => {
  if (me.countries.length > 1) localStorage.setItem(workspaceKey(ME), 'all');
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nextProvider i18n={createI18n(lang)}>
        <MemoryRouter initialEntries={[path]}>
          <WorkspaceProvider me={me}>
            <Routes><Route path="/beneficiaries" element={<Beneficiaries />} /><Route path="/beneficiaries/:id" element={<Household />} /></Routes>
          </WorkspaceProvider>
        </MemoryRouter>
      </I18nextProvider>
    </QueryClientProvider>,
  );
};
const lists = () => calls.filter((c) => c.path === '/api/households');
const posts = () => calls.filter((c) => c.method === 'POST');
const tick = async (n: number, words = W.selectRow, name = `Head ${n}`) => fireEvent.click(await screen.findByRole('checkbox', { name: fill(words, { name }) }));
const giveTo = async (value: string, label: string = W.assignTo, save: string = W.save) => {
  const select = await screen.findByLabelText(label);
  await waitFor(() => expect([...(select as HTMLSelectElement).options].map((o) => o.value)).toContain(value));
  fireEvent.change(select, { target: { value } });
  fireEvent.click(screen.getByRole('button', { name: save }));
};

describe('the case worker filter and column', () => {
  it('offers everyone, my families, nobody, then people, and marks who cannot follow up', async () => {
    mount();
    const select = await screen.findByLabelText<HTMLSelectElement>(W.label);
    await waitFor(() => expect([...select.options].map((o) => o.text)).toEqual([W.any, W.mine, W.nobody, 'Amal', 'Mona', 'Gone (cannot follow up)']));
    for (const worker of ['me', 'nobody', GONE]) {
      fireEvent.change(select, { target: { value: worker } });
      await waitFor(() => expect(lists().at(-1)!.search.get('worker')).toBe(worker));
      await waitFor(() => expect(calls.filter((c) => c.path === '/api/households/summary').at(-1)!.search.get('worker')).toBe(worker));
    }
    expect(screen.getByRole('columnheader', { name: W.label })).toBeTruthy();
    expect(within(await screen.findByRole('row', { name: /Head 1/ })).getByText('Amal')).toBeTruthy();
  });

  it('offers "My families" only to someone who can follow up or still holds some', async () => {
    workers = WORKERS.filter((w) => w.id !== ME);
    mount();
    const select = await screen.findByLabelText<HTMLSelectElement>(W.label);
    await waitFor(() => expect(select.options.length).toBe(4));
    expect([...select.options].map((o) => o.value)).not.toContain('me');
  });

  it('opens from a link with the person already chosen, and says so when the people cannot be loaded', async () => {
    mount(`/beneficiaries?country=${GZ}&worker=${GONE}`);
    await waitFor(() => expect((screen.getByLabelText(W.label) as HTMLSelectElement).value).toBe(GONE));
    expect(lists().every((c) => c.search.get('worker') === GONE)).toBe(true);
    cleanup();
    workers = json({ error: 'country_locked' }, 423);
    mount();
    expect((await screen.findByRole('alert')).textContent).toBeTruthy();
    cleanup();
    // the box cannot name the person, so it must not go on filtering while it reads Anyone
    mount(`/beneficiaries?worker=${GONE}`);
    await screen.findByRole('alert');
    await waitFor(() => expect(lists().at(-1)!.search.has('worker')).toBe(false));
  });
});

describe('assigning families from the list', () => {
  it('is not offered without the permission', async () => {
    me = user(['beneficiaries', 'records', 'records_edit']);
    mount();
    await screen.findByText('Head 1');
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
    expect(screen.queryByText(W.help)).toBeNull();
    expect(screen.queryByText(W.oneCountry)).toBeNull();
  });

  it('with several countries in view asks to choose one, and then offers it', async () => {
    me = user(['beneficiaries', 'approve_applications'], [GZ, EG]);
    mount();
    expect(await screen.findByText(W.oneCountry)).toBeTruthy();
    await screen.findByText('Head 1');
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
    expect(calls.find((c) => c.path === '/api/households/case-workers')!.search.get('countryIds')).toBe(`${GZ},${EG}`);
    fireEvent.change(screen.getByLabelText(en.beneficiaries.country), { target: { value: EG } });
    await waitFor(() => expect(screen.queryAllByRole('checkbox')).toHaveLength(2));
    expect(screen.queryByText(W.oneCountry)).toBeNull();
    await tick(1);
    await giveTo('nobody');
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]!.country).toBe(EG);
  });

  it('keeps the choice across pages, sends who each family had, then starts afresh at the first page', async () => {
    mount();
    await tick(1);
    fireEvent.click(screen.getByRole('button', { name: en.beneficiaries.next }));
    await tick(3);
    expect(screen.getByText(fill(W.selected, { count: 2 }))).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: en.beneficiaries.previous }));
    expect(((await screen.findByRole('checkbox', { name: fill(W.selectRow, { name: 'Head 1' }) })) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: en.beneficiaries.next }));
    await screen.findByText('Head 3');
    // only people who can follow up, and nobody, can be given families
    expect([...(screen.getByLabelText(W.assignTo) as HTMLSelectElement).options].map((o) => o.text)).toEqual([en.intake.choose, 'Amal', 'Mona', W.nobody]);
    expect((screen.getByRole('button', { name: W.save }) as HTMLButtonElement).disabled).toBe(true);
    const before = calls.length;
    await giveTo(ME);
    expect(await screen.findByText(fill(W.done, { count: 2 }))).toBeTruthy();
    expect(posts().map((p) => p.body)).toEqual([{ caseWorkerId: ME, families: [{ id: id(1), from: AMAL }, { id: id(3), from: null }] }]);
    expect(posts()[0]!.country).toBe(GZ);
    await screen.findByText('Head 1');
    expect(screen.getByText(fill(W.selected, { count: 0 }))).toBeTruthy();
    await waitFor(() => expect(calls.slice(before).filter((c) => c.method === 'GET').map((c) => c.path)).toEqual(expect.arrayContaining(['/api/households', '/api/households/summary', '/api/households/case-workers'])));
  });

  it('unticking and "Clear selection" take families out again', async () => {
    mount();
    await tick(1);
    await tick(2);
    await tick(1);
    expect(screen.getByText(fill(W.selected, { count: 1 }))).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: W.clear }));
    expect(screen.getByText(fill(W.selected, { count: 0 }))).toBeTruthy();
  });

  it.each([[GONE, GONE], ['nobody', null], ['me', ME]])('all families of %s move at once when the person is the only filter', async (worker, allOf) => {
    mount(`/beneficiaries?worker=${worker}`);
    fireEvent.click(await screen.findByRole('button', { name: fill(W.selectAll, { count: 12 }) }));
    expect(screen.getByText(fill(W.selected, { count: 12 }))).toBeTruthy();
    expect(screen.getAllByRole<HTMLInputElement>('checkbox').every((c) => c.checked && c.disabled)).toBe(true);
    await giveTo(AMAL);
    await waitFor(() => expect(posts().map((p) => p.body)).toEqual([{ caseWorkerId: AMAL, allOf, expected: 12 }]));
  });

  it('does not offer all families while another filter narrows the list, or without a person', async () => {
    mount(`/beneficiaries?worker=${GONE}&status=active`);
    await screen.findByText('Head 1');
    expect(screen.queryByRole('button', { name: /Choose all/ })).toBeNull();
    cleanup();
    mount();
    await screen.findByText('Head 1');
    expect(screen.queryByRole('button', { name: /Choose all/ })).toBeNull();
  });

  const refusals: Array<[number, string, Record<string, string>]> = [
    [404, 'families_not_found', {}], [409, 'case_worker_changed', { count: '1' }], [422, 'case_worker_not_eligible', { name: 'أمل' }],
    [403, 'permission_denied', { missingPermission: 'approve_applications', needsRole: 'Country Manager or System Admin' }], [423, 'country_locked', { countryName: 'غزة' }],
  ];
  it.each(refusals)('a refusal (%s %s) says why in Arabic', async (status, error, params) => {
    assign = () => json({ error, message: 'English for logs', params }, status);
    const A = ar.beneficiaries.worker;
    mount('/beneficiaries', 'ar');
    await tick(1, A.selectRow, 'رب 1');
    await giveTo(AMAL, A.assignTo, A.save);
    const text = (await screen.findByRole('alert')).textContent!;
    const words = REFUSALS[error]!;
    expect(text.startsWith(words.split('{')[0]!)).toBe(true);
    expect(text).not.toMatch(/English|\{/);
    for (const name of ['name', 'countryName']) if (params[name]) expect(text).toContain(params[name]);
  });

  it('after a change by someone else, the list is read again and the outdated choice is dropped', async () => {
    assign = () => json({ error: 'case_worker_changed', params: { count: 1 } }, 409);
    mount();
    await tick(1);
    const before = lists().length;
    await giveTo(ME);
    expect(await screen.findByRole('alert')).toBeTruthy();
    await waitFor(() => expect(lists().length).toBeGreaterThan(before));
    expect(screen.getByText(fill(W.selected, { count: 0 }))).toBeTruthy();
  });

  it('while it is being saved the choice cannot change, and another filter does not hide a refusal', async () => {
    let answer!: (r: Response) => void;
    assign = () => new Promise<Response>((done) => { answer = done; });
    mount(`/beneficiaries?worker=${GONE}`);
    await screen.findByRole('button', { name: /Choose all/ });
    await tick(1);
    await giveTo(ME);
    await waitFor(() => expect(posts()).toHaveLength(1));
    await waitFor(() => expect(screen.getAllByRole<HTMLInputElement>('checkbox').every((c) => c.disabled)).toBe(true));
    for (const name of [W.clear, fill(W.selectAll, { count: 12 })]) expect(screen.getByRole<HTMLButtonElement>('button', { name }).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(en.beneficiaries.status), { target: { value: 'active' } });
    answer(json({ error: 'case_worker_changed', params: { count: 1 } }, 409));
    expect((await screen.findByRole('alert')).textContent).toBe(fill(en.errors.case_worker_changed, { count: 1 }));
  });

  it('a page seen before the change is read again: the next change sends who has the family now', async () => {
    mount();
    await screen.findByText('Head 1');
    fireEvent.click(screen.getByRole('button', { name: en.beneficiaries.next }));
    await tick(3);
    fireEvent.click(screen.getByRole('button', { name: en.beneficiaries.previous }));
    await screen.findByText('Head 1');
    assign = () => { third = row(3, { id: ME, nameEn: 'Mona', nameAr: 'منى' }); return json({ changed: 1 }); };
    await giveTo(ME);
    await screen.findByText(fill(W.done, { count: 1 }));
    fireEvent.click(screen.getByRole('button', { name: en.beneficiaries.next }));
    await tick(3);
    await giveTo(AMAL);
    await waitFor(() => expect(posts()).toHaveLength(2));
    expect(posts()[1]!.body).toEqual({ caseWorkerId: AMAL, families: [{ id: id(3), from: ME }] });
  });

  it('a picked person who can no longer follow up is not sent unseen', async () => {
    assign = () => { workers = WORKERS.filter((w) => w.id !== AMAL); return json({ error: 'case_worker_not_eligible', params: { name: 'Amal' } }, 422); };
    mount();
    await tick(1);
    await giveTo(AMAL);
    await screen.findByRole('alert');
    const to = screen.getByLabelText<HTMLSelectElement>(W.assignTo);
    await waitFor(() => expect([...to.options].map((o) => o.value)).not.toContain(AMAL));
    expect(to.value).toBe('');
    expect(screen.getByRole<HTMLButtonElement>('button', { name: W.save }).disabled).toBe(true);
    expect(screen.getByText(fill(W.selected, { count: 1 }))).toBeTruthy();
  });
});

describe('the case worker on the family profile', () => {
  const open = (lang: 'en' | 'ar' = 'en') => mount(`/beneficiaries/${id(1)}?country=${GZ}`, lang);

  it('a reader sees who follows the family up and cannot change it', async () => {
    me = user(['beneficiaries', 'records', 'records_edit']);
    open();
    expect((await screen.findByTestId('case-worker')).textContent).toBe('Case worker: Amal');
    expect(screen.queryByRole('button', { name: W.change })).toBeNull();
  });

  it.each([[{ caseWorkerId: null, caseWorker: null }, 'Case worker: Nobody'], [{ caseWorkerId: GONE, caseWorker: { id: GONE, nameEn: 'Gone', nameAr: null, active: false } }, 'Case worker: Gone (cannot follow up)']])('says nobody, or that the person cannot follow up', async (over, text) => {
    me = user(['records']);
    family = over;
    open();
    expect((await screen.findByTestId('case-worker')).textContent).toBe(text);
  });

  it('an approver changes it in place: one post with the person seen, then the profile again', async () => {
    open();
    fireEvent.click(await screen.findByRole('button', { name: W.change }));
    expect(await screen.findByText(W.help)).toBeTruthy();
    assign = () => { family = { caseWorkerId: ME, caseWorker: { id: ME, nameEn: 'Mona', nameAr: 'منى', active: true } }; return json({ changed: 1 }); };
    await giveTo(ME);
    await waitFor(() => expect(screen.getByTestId('case-worker').textContent).toContain('Mona'));
    expect(posts().map((p) => p.body)).toEqual([{ caseWorkerId: ME, families: [{ id: id(1), from: AMAL }] }]);
    expect(posts()[0]!.country).toBe(GZ);
    expect(screen.queryByLabelText(W.assignTo)).toBeNull();
  });

  it('Cancel changes nothing', async () => {
    open();
    fireEvent.click(await screen.findByRole('button', { name: W.change }));
    fireEvent.click(screen.getByRole('button', { name: en.common.cancel }));
    expect(screen.getByRole('button', { name: W.change })).toBeTruthy();
    expect(posts()).toHaveLength(0);
  });

  it('a refusal says why in Arabic and shows who has the family now', async () => {
    const A = ar.beneficiaries.worker;
    open('ar');
    fireEvent.click(await screen.findByRole('button', { name: A.change }));
    assign = () => { family = { caseWorkerId: null, caseWorker: null }; return json({ error: 'case_worker_changed', params: { count: 1 } }, 409); };
    await giveTo(ME, A.assignTo, A.save);
    expect((await screen.findByRole('alert')).textContent).toBe(fill(REFUSALS.case_worker_changed!, { count: 1 }));
    await waitFor(() => expect(screen.getByTestId('case-worker').textContent).toContain(A.nobody));
  });

  it('a form left open for one family does not follow the reader to another', async () => {
    family = { ...family, links: [link(2)] };
    open();
    fireEvent.click(await screen.findByRole('link', { name: 'TP-GZ-2' }));
    fireEvent.click(await screen.findByRole('link', { name: 'TP-GZ-1' }));
    await waitFor(() => expect(screen.getByTestId('case-worker').textContent).toContain('Amal'));
    fireEvent.click(screen.getByRole('button', { name: W.change }));
    expect(await screen.findByLabelText(W.assignTo)).toBeTruthy();
    fireEvent.click(screen.getByRole('link', { name: 'TP-GZ-2' }));
    await waitFor(() => expect(screen.getByTestId('case-worker').textContent).toContain(W.nobody));
    expect(screen.queryByLabelText(W.assignTo)).toBeNull();
  });
});
