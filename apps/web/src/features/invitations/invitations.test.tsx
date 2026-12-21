import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import en from '../../../../../packages/shared/src/i18n/en.json';
import { adminMe } from '../../../e2e/helpers';
import { createI18n } from '../../i18n';
import { InvitationsPage } from './InvitationsPage';
import { parseRows, statusTone, type InvitationRow } from './invitations-api';
import { detailText } from './invitation-text';

const GZ = '11111111-1111-4111-8111-111111111111';
const me = { ...adminMe, countries: [{ ...adminMe.countries[0]!, permissions: ['invitations'] }] };
const T = en.invitations;

const row = (over: Partial<InvitationRow>): InvitationRow => ({
  id: 'i1', name: 'Mona Saleh', phone: '+970591112222', email: null, language: 'ar', status: 'sent', createdAt: '2026-12-12T10:14:00.000Z', expiresAt: '2027-01-11T10:14:00.000Z',
  sentBy: { id: 'u1', name: 'Amina R.' }, channels: ['whatsapp'], consentLevel: 'full', openedCount: 0, lastStep: null, cancelReason: null, replaced: false,
  householdId: null, householdRef: null, message: { status: 'sent', suppressReason: null, holdReason: null }, canAct: true, ...over,
});

let rows: InvitationRow[];
let counts: Record<string, number>;
let applicationsOpen: boolean;
let posts: Array<{ path: string; body: unknown; country: string | null; key: string | null }>;
let respond: (path: string, body: unknown) => Response | null;

function setup() {
  posts = [];
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    const url = new URL(input, 'http://localhost');
    const method = init.method ?? 'GET';
    const headers = new Headers(init.headers);
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
    if (method === 'POST') {
      const body = init.body ? JSON.parse(String(init.body)) : undefined;
      posts.push({ path: url.pathname, body, country: headers.get('x-country-id'), key: headers.get('Idempotency-Key') });
      return respond(url.pathname, body) ?? json({ id: 'new' }, 201);
    }
    if (url.pathname === '/api/countries') return json({ items: [{ id: GZ, code: 'GZ', nameEn: 'Gaza', nameAr: 'غزة', settings: { applicationsOpen } }], nextCursor: null });
    if (url.pathname === '/api/invitations/counts') return json(counts);
    if (url.pathname === '/api/invitations') {
      const status = url.searchParams.get('status');
      return json({ items: rows.filter((r) => !status || r.status === status), nextCursor: null });
    }
    return json({}, 404);
  }));
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qc.setQueryData(['me'], me);
  render(<QueryClientProvider client={qc}><I18nextProvider i18n={createI18n('en')}><MemoryRouter><InvitationsPage /></MemoryRouter></I18nextProvider></QueryClientProvider>);
}

