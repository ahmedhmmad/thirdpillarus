import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import en from '../../../../../packages/shared/src/i18n/en.json';
import { createI18n } from '../../i18n';
import { FormSettings } from './FormSettings';

const T = en.formSettings;
const CID = '11111111-1111-4111-8111-111111111111';
const ME = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const me = { id: ME, email: 'a@b.c', name_ar: null, name_en: 'A', locale: 'en', isSystemAdmin: false, countries: [{ countryId: CID, code: 'GZ', roles: [], permissions: ['form_editor'] }] };
const version = (over: object) => ({ id: '00000000-0000-4000-8000-000000000001', version: 1, status: 'published', overrides: {}, note: null, createdBy: ME, createdAt: '2026-12-01T00:00:00Z', publishedAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00.000001Z', ...over });

interface State { published: ReturnType<typeof version> | null; draft: ReturnType<typeof version> | null; history: Array<ReturnType<typeof version>>; conflict: boolean }
let st: State;
let settings: Record<string, unknown>;
let calls: Array<{ method: string; path: string; body: unknown }>;

beforeEach(() => {
  calls = [];
  settings = {};
  st = { published: version({}), draft: null, history: [version({})], conflict: false };
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    const path = String(input);
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path, body });
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
    if (path === '/api/me') return json(me);
    if (path.startsWith('/api/countries')) return json({ items: [{ id: CID, code: 'GZ', nameEn: 'Gaza', nameAr: 'غزة', currency: 'ILS', settings }], nextCursor: null });
    if (path.endsWith('/draft') && method === 'PUT') {
      if (st.conflict) return json({ error: 'form_draft_changed' }, 409);
      st.draft = version({ version: 2, status: 'draft', overrides: body.overrides, publishedAt: null, updatedAt: `2026-12-02T00:00:0${calls.length}.000001Z` });
      return json(st.draft);
    }
    if (path.endsWith('/draft') && method === 'DELETE') { st.draft = null; return json({ discarded: true }); }
    if (path.endsWith('/publish')) {
      const v = version({ version: 2, overrides: st.draft?.overrides ?? {}, note: body.note ?? null });
      st.published = v; st.draft = null; st.history = [v, ...st.history];
      return json(v);
    }
    if (path.includes('/restore/')) {
      st.draft = version({ version: 3, status: 'draft', overrides: { 'member.role': { labelEn: 'Restored label' } }, publishedAt: null });
      return json(st.draft);
    }
    return json({ published: st.published, draft: st.draft, history: st.history, usedBy: { 'member.maritalStatus': [{ kind: 'tag', nameEn: 'Widow', nameAr: 'أرملة' }], 'familyType': [{ kind: 'program', nameEn: 'Orphan Sponsorship', nameAr: 'كفالة الأيتام' }] } });
  }));
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={qc}><I18nextProvider i18n={createI18n('en')}><FormSettings /></I18nextProvider></QueryClientProvider>);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const put = () => calls.filter((c) => c.method === 'PUT');
const enInput = async (label: string) => (await screen.findByDisplayValue(label)) as HTMLInputElement;

