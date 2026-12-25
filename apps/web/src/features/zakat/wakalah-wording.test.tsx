import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WakalahWordingVersion } from '@bms/shared';
import { createI18n } from '../../i18n';
import type { Member } from '../beneficiaries/types';
import { Wakalah } from './Wakalah';
import { partProblem, WakalahWordingSettings } from './WakalahWordingSettings';

const text = (mark: string) => ({ statement: `Statement ${mark}`, introSelf: `I, {name}, ${mark}`, introGuardian: `I, {name}, guardian, ${mark}`, orphan: 'stipend', rent: 'the rent', school: 'fees', other: 'project {project}', outro: 'I may cancel' });
const version = (label: string | null, mark: string, over: Partial<WakalahWordingVersion> = {}): WakalahWordingVersion => ({
  id: label ?? 'draft', label, textEn: text(mark), textAr: text(`${mark}-ar`), editedBy: null, editedByName: null, editedAt: '2026-12-10T09:00:00.000Z',
  inUseFrom: null, approvedBy: null, approvedByName: null, approvedAt: null, reference: null, ...over,
});
const by = { editedBy: 'u1', editedByName: { nameEn: 'Reviewer', nameAr: null } };
const v1 = (mark: string) => version('v1.0', mark, { ...by, inUseFrom: '2026-12-11T09:00:00.000Z', approvedBy: 'u1', approvedByName: { nameEn: 'Reviewer', nameAr: null }, approvedAt: '2026-12-11T09:00:00.000Z', reference: 'Fatwa 12' });

type Reply = { status?: number; body?: unknown };
interface Call { key: string; body: unknown }
function mount(node: React.ReactNode, routes: Record<string, (body: unknown) => Reply | Promise<Reply>>) {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', vi.fn(async (path: string, init: RequestInit = {}) => {
    const key = `${(init.method ?? 'GET').toUpperCase()} ${path}`;
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : null;
    calls.push({ key, body });
    const r = (await routes[key]?.(body)) ?? { status: 404, body: { message: `no route ${key}` } };
    return new Response(JSON.stringify(r.body ?? {}), { status: r.status ?? 200 });
  }));
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><I18nextProvider i18n={createI18n('en')}>{node}</I18nextProvider></QueryClientProvider>);
  return calls;
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const type = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });

describe('partProblem', () => {
  it('asks for every part, and for the place of the name and the project', () => {
    expect(partProblem('outro', '  ')).toBe('required');
    expect(partProblem('introSelf', 'I agree')).toBe('placeholder');
    // braces the form does not fill in at this place would be read out to the person as they stand
    expect(partProblem('statement', 'I, {name}, agree')).toBe('stray');
    expect(partProblem('introSelf', 'I, {name}, for {project}')).toBe('stray');
    expect(partProblem('other', 'the project {project}')).toBeNull();
    expect(partProblem('other', 'the {project}')).toBeNull();
    expect(partProblem('statement', 'x'.repeat(5001))).toBe('long');
  });
});

