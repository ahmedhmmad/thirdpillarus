import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import en from '../../../../../packages/shared/src/i18n/en.json';
import { adminMe } from '../../../e2e/helpers';
import { createI18n } from '../../i18n';
import { MessagesPage } from './MessagesPage';
import { statusTone, type MessageDetail, type MessageRow, type ReplyRow, type TemplateRow } from './messages-api';

const GZ = '11111111-1111-4111-8111-111111111111';
const me = { ...adminMe, countries: [{ ...adminMe.countries[0]!, permissions: ['messages'] }] };
const T = en.messages;

const row = (over: Partial<MessageRow>): MessageRow => ({
  id: 'm1', maskedPhone: '+970 59 ••• 4412', purpose: 'application_received', channel: 'whatsapp', status: 'delivered', suppressReason: null, holdReason: null,
  notBefore: null, outcomeUnknown: false, costMicros: 5000, estCostMicros: null, language: 'ar', invitation: false, householdRef: 'TP-GZ-00418', fallbackOf: null,
  createdAt: '2026-12-12T08:00:00.000Z', sentAt: '2026-12-12T08:00:05.000Z', final: true, canResend: true, canSendOtherChannel: true, ...over,
});
const detail = (r: MessageRow): MessageDetail => ({ ...r, lastError: null, timeline: [
  { at: r.createdAt, kind: 'queued' }, { at: '2026-12-12T08:00:05.000Z', kind: 'handed_over', channel: r.channel }, { at: '2026-12-12T08:00:09.000Z', kind: 'status', status: r.status },
] });

let lists: Record<string, MessageRow[]>;
let details: Record<string, MessageDetail>;
let replies: ReplyRow[];
let summary: object;
let templates: TemplateRow[];
let settings: object;
let posts: Array<{ path: string; body: unknown; country: string | null }>;
let calls: string[];
let puts: Array<{ path: string; body: unknown; country: string | null }>;
const reply = (over: Partial<ReplyRow>): ReplyRow => ({
  id: '5', maskedPhone: '+970 59 ••• 4412', channel: 'whatsapp', body: 'hello', receivedAt: '2026-12-12T09:00:00.000Z', unknownNumber: false, assignable: true, earlierIds: [], ...over,
});

function setup(path = '/messages') {
  posts = [];
  puts = [];
  calls = [];
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    const url = new URL(input, 'http://localhost');
    const method = init.method ?? 'GET';
    const headers = new Headers(init.headers);
    calls.push(`${method} ${url.pathname}${url.search}`);
    const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
    if (method === 'POST') {
      posts.push({ path: url.pathname, body: init.body ? JSON.parse(String(init.body)) : undefined, country: headers.get('x-country-id') });
      return new Response(JSON.stringify({ outboxId: 'new1', status: 'queued' }), { status: 201 });
    }
    if (method === 'PUT') {
      puts.push({ path: url.pathname, body: init.body ? JSON.parse(String(init.body)) : undefined, country: headers.get('x-country-id') });
      return json({ linked: 1 });
    }
    if (url.pathname === '/api/households') {
      return json({ items: [{ id: 'hh1', refCode: 'TP-GZ-00418', head: { nameAr: null, nameEn: 'Sara Ali' }, familyType: null, dependents: 2, programs: [], zakat: null, status: 'active', approvedAt: null }], nextCursor: null });
    }
    if (url.pathname === '/api/countries') return json({ items: [{ id: GZ, code: 'GZ', nameEn: 'Gaza', nameAr: 'غزة', settings }], nextCursor: null });
    if (url.pathname === '/api/messages') return json({ items: lists[url.searchParams.get('tab') ?? 'sent'] ?? [], nextCursor: null });
    if (url.pathname === '/api/messages/summary') return json({ sent: 200, delivered: 188, failed: 9, whatsapp: 150, sms: 50, costMicros: 8_640_000, sentByPurpose: { application_received: 31 }, quietStart: '22:00', quietEnd: '06:30', paused: true, countryLocked: false, providers: { whatsapp: 'connected', sms: 'not_set' }, ...summary });
    if (url.pathname === '/api/messages/replies') return json({ items: replies, nextCursor: null });
    if (url.pathname === '/api/messaging/templates') return json(templates);
    const id = url.pathname.split('/').pop()!;
    if (url.pathname.startsWith('/api/messages/') && details[id]) return json(details[id]);
    return new Response('{}', { status: 404 });
  }));
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qc.setQueryData(['me'], me);
  render(<QueryClientProvider client={qc}><I18nextProvider i18n={createI18n('en')}><MemoryRouter initialEntries={[path]}><MessagesPage /></MemoryRouter></I18nextProvider></QueryClientProvider>);
}