beforeEach(() => {
  rows = [];
  counts = {};
  applicationsOpen = true;
  respond = () => null;
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

/** The invite button is disabled until the country (and so whether applications are open) is known. */
async function openPanel(): Promise<void> {
  const b = await screen.findByRole('button', { name: new RegExp(T.invite) });
  await waitFor(() => expect((b as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(b);
}

describe('parseRows', () => {
  const d = { language: 'ar', consentLevel: 'full' } as const;
  it('reads name, number and email split by a tab, a semicolon or a comma, skips a header line and blanks, and finds the email wherever it stands', () => {
    const r = parseRows('Name,Phone,Email\nMona Saleh, 0591112222 ,m@example.org\n\nHassan\th@example.org\t0592223333\n"Lina Awad";+970593334444', d);
    expect(r).toEqual([
      { name: 'Mona Saleh', phone: '0591112222', email: 'm@example.org', ...d },
      { name: 'Hassan', phone: '0592223333', email: 'h@example.org', ...d },
      { name: 'Lina Awad', phone: '+970593334444', ...d },
    ]);
  });
  it('keeps a row with no contact (the server names the problem)', () => {
    expect(parseRows('Just A Name', d)).toEqual([{ name: 'Just A Name', ...d }]);
  });
});

describe('Invitations page', () => {
  it('lists each invitation with its contact, who sent it and how, its status chip and the detail line', async () => {
    rows = [
      row({}),
      row({ id: 'i2', name: 'Hassan Odeh', phone: null, email: 'h.odeh@example.com', channels: ['email'], status: 'opened', openedCount: 2 }),
      row({ id: 'i3', name: 'Rasha Kamal', status: 'started', lastStep: 2 }),
      row({ id: 'i4', name: 'Nour Saleh', status: 'submitted', householdId: 'h1', householdRef: 'TP-GZ-00611', canAct: false }),
      row({ id: 'i5', name: 'Lina Awad', status: 'failed', message: { status: 'suppressed', suppressReason: 'no_mapping', holdReason: null } }),
      row({ id: 'i6', name: 'Sami Jaber', status: 'cancelled', cancelReason: 'wrong email', canAct: false }),
    ];
    counts = { sent: 1, opened: 1, started: 1, submitted: 1, failed: 1, cancelled: 1 };
    setup();
    const mona = (await screen.findByText('Mona Saleh')).closest('tr')!;
    expect(within(mona).getByText('+970591112222')).toBeTruthy();
    expect(within(mona).getByText(`Amina R. · ${T.channel.whatsapp}`)).toBeTruthy();
    expect(within(mona).getByText(T.status.sent)).toBeTruthy();
    expect(within(screen.getByText('Hassan Odeh').closest('tr')!).getByText('Opened the link twice')).toBeTruthy();
    expect(within(screen.getByText('Rasha Kamal').closest('tr')!).getByText('Reached step 3 of 4')).toBeTruthy();
    const nour = screen.getByText('Nour Saleh').closest('tr')!;
    expect(within(nour).getByText('Application TP-GZ-00611')).toBeTruthy();
    expect(within(nour).getByRole('link', { name: T.viewApplication }).getAttribute('href')).toBe('/beneficiaries/h1');
    expect(within(nour).queryByRole('button')).toBeNull();
    expect(within(screen.getByText('Lina Awad').closest('tr')!).getByText('Not delivered: no message template for this language')).toBeTruthy();
    const sami = screen.getByText('Sami Jaber').closest('tr')!;
    expect(within(sami).getByText('Cancelled · wrong email')).toBeTruthy();
    expect(within(sami).queryByRole('button')).toBeNull();
    // the pills carry the counts
    expect(screen.getByRole('button', { name: `${T.all} · 6` })).toBeTruthy();
    expect(screen.getByRole('button', { name: `${T.status.opened} · 1` })).toBeTruthy();
  });

  it('a failed or expired invitation offers "Send new link", others "Resend"; resend asks the API for the working country and says the old link stopped', async () => {
    rows = [row({ id: 'i5', name: 'Lina Awad', status: 'failed' }), row({ id: 'i1', name: 'Mona Saleh' })];
    setup();
    const lina = (await screen.findByText('Lina Awad')).closest('tr')!;
    expect(within(lina).getByRole('button', { name: T.sendNew })).toBeTruthy();
    const mona = screen.getByText('Mona Saleh').closest('tr')!;
    fireEvent.click(within(mona).getByRole('button', { name: T.resend }));
    await screen.findByText('A new link was sent to Mona Saleh. The old link no longer works.');
    expect(posts.find((p) => p.path === '/api/invitations/i1/resend')).toMatchObject({ country: GZ });
  });

  it('Copy link opens the link from the API and puts it on the clipboard; without a clipboard it shows the link to copy by hand', async () => {
    rows = [row({})];
    respond = (path) => (path.endsWith('/link') ? new Response(JSON.stringify({ link: 'https://app.example/apply/i#tp1.abc', expiresAt: '2027-01-11T10:14:00.000Z' }), { status: 200 }) : null);
    const write = vi.fn().mockRejectedValue(new Error('denied'));
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: write }, configurable: true });
    setup();
    fireEvent.click(await screen.findByRole('button', { name: T.copy }));
    const box = await screen.findByDisplayValue('https://app.example/apply/i#tp1.abc');
    expect((box as HTMLInputElement).readOnly).toBe(true);
    expect(write).toHaveBeenCalledWith('https://app.example/apply/i#tp1.abc');
    write.mockResolvedValue(undefined);
    fireEvent.click(screen.getByRole('button', { name: T.copy }));
    await screen.findByText(`${T.copied} ✓`);
  });

  it('Cancel asks for a reason first, then cancels with it', async () => {
    rows = [row({})];
    setup();
    fireEvent.click(await screen.findByRole('button', { name: T.cancel }));
    fireEvent.click(screen.getByRole('button', { name: T.cancelConfirm }));
    await screen.findByText(T.cancelReasonRequired);
    expect(posts).toHaveLength(0);
    fireEvent.change(screen.getByLabelText(T.cancelReason), { target: { value: 'wrong person' } });
    fireEvent.click(screen.getByRole('button', { name: T.cancelConfirm }));
    await waitFor(() => expect(posts.find((p) => p.path === '/api/invitations/i1/cancel')?.body).toEqual({ reason: 'wrong person' }));
    await screen.findByText('The invitation to Mona Saleh was cancelled.');
  });

  it('is blocked, with the reason, while applications are off', async () => {
    applicationsOpen = false;
    setup();
    await screen.findByText(T.closedBanner);
    expect((screen.getByRole('button', { name: new RegExp(T.invite) }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('one person: needs a name and a number, shows the chosen consent wording and a preview in the message language, then sends with the working country', async () => {
    setup();
    await openPanel();
    fireEvent.click(screen.getByRole('button', { name: T.form.send }));
    await screen.findByText(T.form.needName);
    expect(screen.getByText(T.form.needContact)).toBeTruthy();
    expect(posts).toHaveLength(0);

    expect(screen.getByTestId('consent-wording').textContent).toContain('agreed to receive WhatsApp messages');
    fireEvent.click(screen.getByLabelText(T.form.consentOnly));
    expect(screen.getByTestId('consent-wording').textContent).toContain('asked for an invitation to apply');

    fireEvent.change(screen.getByLabelText(T.form.name), { target: { value: 'Mona Saleh' } });
    fireEvent.change(screen.getByLabelText(T.form.phone), { target: { value: '0591112222' } });
    fireEvent.click(screen.getByLabelText(T.form.ar));
    const preview = screen.getByTestId('invitation-preview');
    expect(preview.getAttribute('lang')).toBe('ar');
    expect(preview.textContent).toContain('مرحبًا Mona Saleh');
    fireEvent.click(screen.getByRole('button', { name: T.form.send }));
    await screen.findByText('The invitation to Mona Saleh is queued. It goes out when messaging allows.');
    const sent = posts.find((p) => p.path === '/api/invitations')!;
    expect(sent.body).toEqual({ name: 'Mona Saleh', phone: '0591112222', language: 'ar', consentLevel: 'invitation_only' });
    expect(sent.country).toBe(GZ);
    expect(sent.key).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('many people: each row shows the server check and keeps its own consent level; the send button counts the ready rows', async () => {
    respond = (path) => {
      if (path === '/api/invitations/check') return new Response(JSON.stringify([{ row: 1, problem: null }, { row: 2, problem: 'bad_phone' }, { row: 3, problem: 'invitation_exists' }]), { status: 200 });
      if (path === '/api/invitations/bulk') return new Response(JSON.stringify({ accepted: 1, refused: [{ row: 2, reason: 'bad_phone' }] }), { status: 201 });
      return null;
    };
    setup();
    await openPanel();
    fireEvent.click(screen.getByRole('button', { name: T.form.many }));
    fireEvent.change(screen.getByLabelText(T.bulk.paste), { target: { value: 'Mona, 0591112222\nBad Number, 12\nTaken, 0593334444' } });
    await screen.findByText(T.bulk.problem.bad_phone);
    expect(screen.getByText(T.bulk.problem.ready)).toBeTruthy();
    expect(screen.getByText(T.bulk.problem.invitation_exists)).toBeTruthy();
    expect(screen.getByText('1 ready · 2 need attention')).toBeTruthy();
    fireEvent.change(screen.getByLabelText(`${T.bulk.consent} 1`), { target: { value: 'invitation_only' } });
    await screen.findByText(T.bulk.problem.bad_phone);
    fireEvent.click(await screen.findByRole('button', { name: 'Send 1 invitation' }));
    await screen.findByText('1 queued for sending · 1 not sent');
    const bulk = posts.find((p) => p.path === '/api/invitations/bulk')!;
    expect((bulk.body as { rows: Array<{ consentLevel: string }> }).rows.map((r) => r.consentLevel)).toEqual(['invitation_only', 'full', 'full']);
    expect(screen.getByText(`${T.bulk.row} 2: ${T.bulk.problem.bad_phone}`)).toBeTruthy();
  });

  it('more than 200 rows is said before anything is sent', async () => {
    setup();
    await openPanel();
    fireEvent.click(screen.getByRole('button', { name: T.form.many }));
    const many = Array.from({ length: 201 }, (_, i) => `P${i}, +9705977${String(i).padStart(5, '0')}`).join('\n');
    fireEvent.change(screen.getByLabelText(T.bulk.paste), { target: { value: many } });
    await screen.findByText('A batch holds at most 200 people. Remove some rows.');
    expect(screen.getByRole('button', { name: /^Send/ }).hasAttribute('disabled')).toBe(true);
  });
});

describe('status tones', () => {
  it('follow the prototype: submitted solid, failed danger, opened and started sand, expired and cancelled grey', () => {
    expect(statusTone('submitted')).toBe('solid');
    expect(statusTone('failed')).toBe('danger');
    expect(statusTone('opened')).toBe('warn');
    expect(statusTone('started')).toBe('warn');
    expect(statusTone('expired')).toBe('muted');
    expect(statusTone('cancelled')).toBe('muted');
    expect(statusTone('sent')).toBe('info');
  });
});

describe('detailText for a queued invitation', () => {
  const t = createI18n('en').t.bind(createI18n('en'));
  const queued = (holdReason: string | null) => ({ status: 'queued', householdId: null, householdRef: null, openedCount: 0, lastStep: null, cancelReason: null, replaced: false, message: { status: 'queued', suppressReason: null, holdReason } }) as unknown as InvitationRow;
  it('says "held" only for a pause; a duplicate waiting on an earlier message reads as waiting to be sent', () => {
    expect(detailText(queued('paused'), t)).toBe(en.invitations.detail.held);
    expect(detailText(queued('duplicate_in_flight'), t)).toBe(en.invitations.detail.queued);
    expect(detailText(queued(null), t)).toBe(en.invitations.detail.queued);
  });
});