describe('the wording settings', () => {
  const field = (part: string, lang: 'English' | 'Arabic') => within(screen.getByRole('group', { name: part })).getByLabelText(lang) as HTMLTextAreaElement;

  it('says honestly that nobody approved the first text, then saves a draft and approves it with a reference', async () => {
    let state = { current: version('v0.1', 'one'), draft: null as WakalahWordingVersion | null, versions: [version('v0.1', 'one')] };
    const calls = mount(<WakalahWordingSettings />, {
      'GET /api/wakalah/wording/versions': () => ({ body: state }),
      'PUT /api/wakalah/wording/draft': (b) => { state = { ...state, draft: { ...version(null, 'x', by), ...(b as object) } }; return { body: state.draft }; },
      'POST /api/wakalah/wording/approve': () => { const v = v1('two'); state = { current: v, draft: null, versions: [v, ...state.versions] }; return { status: 201, body: v }; },
    });
    const use = within(await screen.findByTestId('wording-in-use'));
    expect(use.getByText('Not yet approved by a reviewer')).toBeTruthy();
    expect(use.getByText('Nobody')).toBeTruthy();
    const approve = screen.getByRole('button', { name: 'Approve' }) as HTMLButtonElement;
    type(screen.getByLabelText('Reference (scholar or fatwa)'), 'Fatwa 12');
    expect(approve.disabled).toBe(true); // nothing is saved yet
    expect(screen.getByText('Save the draft first, then approve it.')).toBeTruthy();

    type(field('Closing', 'Arabic'), '');
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(field('Closing', 'Arabic').getAttribute('aria-invalid')).toBe('true');
    expect(calls.some((c) => c.key.startsWith('PUT'))).toBe(false);
    type(field('Closing', 'Arabic'), 'خاتمة');
    type(field('Statement on the registration form', 'English'), 'Statement two');
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await screen.findByText(/^Draft saved\. The forms keep/);
    expect(calls.find((c) => c.key.startsWith('PUT'))!.body).toEqual({ textEn: { ...text('one'), statement: 'Statement two' }, textAr: { ...text('one-ar'), outro: 'خاتمة' } });

    await waitFor(() => expect(approve.disabled).toBe(false));
    fireEvent.click(approve);
    await screen.findByText('Approved. v1.0 is now the wording in use.');
    expect(calls.find((c) => c.key.startsWith('POST'))!.body).toEqual({ reference: 'Fatwa 12', editedAt: '2026-12-10T09:00:00.000Z' });
    expect(screen.getByTestId('wording-v0.1').textContent).toContain('Was used without an approval'); // the history keeps the first text as it was
    expect(within(screen.getByTestId('wording-in-use')).getByText('Fatwa 12')).toBeTruthy();
  });

  it('keeps what is typed while a save is on its way', async () => {
    let deliver: () => void = () => undefined;
    let draft: WakalahWordingVersion | null = null;
    mount(<WakalahWordingSettings />, {
      'GET /api/wakalah/wording/versions': () => ({ body: { current: version('v0.1', 'one'), draft, versions: [version('v0.1', 'one')] } }),
      'PUT /api/wakalah/wording/draft': (b) => { draft = { ...version(null, 'x', by), ...(b as object) }; return new Promise<Reply>((r) => { deliver = () => r({ body: draft }); }); },
    });
    await screen.findByTestId('wording-in-use');
    type(field('Closing', 'English'), 'saved');
    fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(draft).not.toBeNull());
    type(field('Closing', 'English'), 'typed later');
    deliver();
    await screen.findByText(/^Draft saved by/);
    await new Promise((r) => setTimeout(r, 50));
    expect(field('Closing', 'English').value).toBe('typed later');
  });

  it('a draft somebody saved again is shown before it can be approved', async () => {
    let mark = 'two';
    mount(<WakalahWordingSettings />, {
      'GET /api/wakalah/wording/versions': () => ({ body: { current: version('v0.1', 'one'), draft: version(null, mark, by), versions: [version('v0.1', 'one')] } }),
      'POST /api/wakalah/wording/approve': () => { mark = 'three'; return { status: 409, body: { error: 'wakalah_draft_changed', message: 'English for logs' } }; },
    });
    type(await screen.findByLabelText('Reference (scholar or fatwa)'), 'Fatwa 12');
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(await screen.findByText(/Somebody saved the draft again/)).toBeTruthy();
    await waitFor(() => expect(field('Statement on the registration form', 'English').value).toBe('Statement three'));
  });
});