beforeEach(() => {
  lists = { sent: [], queued: [], attention: [] };
  details = {};
  replies = [];
  templates = [];
  settings = {};
  summary = {};
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('Messages page', () => {
  it('lists a message with a masked phone, the family reference, purpose, channel, status and cost, and never a full number', async () => {
    lists.sent = [row({})];
    setup();
    const cells = await screen.findByText('+970 59 ••• 4412');
    const tr = cells.closest('tr')!;
    expect(within(tr).getByText('TP-GZ-00418')).toBeTruthy();
    expect(within(tr).getByText(T.purpose.application_received)).toBeTruthy();
    expect(within(tr).getByText(T.channel.whatsapp)).toBeTruthy();
    expect(within(tr).getByText(T.status.delivered)).toBeTruthy();
    expect(within(tr).getByText('$0.005')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/\+970\s?59\d{5}/);
  });

  it('shows the month, the safeguards with the country\'s own quiet hours, and the providers', async () => {
    setup();
    const month = await screen.findByRole('region', { name: T.month.label });
    await waitFor(() => expect(month.textContent).toContain('200'));
    for (const text of ['94%', '9 failed', '75%', '25% by SMS', '$8.64']) expect(month.textContent).toContain(text);
    expect(screen.getByText('Quiet hours 22:00–06:30 local time. Messages wait until they end.')).toBeTruthy();
    const providers = screen.getByRole('region', { name: T.providers.title });
    expect(within(providers).getByText(T.providers.state.connected)).toBeTruthy();
    expect(within(providers).getByText(T.providers.state.not_set)).toBeTruthy();
    expect(within(providers).getByText(T.providers.paused)).toBeTruthy();
  });

  it('a locked country says so, not that sending is paused', async () => {
    summary = { paused: false, countryLocked: true };
    setup();
    const providers = await screen.findByRole('region', { name: T.providers.title });
    expect(within(providers).getByText(T.providers.locked)).toBeTruthy();
    expect(within(providers).queryByText(T.providers.paused)).toBeNull();
  });

  it('a link to one list opens it: /messages?tab=attention', async () => {
    setup('/messages?tab=attention');
    await screen.findByText(T.empty.attention);
    expect(screen.getByRole('tab', { name: T.tabs.attention }).getAttribute('aria-selected')).toBe('true');
  });

  it('shows the four lists and asks the API for the open one with the working country', async () => {
    setup();
    await screen.findByText(T.empty.sent);
    expect(screen.getAllByRole('tab').map((x) => x.textContent)).toEqual([T.tabs.sent, T.tabs.queued, T.tabs.attention, T.tabs.replies]);
    fireEvent.click(screen.getByRole('tab', { name: T.tabs.queued }));
    await screen.findByText(T.empty.queued);
    expect(calls.some((c) => c.includes('/api/messages?') && c.includes('tab=queued'))).toBe(true);
  });

  it('awaiting_investigation sits under Needs attention with the check-before-resending text', async () => {
    lists.attention = [row({ id: 'm2', status: 'awaiting_investigation', outcomeUnknown: true, final: false, canResend: false, canSendOtherChannel: false })];
    setup();
    fireEvent.click(await screen.findByRole('tab', { name: T.tabs.attention }));
    expect(await screen.findByText('We could not confirm whether this message was sent. Check before resending.')).toBeTruthy();
    expect(screen.getByText(T.status.awaiting_investigation, { selector: '.badge' })).toBeTruthy();
  });

  it('a suppressed row says why', async () => {
    lists.attention = [row({ id: 'm3', status: 'suppressed', suppressReason: 'duplicate_recent', canResend: false, canSendOtherChannel: false })];
    setup();
    fireEvent.click(await screen.findByRole('tab', { name: T.tabs.attention }));
    expect(await screen.findByText(T.suppress.duplicate_recent)).toBeTruthy();
  });

  it('the filter bar sends its choices to the API', async () => {
    setup();
    await screen.findByText(T.empty.sent);
    fireEvent.change(screen.getByLabelText(T.filter.channel), { target: { value: 'sms' } });
    fireEvent.change(screen.getByLabelText(T.filter.from), { target: { value: '2026-12-01' } });
    await waitFor(() => expect(calls.some((c) => c.includes('channel=sms') && c.includes('from=2026-12-01'))).toBe(true));
    await screen.findByText(T.empty.filtered);
  });

  describe('a message\'s actions', () => {
    const open = async () => fireEvent.click(await screen.findByRole('button', { name: new RegExp(T.detail.open) }));

    it('the resend button is hidden until the message is final', async () => {
      const r = row({ status: 'accepted', final: false, canResend: false, canSendOtherChannel: false });
      lists.sent = [r];
      details.m1 = detail(r);
      setup();
      await open();
      expect(await screen.findByText(T.actions.notFinal)).toBeTruthy();
      expect(screen.queryByRole('button', { name: T.actions.resend })).toBeNull();
      expect(screen.queryByRole('button', { name: T.actions.other_sms })).toBeNull();
    });

    it('a final message can be sent again, with one action id per click, to the working country', async () => {
      const r = row({ status: 'failed' });
      lists.sent = [r];
      details.m1 = detail(r);
      setup();
      await open();
      fireEvent.click(await screen.findByRole('button', { name: T.actions.resend }));
      await screen.findByText(T.actions.queued);
      expect(posts).toHaveLength(1);
      expect(posts[0]).toMatchObject({ path: '/api/messages/m1/resend', country: GZ });
      expect((posts[0]!.body as { actionId: string }).actionId).toMatch(/^[0-9a-f-]{36}$/);
    });

    it('send by the other channel names the other channel; an invitation offers only "send again"', async () => {
      const r = row({ status: 'undelivered' });
      lists.sent = [r, row({ id: 'm9', invitation: true, householdRef: null, canSendOtherChannel: true, status: 'failed' })];
      details.m1 = detail(r);
      details.m9 = detail({ ...lists.sent[1]!, canSendOtherChannel: false });
      setup();
      fireEvent.click((await screen.findAllByRole('button', { name: new RegExp(T.detail.open) }))[0]!);
      fireEvent.click(await screen.findByRole('button', { name: T.actions.other_sms }));
      await waitFor(() => expect(posts[0]).toMatchObject({ path: '/api/messages/m1/send-other-channel', body: { channel: 'sms' } }));
      fireEvent.click((await screen.findAllByRole('button', { name: new RegExp(T.detail.open) }))[1]!);
      await screen.findByText(T.detail.title);
      await waitFor(() => expect(screen.queryByRole('button', { name: T.actions.other_sms })).toBeNull());
    });

    it('the timeline lists what the callbacks recorded', async () => {
      const r = row({});
      lists.sent = [r];
      details.m1 = detail(r);
      setup();
      await open();
      await screen.findByText(T.timeline.queued);
      const items = screen.getAllByRole('listitem');
      expect(items.map((i) => i.textContent).join('|')).toContain(T.timeline.queued);
      expect(items.map((i) => i.textContent).join('|')).toContain('Twilio reported: Delivered');
    });
  });

  it('templates show language, approval state and an Edit in Twilio link', async () => {
    templates = [{ contentSid: 'HX1', name: 'invite_ar', language: 'ar', variables: ['1'], whatsappState: 'approved', usedFor: [{ purpose: 'invitation', language: 'ar' }] }];
    setup();
    fireEvent.click(await screen.findByRole('link', { name: T.editTemplates }));
    const link = await screen.findByRole('link', { name: T.templates.edit });
    expect(link.getAttribute('href')).toBe('https://console.twilio.com/us1/develop/sms/content-template-builder');
    expect(screen.getByText(T.templates.states.approved)).toBeTruthy();
    expect(within(link.closest('tr')!).getByText(T.language.ar)).toBeTruthy();
  });

  describe('the emails on the templates page', () => {
    const E = T.templates.email;
    const frame = (name: string, language: string) => screen.findByTitle(E.preview.replace('{name}', name).replace('{language}', language)) as Promise<HTMLIFrameElement>;

    it('shows each of the seven emails in both languages, with the subject and the details of the country', async () => {
      settings = { familyEmailAllowed: true, familyEmailWordingApproved: true, helpline: '+20 2 555 0100', contactEmail: 'egypt@example.org' };
      setup('/messages?tab=templates');
      const group = await screen.findByRole('group', { name: E.choose });
      expect(within(group).getAllByRole('button')).toHaveLength(7);
      expect(screen.getByText('Apply For Assistance with Third Pillar Charity')).toBeTruthy();
      fireEvent.click(within(group).getByRole('button', { name: T.purpose.waiting_list }));
      expect(screen.getByText('Your application is on the waiting list')).toBeTruthy();
      expect(screen.getByText('طلبكم على قائمة الانتظار')).toBeTruthy();
      const [inEnglish, inArabic] = [await frame(T.purpose.waiting_list, T.language.en), await frame(T.purpose.waiting_list, T.language.ar)];
      await waitFor(() => expect(inEnglish.getAttribute('srcdoc')).toContain('egypt@example.org'));
      expect(inEnglish.getAttribute('srcdoc')).toContain('0100');
      expect(inArabic.getAttribute('srcdoc')).toContain('dir="rtl"');
      expect(screen.getByText(E.status.on)).toBeTruthy();
      expect(screen.getByText(T.templates.fills.waitingPrograms)).toBeTruthy();
    });

    it('a preview runs no script and holds no link to follow', async () => {
      setup('/messages?tab=templates');
      const f = await frame(T.purpose.invitation, T.language.en);
      expect(f.getAttribute('sandbox')).toBe('allow-same-origin');
      expect(f.getAttribute('srcdoc')).toContain('Start my application');
      expect(f.getAttribute('srcdoc')).not.toContain('href=');
    });

    it('says when an email is not sent: email is off, or the wording is not approved (the approval email does not wait for that)', async () => {
      setup('/messages?tab=templates');
      expect(await screen.findByText(E.status.off)).toBeTruthy();
      cleanup();
      settings = { familyEmailAllowed: true };
      setup('/messages?tab=templates');
      expect(await screen.findByText(E.status.approval)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: T.purpose.approval_digital_id }));
      expect(screen.getByText(E.status.on)).toBeTruthy();
    });
  });

  it('replies show a masked number and mark an unknown one', async () => {
    replies = [reply({ id: '5', body: 'thank you', unknownNumber: true, assignable: false })];
    setup();
    fireEvent.click(await screen.findByRole('tab', { name: T.tabs.replies }));
    expect(await screen.findByText('thank you')).toBeTruthy();
    expect(screen.getByText(T.replies.unknown)).toBeTruthy();
  });

  it('loads with at most 3 API calls: the country, the figures and the list', async () => {
    setup();
    await screen.findByText(T.empty.sent);
    expect(calls.filter((c) => c.startsWith('GET')).length).toBeLessThanOrEqual(3);
  });

  describe('replies to assign', () => {
    const pick = async (id: string) => {
      fireEvent.click(await screen.findByRole('tab', { name: T.tabs.replies }));
      fireEvent.click(await screen.findByRole('button', { name: new RegExp(`${T.assign.open}.*${id === '9' ? 'latest' : id}`) }));
      fireEvent.change(screen.getByLabelText(T.assign.search), { target: { value: 'TP-GZ' } });
      fireEvent.change(await screen.findByLabelText(T.assign.household), { target: { value: 'hh1' } });
    };

    it('a shared number: the earlier replies are offered unticked, and only the chosen reply is sent', async () => {
      replies = [reply({ id: '9', body: 'latest', earlierIds: ['8'] }), reply({ id: '8', body: 'older' })];
      setup();
      await pick('9');
      const box = screen.getByRole('checkbox', { name: /older/ }) as HTMLInputElement;
      expect(box.checked).toBe(false);
      fireEvent.click(screen.getByRole('button', { name: T.assign.submit }));
      await waitFor(() => expect(puts).toHaveLength(1));
      expect(puts[0]).toEqual({ path: '/api/messaging/inbound/9/household', country: GZ, body: { countryId: GZ, householdId: 'hh1', alsoInboundIds: [] } });
      expect(calls.some((c) => c.startsWith('GET /api/households?') && c.includes('q=TP-GZ'))).toBe(true);
    });

    it('an unknown number: the earlier replies are pre-ticked and sent along', async () => {
      replies = [reply({ id: '9', body: 'latest', unknownNumber: true, earlierIds: ['8'] }), reply({ id: '8', body: 'older', unknownNumber: true })];
      setup();
      await pick('9');
      expect((screen.getByRole('checkbox', { name: /older/ }) as HTMLInputElement).checked).toBe(true);
      fireEvent.click(screen.getByRole('button', { name: T.assign.submit }));
      await waitFor(() => expect(puts).toHaveLength(1));
      expect(puts[0]!.body).toEqual({ countryId: GZ, householdId: 'hh1', alsoInboundIds: ['8'] });
    });
  });
});

describe('status chips', () => {
  it('use the prototype\'s colours: read navy, delivered blue-grey, waiting sand, failed red', () => {
    expect(statusTone('read')).toBe('solid');
    expect(statusTone('delivered')).toBe('info');
    expect(statusTone('queued')).toBe('warn');
    expect(statusTone('failed')).toBe('danger');
    expect(statusTone('awaiting_investigation')).toBe('danger');
    expect(statusTone('suppressed')).toBe('muted');
  });
});
