import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ar from '../../../../../packages/shared/src/i18n/ar.json';
import en from '../../../../../packages/shared/src/i18n/en.json';
import { createI18n } from '../../i18n';
import { ApplicationNeeded } from '../beneficiaries/ApplicationNeeded';
import type { Household } from '../beneficiaries/types';
import { CompletedReviews } from './CompletedReviews';
import { Queue } from './Review';

const GZ = '11111111-1111-4111-8111-111111111111';
const HH = 'a1111111-1111-4111-8111-111111111111';
const I = 'b1111111-1111-4111-8111-111111111111';
const CASE_WORKER = ['beneficiaries', 'records', 'records_edit', 'intake', 'invitations'];
const base = {
  id: I, status: 'open', household: { id: HH, refCode: 'TP-GZ-00211', status: 'active', familyType: null, source: 'staff', people: 4, head: { nameAr: 'مريم', nameEn: 'Mariam' } },
  person: null, zakat: null, missingDocuments: null, assignedTo: null, assignee: null, decider: null, createdAt: new Date().toISOString(), decidedAt: null, decidedBy: null, decision: null,
};
let items: unknown[];
let calls: Array<{ method: string; path: string; body: unknown; headers: Headers }>;
let refuse: { status: number; body: unknown } | null;

beforeEach(() => {
  calls = [];
  refuse = null;
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    const url = new URL(input, 'http://localhost');
    const method = init.method ?? 'GET';
    calls.push({ method, path: url.pathname, body: init.body ? JSON.parse(String(init.body)) : null, headers: new Headers(init.headers) });
    if (method !== 'GET') return refuse ? new Response(JSON.stringify(refuse.body), { status: refuse.status }) : new Response('{}', { status: 201 });
    if (url.pathname === '/api/review') return new Response(JSON.stringify({ items, nextCursor: null }), { status: 200 });
    if (url.pathname === '/api/me') return new Response(JSON.stringify({ id: 'u1', countries: [] }), { status: 200 });
    return new Response(JSON.stringify({ items: [], nextCursor: null }), { status: 200 });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const mount = (item: object, perms: string[] = CASE_WORKER, lang: 'en' | 'ar' = 'en') => {
  items = [{ ...base, ...item }];
  render(
    <MemoryRouter><QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nextProvider i18n={createI18n(lang)}><Queue country={{ countryId: GZ, permissions: perms }} kind="" mine={false} lang={lang} /></I18nextProvider>
    </QueryClientProvider></MemoryRouter>,
  );
};
const button = (name: string) => screen.findByRole('button', { name });
const none = (name: string) => expect(screen.queryByRole('button', { name })).toBeNull();
const posted = () => calls.filter((c) => c.method === 'POST');

describe('outside aid review', () => {
  const aid = (o: object = {}) => ({ kind: 'outside_aid', outsideAid: { reviewedOn: '2025-11-20', dueOn: '2026-11-20', days: 14, current: [{ organisation: 'Zakat committee', aidType: 'Food parcels' }], ...o } });

  it('says when it was last reviewed, when it is due and what the family receives', async () => {
    mount(aid());
    expect(await screen.findByText('Outside aid last reviewed 20 Nov 2025 · review due 20 Nov 2026 (in 14 days) · receives Food parcels (Zakat committee)')).toBeTruthy();
    expect(screen.queryByText(en.review.overdue)).toBeNull();
  });

  it('past its due date it is overdue; never reviewed and nothing recorded are said', async () => {
    mount(aid({ reviewedOn: null, days: -3, current: [] }));
    expect(await screen.findByText('Outside aid not reviewed since approval · review was due 20 Nov 2026 · no outside aid recorded')).toBeTruthy();
    expect(screen.getByText(en.review.overdue)).toBeTruthy();
  });

  it('Arabic keeps Latin digits', async () => {
    mount(aid({ current: null }), CASE_WORKER, 'ar');
    expect((await screen.findByText(/آخر مراجعة للمساعدات الخارجية/)).textContent).toMatch(/2025.*2026.*خلال 14 يومًا/);
    expect(await button(ar.review.aid.noChanges)).toBeTruthy();
  });

  it('"Reviewed · no changes" posts once; opening outside aid shows the entries and "Complete review"', async () => {
    mount(aid());
    fireEvent.click(await button(en.review.aid.open));
    expect(await button(en.review.aid.complete)).toBeTruthy();
    expect(calls.some((c) => c.path === `/api/households/${HH}/outside-aid`)).toBe(true);
    fireEvent.click(await button(en.review.aid.noChanges));
    await waitFor(() => expect(posted()).toHaveLength(1));
    expect(posted()[0]!.path).toBe(`/api/review/${I}/outside-aid`);
    expect(posted()[0]!.headers.get('idempotency-key')).toBeTruthy();
  });

  it('someone who may not edit the family sees the item without the review button', async () => {
    mount(aid(), ['beneficiaries', 'records', 'approve_applications']);
    expect(await button(en.review.aid.open)).toBeTruthy();
    none(en.review.aid.noChanges);
  });
});

describe('program suggestion', () => {
  const sug = (o: object = {}) => ({ kind: 'program_suggestion', program: { id: 'p1', nameEn: 'Housing Support', nameAr: 'دعم السكن', extras: null, ready: false, ...o } });
  const APPROVER = ['beneficiaries', 'records', 'approve_applications'];

  it('names the program; Approve and Waiting list are one click', async () => {
    mount(sug(), APPROVER);
    expect(await screen.findByText('Suggested for Housing Support')).toBeTruthy();
    fireEvent.click(await button(en.review.approve));
    await waitFor(() => expect(posted()).toHaveLength(1));
    expect(posted()[0]).toMatchObject({ path: `/api/review/${I}/suggestion`, body: { decision: 'approve' } });
    fireEvent.click(await button(en.review.waitingList));
    await waitFor(() => expect(posted()[1]?.body).toEqual({ decision: 'waiting_list' }));
  });

  it('Deny asks for a reason, and for words with Other', async () => {
    mount(sug(), APPROVER);
    fireEvent.click(await button(en.review.deny));
    const confirm = (await button(en.review.confirmDeny)) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(en.review.denyReason), { target: { value: 'other' } });
    expect(confirm.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(en.review.commentRequired), { target: { value: 'They moved in with relatives' } });
    fireEvent.click(confirm);
    await waitFor(() => expect(posted()).toHaveLength(1));
    expect(posted()[0]!.body).toEqual({ decision: 'deny', reason: 'other', comment: 'They moved in with relatives' });
  });

  it('a refusal says why and who can decide', async () => {
    refuse = { status: 403, body: { error: 'own_intake' } };
    mount(sug(), APPROVER);
    fireEvent.click(await button(en.review.approve));
    expect(await screen.findByText(en.review.err.own_intake)).toBeTruthy();
  });

  it('a program with special settings opens Program fit until its details are saved', async () => {
    mount(sug({ extras: 'orphan' }), [...APPROVER, 'intake']);
    expect((await screen.findByRole('link', { name: en.review.approve })).getAttribute('href')).toBe(`/intake/program-fit/${HH}`);
    none(en.review.approve);
    cleanup();
    mount(sug({ extras: 'orphan' }), APPROVER);
    expect(await screen.findByText(en.review.suggestionNeedsIntake)).toBeTruthy();
    cleanup();
    mount(sug({ extras: 'orphan', ready: true }), APPROVER);
    expect(await button(en.review.approve)).toBeTruthy();
  });

  it('a case worker reads it without the decision buttons', async () => {
    mount(sug());
    expect(await screen.findByText('Suggested for Housing Support')).toBeTruthy();
    for (const b of [en.review.approve, en.review.waitingList, en.review.deny]) none(b);
  });
});

describe('application needed', () => {
  const need = { kind: 'application_needed', person: { id: 'k1', nameAr: 'أحمد', nameEn: 'Ahmad' }, note: 'Best reached in the evening' };

  it('names the person and the family, with the note; Start, Share and Done', async () => {
    mount(need);
    expect(await screen.findByRole('heading', { name: 'Ahmad (family of Mariam)' })).toBeTruthy();
    expect(screen.getByText('Needs their own application · note: Best reached in the evening')).toBeTruthy();
    expect(screen.getByRole('link', { name: en.review.startApplication }).getAttribute('href')).toBe('/intake');
    fireEvent.click(await button(en.review.shareApplication));
    expect(await screen.findByRole('heading', { name: en.invitations.form.title })).toBeTruthy();
    fireEvent.click(await button(en.review.applicationDone));
    await waitFor(() => expect(posted()).toHaveLength(1));
    expect(posted()[0]!.path).toBe(`/api/review/${I}/application-needed/done`);
  });

  it('a reader gets no buttons', async () => {
    mount(need, ['beneficiaries', 'records']);
    await screen.findByRole('heading', { name: 'Ahmad (family of Mariam)' });
    expect(screen.queryByRole('link', { name: en.review.startApplication })).toBeNull();
    none(en.review.shareApplication);
    none(en.review.applicationDone);
  });
});

describe('application needed, from the family profile', () => {
  const show = (members: object[]) => render(
    <QueryClientProvider client={new QueryClient()}><I18nextProvider i18n={createI18n('en')}>
      <ApplicationNeeded household={{ id: HH, members } as unknown as Household} countryId={GZ} />
    </I18nextProvider></QueryClientProvider>,
  );
  const member = (id: string, nameEn: string, o: object = {}) => ({ id, nameEn, nameAr: null, roleInHousehold: 'child', deceased: false, ...o });

  it('offers living members who are not the head and sends the person and the note', async () => {
    show([member('h', 'Mariam', { roleInHousehold: 'head' }), member('k1', 'Ahmad'), member('k2', 'Omar', { deceased: true })]);
    const add = (await button(en.review.applicationAdd.add)) as HTMLButtonElement;
    expect(add.disabled).toBe(true);
    const person = screen.getByLabelText(en.review.applicationAdd.person) as HTMLSelectElement;
    expect([...person.options].map((o) => o.text).slice(1)).toEqual(['Ahmad']);
    fireEvent.change(person, { target: { value: 'k1' } });
    fireEvent.change(screen.getByLabelText(en.review.applicationAdd.note), { target: { value: ' Married in May ' } });
    fireEvent.click(add);
    expect(await screen.findByText(en.review.applicationAdd.added)).toBeTruthy();
    expect(posted()[0]).toMatchObject({ path: `/api/households/${HH}/application-needed`, body: { personId: 'k1', note: 'Married in May' } });
  });

  it('a second open item for the person is refused with the reason', async () => {
    refuse = { status: 409, body: { error: 'application_needed_open' } };
    show([member('k1', 'Ahmad')]);
    fireEvent.change(await screen.findByLabelText(en.review.applicationAdd.person), { target: { value: 'k1' } });
    fireEvent.click(await button(en.review.applicationAdd.add));
    expect(await screen.findByText(en.review.err.application_needed_open)).toBeTruthy();
  });
});

describe('completed reviews', () => {
  const done = async (item: object) => {
    items = [{ ...base, status: 'done', decidedAt: new Date().toISOString(), ...item }];
    render(
      <MemoryRouter><QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <I18nextProvider i18n={createI18n('en')}><CompletedReviews country={{ countryId: GZ, permissions: CASE_WORKER }} /></I18nextProvider>
      </QueryClientProvider></MemoryRouter>,
    );
    const text = (await screen.findByTestId('review-result')).textContent;
    cleanup();
    return text;
  };
  const program = { id: 'p1', nameEn: 'Housing Support', nameAr: 'دعم السكن', extras: null, ready: false };

  it('says how each new kind was closed', async () => {
    expect(await done({ kind: 'program_suggestion', program, decision: { decision: 'approve' } })).toBe('Approved · Housing Support');
    expect(await done({ kind: 'program_suggestion', program, decision: { decision: 'deny', reason: 'no_funding' } })).toBe(`Denied · Housing Support · ${en.programFit.reasons.no_funding}`);
    expect(await done({ kind: 'program_suggestion', program, decision: { auto: 'not_needed' } })).toBe(en.review.result.not_needed);
    expect(await done({ kind: 'application_needed', decision: { handled: true } })).toBe(en.review.result.application_needed);
    expect(await done({ kind: 'outside_aid', decision: { handled: true } })).toBe(en.review.result.outside_aid);
  });
});