describe('the wakalah form of a person', () => {
  const member = { id: 'p1', nameEn: 'Fatima', nameAr: 'فاطمة', dob: '1990-01-01' } as unknown as Member;
  const record = {
    id: 'w1', personId: 'p1', onBehalfOfMinor: false, scopes: ['rent'], otherProject: null, wordingVersion: 'v0.1', consentMethod: 'signature', validFrom: '2026-01-01', validUntil: null, revokedAt: null,
    signedByName: { nameEn: 'Fatima', nameAr: 'فاطمة' }, signedAsGuardian: true, acceptedText: { textEn: text('one'), textAr: text('one-ar') }, newerWording: 'v1.0',
  };

  it('a new text approved meanwhile keeps the entries, and is recorded only after staff confirm they read it', async () => {
    let inUse = version('v0.1', 'one');
    const calls = mount(<Wakalah member={member} minors={[]} countryId="c1" canEdit onChanged={() => undefined} />, {
      'GET /api/persons/p1/wakalah': () => ({ body: [] }),
      'GET /api/wakalah/wording': () => ({ body: inUse }),
      'POST /api/persons/p1/wakalah': (b) => ((b as { wordingVersion: string }).wordingVersion === inUse.label
        ? { status: 201, body: [] } : { status: 409, body: { error: 'wakalah_wording_changed', params: { current: inUse.label, sent: 'v0.1' }, message: 'English for logs' } }),
    });
    expect((await screen.findByTestId('wording-en')).textContent).toContain('I, Fatima, one');
    fireEvent.click(screen.getByLabelText('Rent and housing'));
    fireEvent.click(screen.getByLabelText('Signature'));
    inUse = v1('two');
    const button = () => screen.getByRole('button', { name: 'Record wakalah' }) as HTMLButtonElement;
    fireEvent.click(button());
    expect(await screen.findByText(/A new wakalah text \(v1\.0\) was approved while this form was open, so nothing was recorded/)).toBeTruthy();
    expect(screen.getByTestId('wording-en').textContent).toContain('I, Fatima, two');
    expect((screen.getByLabelText('Rent and housing') as HTMLInputElement).checked).toBe(true);
    expect(button().disabled).toBe(true);
    fireEvent.click(screen.getByLabelText('I read the new text to the person and they agree'));
    fireEvent.click(button());
    const posts = () => calls.filter((c) => c.key.startsWith('POST'));
    await waitFor(() => expect(posts()).toHaveLength(2));
    expect(posts()[1]!.body).toMatchObject({ wordingVersion: 'v1.0', scopes: ['rent'], consentMethod: 'signature' });
  });

  it('shows the exact text the person accepted and that a newer one exists; reading it needs no edit right', async () => {
    const calls = mount(<Wakalah member={member} minors={[]} countryId="c1" canEdit={false} onChanged={() => undefined} />, { 'GET /api/persons/p1/wakalah': () => ({ body: [record] }) });
    const accepted = await screen.findByTestId('wakalah-accepted');
    expect(accepted.textContent).toContain('Text accepted: v0.1');
    expect(accepted.textContent).toContain('Statement one');
    expect(accepted.textContent).toContain('I, Fatima, guardian, one');
    expect(accepted.textContent).toContain('the rent');
    expect(screen.getByTestId('wakalah-newer').textContent).toBe('A newer text (v1.0) is in use. This wakalah stays valid.');
    expect(calls.map((c) => c.key)).toEqual(['GET /api/persons/p1/wakalah']);
    expect(screen.queryByTestId('wakalah-evidence')).toBeNull(); // recorded on the web: there is no picture to speak of
  });

  describe('the signature or thumbprint taken on a phone', () => {
    const EVIDENCE = 'GET /api/persons/p1/wakalah/w1/evidence';
    const show = (over: object, evidence?: () => Reply) =>
      mount(<Wakalah member={member} minors={[]} countryId="c1" canEdit={false} onChanged={() => undefined} />, { 'GET /api/persons/p1/wakalah': () => ({ body: [{ ...record, ...over }] }), ...(evidence ? { [EVIDENCE]: evidence } : {}) });

    it('says that it is still on the phone, and asks for nothing', async () => {
      const calls = show({ evidence: 'waiting', consentMethod: 'thumbprint' });
      expect((await screen.findByTestId('wakalah-evidence')).textContent).toBe('Thumbprint: still on the phone it was taken with.');
      expect(calls.map((c) => c.key)).toEqual(['GET /api/persons/p1/wakalah']);
    });

    it('is asked for on the click only, because every opening is recorded', async () => {
      const calls = show({ evidence: 'received' }, () => ({ body: { files: [{ kind: 'consent_signature', status: 'received', url: 'https://files.test/sig' }, { kind: 'consent_signature', status: 'waiting', url: null }] } }));
      const button = await screen.findByRole('button', { name: 'Show the signature' });
      expect(calls.map((c) => c.key)).not.toContain(EVIDENCE);
      fireEvent.click(button);
      expect((await screen.findByRole('img', { name: 'Signature given for this wakalah' })).getAttribute('src')).toBe('https://files.test/sig');
      expect(screen.getByText('Signature: still on the phone it was taken with.')).toBeTruthy();
      expect(calls.filter((c) => c.key === EVIDENCE)).toHaveLength(1);
    });

    it('a refusal is shown in words, and the button stays', async () => {
      show({ evidence: 'received' }, () => ({ status: 403, body: { error: 'permission_denied', message: 'English for logs' } }));
      fireEvent.click(await screen.findByRole('button', { name: 'Show the signature' }));
      expect((await screen.findByRole('alert')).textContent).not.toContain('English for logs');
      expect(screen.getByRole('button', { name: 'Show the signature' })).toBeTruthy();
    });
  });
});
