import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import en from '../../../../../packages/shared/src/i18n/en.json';
import { adminMe } from '../../../e2e/helpers';
import { createI18n } from '../../i18n';
import { ConsentMigrationPage } from './ConsentMigrationPage';
import { ExceptionsPage } from './ExceptionsPage';
import type { Batch, ConsentException, DryRun } from './consent-migration-api';

const GZ = '11111111-1111-4111-8111-111111111111';
const sysAdmin = { ...adminMe, countries: [{ ...adminMe.countries[0]!, permissions: ['consent_migration', 'approve_overrides'] }] };
const noPerm = { ...adminMe, countries: [{ ...adminMe.countries[0]!, permissions: ['dashboard'] }] };
const T = en.consentMigration;
const F = en.consentFollowUp;

const summary = { totalBeneficiaries: 10, eligible: 8, validPhone: 7, alreadyConsented: 1, optedOut: 1, missingPhone: 1, invalidPhone: 0, notEligible: 2, sharedWithinHousehold: 0,
  sharedAcrossHouseholds: 2, sharedAcrossNumbers: 1, relativeNumber: 0, ambiguous: 0, exceptionResolved: 0, toGrant: 3, partlyOptedOutTuples: 0 };
const dryRun: DryRun = { dryRunId: 'dr-1', countryId: GZ, cutoff: '2026-06-01', hash: 'h', summary, csv: 'category,reference,person,number\ngrant,TP-GZ-1,p1,+970 59 ••• 1111\n' };
const batch = (over: Partial<Batch> = {}): Batch => ({ id: 'b1', countryId: GZ, label: 'x', cutoff: '2026-06-01', status: 'applied', undone: false, events: { granted: 3, withdrawn: 0 }, createdAt: '2026-12-12T08:00:00.000Z', appliedAt: '2026-12-12T08:01:00.000Z', ...over });
const exception = (over: Partial<ConsentException> = {}): ConsentException => ({
  id: 'x1', countryId: GZ, kind: 'shared_across_households', status: 'open', batchId: 'b1', personId: null, maskedPhone: '+970 59 ••• 4412', householdIds: ['h1', 'h2'],
  persons: [{ personId: 'p1', householdId: 'h1', refCode: 'TP-GZ-00001', name: 'Amal' }, { personId: 'p2', householdId: 'h2', refCode: 'TP-GZ-00002', name: 'Basma' }],
  resolution: null, createdAt: '2026-12-12T08:00:00.000Z', resolvedAt: null, ...over,
});

let batches: Batch[];
let exceptions: ConsentException[];
let posts: Array<{ path: string; body: any; country: string | null }>; // eslint-disable-line @typescript-eslint/no-explicit-any
let refuse: Record<string, { status: number; body: unknown }>;
let downloads: string[];

function setup(node: JSX.Element, me: unknown = sysAdmin) {
  posts = [];
  downloads = [];
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    const url = new URL(input, 'http://localhost');
    const method = init.method ?? 'GET';
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
    if (method === 'POST') {
      posts.push({ path: url.pathname, body: init.body ? JSON.parse(String(init.body)) : undefined, country: new Headers(init.headers).get('x-country-id') });
      const r = refuse[url.pathname];
      if (r) return json(r.body, r.status);
      if (url.pathname === '/api/consent-migration/dry-run') return json(dryRun);
      if (url.pathname === '/api/consent-migration/run') return json(batch({ status: 'queued' }));
      if (url.pathname.endsWith('/undo')) return json({ withdrawn: 6, batch: batch({ undone: true }) });
      if (url.pathname === '/api/consent-exceptions') return json(exception({ status: 'resolved', resolution: { arrangement: 'shared_family_phone', granted: 1 } }));
    }
    if (url.pathname === '/api/countries') return json({ items: [{ id: GZ, code: 'GZ', nameEn: 'Gaza', nameAr: 'غزة' }], nextCursor: null });
    if (url.pathname === '/api/consent-migration/batches') return json(batches);
    if (url.pathname.startsWith('/api/consent-migration/dry-runs/')) { downloads.push(url.searchParams.get('category')!); return json({ csv: 'a\n', count: 1 }); }
    if (url.pathname === '/api/consent-exceptions') return json(exceptions.filter((e) => e.status === url.searchParams.get('status')));
    return new Response('{}', { status: 404 });
  }));
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined); // the download link: jsdom cannot navigate
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => undefined }));
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qc.setQueryData(['me'], me);
  render(<QueryClientProvider client={qc}><I18nextProvider i18n={createI18n('en')}><MemoryRouter>{node}</MemoryRouter></I18nextProvider></QueryClientProvider>);
}