describe('Intake form settings', () => {
  it('editing a label saves the draft', async () => {
    const input = await enInput('Relationship');
    fireEvent.change(input, { target: { value: 'Relation to you' } });
    fireEvent.blur(input);
    await waitFor(() => expect(put()).toHaveLength(1));
    expect(put()[0]).toMatchObject({ path: `/api/form-settings/${CID}/draft`, body: { overrides: { 'member.role': { labelEn: 'Relation to you' } } } });
    expect(put()[0]!.body).not.toHaveProperty('updatedAt');
    // the next save carries the updatedAt of the last answer
    fireEvent.change(input, { target: { value: 'Relation' } });
    fireEvent.blur(input);
    await waitFor(() => expect(put()).toHaveLength(2));
    expect(put()[1]!.body).toHaveProperty('updatedAt', st.draft ? expect.any(String) : undefined);
  });

  it('search filters rows', async () => {
    await screen.findByDisplayValue('Relationship');
    fireEvent.change(screen.getByRole('searchbox', { name: T.searchLabel }), { target: { value: 'schooling' } });
    expect(screen.queryByDisplayValue('Relationship')).toBeNull();
    expect(screen.getAllByDisplayValue(/Schooling|In school/).length).toBeGreaterThan(0);
    fireEvent.change(screen.getByRole('searchbox', { name: T.searchLabel }), { target: { value: 'الصلة' } });
    expect(await screen.findByDisplayValue('Relationship')).toBeTruthy();
  });

  it('the preview asks what this country asks', async () => {
    settings.askGazaArrival = true;
    settings.displacedHousing = false;
    fireEvent.click(await screen.findByRole('button', { name: T.preview }));
    const housing = [...(document.querySelector('.fs-preview #housing') as HTMLSelectElement).options].map((o) => o.value);
    expect(housing).toContain('renting');
    expect(housing).not.toContain('displaced');
    expect(document.querySelector('.fs-preview')!.textContent).toContain('Did this person come from Gaza?');
  });

  it('discard deletes the draft', async () => {
    const input = await enInput('Relationship');
    fireEvent.change(input, { target: { value: 'X' } });
    fireEvent.blur(input);
    const discard = (await screen.findByRole('button', { name: T.discard })) as HTMLButtonElement;
    await waitFor(() => expect(discard.disabled).toBe(false));
    fireEvent.click(discard);
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE')).toBe(true));
    await waitFor(() => expect((screen.getByDisplayValue('Relationship') as HTMLInputElement).value).toBe('Relationship'));
  });

  it('409 shows the reload message', async () => {
    st.conflict = true;
    const input = await enInput('Relationship');
    fireEvent.change(input, { target: { value: 'X' } });
    fireEvent.blur(input);
    expect((await screen.findByRole('alert')).textContent).toContain(en.errors.form_draft_changed);
    st.conflict = false;
    fireEvent.click(screen.getByRole('button', { name: T.reload }));
    await waitFor(() => expect(screen.queryByText(en.errors.form_draft_changed)).toBeNull());
  });

  it('locked switch is disabled and shows reason', async () => {
    const sw = (await screen.findByRole('switch', { name: 'Full name: required' })) as HTMLButtonElement;
    expect(sw.disabled).toBe(true);
    expect(screen.getAllByText(T.alwaysRequired).length).toBeGreaterThan(0);
    expect(screen.getAllByText('Used to find registered families, and on the digital ID and messages.').length).toBeGreaterThan(0);
    expect((screen.getByRole('switch', { name: 'Monthly income: required' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getAllByText(T.conditionalRequired).length).toBeGreaterThan(0);
    // a locked question whose default is optional can still be made required
    expect((screen.getByRole('switch', { name: 'Total value of gold: required' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('publish moves badge to next version', async () => {
    expect((await screen.findByRole('tab', { name: /GZ/ })).textContent).toContain('v1');
    const input = await enInput('Relationship');
    fireEvent.change(input, { target: { value: 'X' } });
    fireEvent.blur(input);
    const publish = screen.getByRole('button', { name: T.publish }) as HTMLButtonElement;
    await waitFor(() => expect(publish.disabled).toBe(false));
    fireEvent.change(screen.getByLabelText(T.note), { target: { value: 'reworded' } });
    fireEvent.click(publish);
    await waitFor(() => expect(screen.getByRole('tab', { name: /GZ/ }).textContent).toContain('v2'));
    expect(calls.find((c) => c.path.endsWith('/publish'))).toMatchObject({ method: 'POST', body: { note: 'reworded' } });
  });

  it('restore fills the draft', async () => {
    fireEvent.click(await screen.findByRole('button', { name: 'Restore version 1' }));
    expect(await screen.findByDisplayValue('Restored label')).toBeTruthy();
    expect(calls.find((c) => c.path.endsWith('/restore/1'))).toMatchObject({ method: 'POST' });
  });

  it('copy puts the link on the clipboard', async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    fireEvent.click(await screen.findByRole('button', { name: T.copy }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/apply/GZ`));
  });

  it('shows the tag or program that a rule locks a question for', async () => {
    await screen.findByDisplayValue('Relationship');
    const reasons = screen.getAllByTestId('used-by').map((e) => e.textContent);
    expect(reasons).toContain('Used by the tag “Widow”');
    expect(reasons).toContain('Used by the program “Orphan Sponsorship”');
  });
});