beforeEach(() => {
  batches = [batch()];
  exceptions = [exception()];
  refuse = {};
  localStorage.clear();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('Consent migration page', () => {
  it('is refused for someone without the permission and makes no migration call', async () => {
    setup(<ConsentMigrationPage />, noPerm);
    expect((await screen.findByRole('alert')).textContent).toContain(T.forbidden);
    expect(posts).toHaveLength(0);
  });

  it('a dry run sends the cutoff, scope and evidence; shows the categories; the masked samples download', async () => {
    setup(<ConsentMigrationPage />);
    fireEvent.change(await screen.findByLabelText(T.dry.cutoff), { target: { value: '2026-06-01' } });
    fireEvent.change(screen.getByLabelText(T.dry.evidence), { target: { value: 'Paper forms 2024' } });
    fireEvent.click(screen.getByLabelText(T.purposes.distribution_reminders));
    fireEvent.click(screen.getByRole('button', { name: T.dry.run }));
    const optedOut = await screen.findByText(T.cat.optedOut);
    expect(posts[0]).toMatchObject({ path: '/api/consent-migration/dry-run', body: {
      countryId: GZ, cutoff: '2026-06-01', purposes: ['application_updates', 'digital_id', 'assistance_notifications', 'distribution_reminders'], evidence: { description: 'Paper forms 2024' } } });
    expect(within(optedOut.closest('tr')!).getByText('1')).toBeTruthy();
    expect(within(screen.getByText(T.cat.toGrant).closest('tr')!).getByText('3')).toBeTruthy();
    expect(screen.getByText(T.result.masked)).toBeTruthy();
    // a count with a list offers it; a count of zero does not
    fireEvent.click(within(optedOut.closest('tr')!).getByRole('button', { name: T.result.list }));
    await waitFor(() => expect(downloads).toEqual(['opted_out']));
    expect(within(screen.getByText(T.cat.invalidPhone).closest('tr')!).queryByRole('button')).toBeNull();
  });

  it('running needs the typed RUN <count>; production refusals are shown in words', async () => {
    refuse['/api/consent-migration/run'] = { status: 403, body: { error: 'production_not_authorized', message: 'x', params: {} } };
    setup(<ConsentMigrationPage />);
    fireEvent.click(await screen.findByRole('button', { name: T.dry.run }));
    const submit = await screen.findByRole('button', { name: T.run.submit });
    expect(submit).toHaveProperty('disabled', true);
    fireEvent.change(screen.getByLabelText(T.run.confirm), { target: { value: 'RUN 4' } });
    expect(submit).toHaveProperty('disabled', true);
    fireEvent.change(screen.getByLabelText(T.run.confirm), { target: { value: 'run 3' } });
    expect(submit).toHaveProperty('disabled', false);
    fireEvent.click(submit);
    expect((await screen.findByRole('alert')).textContent).toContain('switched off in production');
    expect(posts.find((p) => p.path === '/api/consent-migration/run')?.body).toEqual({ dryRunId: 'dr-1', confirm: 'run 3' });
    expect(screen.queryByText(T.run.queued)).toBeNull();
  });

  it('an authorized run says it is running in the background', async () => {
    setup(<ConsentMigrationPage />);
    fireEvent.click(await screen.findByRole('button', { name: T.dry.run }));
    fireEvent.change(await screen.findByLabelText(T.run.confirm), { target: { value: 'RUN 3' } });
    fireEvent.click(screen.getByRole('button', { name: T.run.submit }));
    expect(await screen.findByText(T.run.queued)).toBeTruthy();
  });

  it('lists the batches and undoes one with a reason', async () => {
    setup(<ConsentMigrationPage />);
    const row = (await screen.findByText(T.batches.status_applied)).closest('tr')!;
    fireEvent.click(within(row).getByRole('button', { name: T.batches.undo }));
    const go = screen.getByRole('button', { name: T.batches.undoSubmit });
    expect(go).toHaveProperty('disabled', true);
    fireEvent.change(screen.getByLabelText(new RegExp(T.batches.undoReason)), { target: { value: 'wrong evidence' } });
    fireEvent.click(go);
    expect(await screen.findByText('6 withdrawals recorded.')).toBeTruthy();
    expect(posts.find((p) => p.path === '/api/consent-migration/batches/b1/undo')?.body).toEqual({ reason: 'wrong evidence' });
  });
});

describe('Consent follow-up page', () => {
  it('shows the masked number and the people, and resolves only when every person has a decision', async () => {
    setup(<ExceptionsPage />);
    expect(await screen.findByText(F.kinds.shared_across_households)).toBeTruthy();
    expect(screen.getByText('+970 59 ••• 4412')).toBeTruthy();
    const resolve = screen.getByRole('button', { name: F.resolve });
    expect(resolve).toHaveProperty('disabled', true);
    fireEvent.click(within(screen.getByRole('group', { name: 'Decision for Amal' })).getByLabelText(F.grant));
    expect(resolve).toHaveProperty('disabled', true);
    fireEvent.click(within(screen.getByRole('group', { name: 'Decision for Basma' })).getByLabelText(F.decline));
    expect(resolve).toHaveProperty('disabled', false);
    fireEvent.change(screen.getByLabelText(F.arrangement), { target: { value: 'neighbour_phone' } });
    fireEvent.click(resolve);
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toMatchObject({ path: '/api/consent-exceptions', country: GZ, body: {
      exceptionId: 'x1', arrangement: 'neighbour_phone', decisions: [{ personId: 'p1', grant: true }, { personId: 'p2', grant: false }] } });
  });

  it('a kind with no grant takes the arrangement only', async () => {
    exceptions = [exception({ kind: 'invitation_unmatched', batchId: null, persons: [], maskedPhone: null })];
    setup(<ExceptionsPage />);
    expect(await screen.findByText(F.noDecisions)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: F.resolve }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]!.body.decisions).toEqual([]);
  });

  it('a refusal (someone resolved it first) is shown in words, and the Resolved tab shows the outcome', async () => {
    refuse['/api/consent-exceptions'] = { status: 409, body: { error: 'exception_already_resolved', message: 'x', params: {} } };
    exceptions = [exception({ persons: [] })];
    setup(<ExceptionsPage />);
    fireEvent.click(await screen.findByRole('button', { name: F.resolve }));
    expect((await screen.findByRole('alert')).textContent).toContain('already resolved');
    exceptions = [exception({ status: 'resolved', resolution: { arrangement: 'shared_family_phone', note: 'one phone', granted: 1 } })];
    fireEvent.click(screen.getByRole('tab', { name: F.resolved }));
    expect(await screen.findByText(/Resolved: Shared family phone\. 1 grant recorded\./)).toBeTruthy();
  });

  it('is refused for a role without the permission', async () => {
    setup(<ExceptionsPage />, noPerm);
    expect((await screen.findByRole('alert')).textContent).toContain(F.forbidden);
  });
});
