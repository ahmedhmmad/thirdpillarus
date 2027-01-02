import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ar from '../../../../../packages/shared/src/i18n/ar.json';
import en from '../../../../../packages/shared/src/i18n/en.json';
import { createI18n } from '../../i18n';
import { ConsentBlock } from './ConsentBlock';
import { DigitalIdBlock } from './DigitalIdBlock';
import { MessagingBlock } from './MessagingBlock';
import type { HouseholdReach } from './types';

const HH = 'a1111111-1111-4111-8111-111111111111';
const GZ = '11111111-1111-4111-8111-111111111111';
const HEAD = 'f1111111-1111-4111-8111-111111111111';
const SPOUSE = 'f2222222-2222-4222-8222-222222222222';
const D1 = 'd1111111-1111-4111-8111-111111111111';

const reach = (over: Partial<HouseholdReach> = {}): HouseholdReach => ({
  language: 'ar', familyEmailAllowed: false, spouseCards: false, digitalIdOnApproval: true,
  persons: [
    { id: HEAD, nameAr: 'فاطمة أبو حسن', nameEn: 'Fatima Abu Hasan', role: 'head', deceased: false, contacts: [{ kind: 'phone', key: 'p:1', masked: '+970 59 ••• 4412' }] },
    { id: SPOUSE, nameAr: null, nameEn: 'Samir', role: 'spouse', deceased: false, contacts: [] },
  ],
  consent: [
    { personId: HEAD, contactKey: 'p:1', channel: 'whatsapp', purpose: 'application_updates', status: 'granted', source: 'staff_intake', recordedAt: '2026-12-11T08:00:00.000Z' },
    { personId: HEAD, contactKey: 'p:1', channel: 'whatsapp', purpose: 'digital_id', status: 'granted', source: 'staff_intake', recordedAt: '2026-12-11T08:00:00.000Z' },
    { personId: HEAD, contactKey: 'p:1', channel: 'sms', purpose: 'digital_id', status: 'withdrawn', source: 'staff_withdrawal', recordedAt: '2026-12-12T08:00:00.000Z' },
  ],
  digitalIds: [{ id: D1, holderPersonId: HEAD, holderRole: 'head', issuedAt: '2026-12-11T09:00:00.000Z', revokedAt: null, revokeReason: null, lastMessage: { status: 'suppressed', suppressReason: 'no_consent', channel: 'whatsapp', createdAt: '2026-12-11T09:00:01.000Z' } }],
  thread: {
    items: [
      { id: 'i:0000000000000000007', direction: 'in', at: '2026-12-12T10:00:00.000000Z', personId: HEAD, channel: 'whatsapp', purpose: null, status: null, suppressReason: null, digitalIdId: null, sentAt: null, body: 'شكرا، متى التوزيع؟', freeText: false },
      { id: 'o:m1', direction: 'out', at: '2026-12-11T09:00:01.000000Z', personId: HEAD, purpose: 'approval_digital_id', channel: 'whatsapp', status: 'suppressed', suppressReason: 'no_consent', digitalIdId: D1, sentAt: null, body: null, freeText: false },
      { id: 'o:m2', direction: 'out', at: '2026-12-10T09:00:01.000000Z', personId: HEAD, purpose: 'application_received', channel: 'whatsapp', status: 'delivered', suppressReason: null, digitalIdId: null, sentAt: '2026-12-10T09:00:05.000Z', body: null, freeText: false },
    ],
    nextCursor: null,
  },
  quietHoursNow: false,
  ...over,
});

let posts: Array<{ path: string; body: Record<string, unknown>; headers: Headers }>;
let answer: (path: string) => Response;
beforeEach(() => {
  posts = [];
  answer = () => new Response(JSON.stringify({ sent: { personId: HEAD, digitalIdId: 'n', message: { outboxId: 'o', status: 'queued' }, email: null } }), { status: 201 });
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
    const url = new URL(input, 'http://localhost');
    if ((init.method ?? 'GET') === 'POST') {
      posts.push({ path: url.pathname, body: JSON.parse(String(init.body)), headers: new Headers(init.headers) });
      return answer(url.pathname);
    }
    return new Response(JSON.stringify(reach()), { status: 200 });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const mount = (lang: 'en' | 'ar', ui: JSX.Element) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><I18nextProvider i18n={createI18n(lang)}>{ui}</I18nextProvider></QueryClientProvider>);

describe('consent block', () => {
  it('shows each channel and kind of message on its own: Yes, No or not recorded; WhatsApp never stands for SMS', () => {
    mount('en', <ConsentBlock reach={reach()} householdId={HH} countryId={GZ} canEdit />);
    const cell = (ch: string, pu: string) => document.querySelector(`[data-cell="${ch}:${pu}"]`)!;
    expect(cell('whatsapp', 'application_updates').textContent).toBe('Yes');
    expect(cell('whatsapp', 'digital_id').textContent).toBe('Yes');
    expect(cell('whatsapp', 'distribution_reminders').textContent).toBe('Not recorded');
    expect(cell('sms', 'digital_id').textContent).toBe('No');
    expect(cell('sms', 'application_updates').textContent).toBe('Not recorded');
    expect(screen.getByText(/Last recorded \(withdrawn by staff\)/).textContent).toContain('2026-12-12');
    expect(screen.getByText('+970 59 ••• 4412')).toBeTruthy();
    expect(screen.queryByTestId('no-consent')).toBeNull();
  });

  it('a family with no consent says so, and nothing is sent', () => {
    mount('en', <ConsentBlock reach={reach({ consent: [] })} householdId={HH} countryId={GZ} canEdit />);
    expect(screen.getByTestId('no-consent').textContent).toBe(en.reach.consent.none);
  });

  it('an email contact has its own Email column only', () => {
    const r = reach({ persons: [{ id: HEAD, nameAr: null, nameEn: 'Amal', role: 'head', deceased: false, contacts: [{ kind: 'email', key: 'e:amal@x.org', masked: 'a•••@x.org' }] }], consent: [{ personId: HEAD, contactKey: 'e:amal@x.org', channel: 'email', purpose: 'digital_id', status: 'granted', source: 'public_form', recordedAt: '2026-12-11T08:00:00.000Z' }] });
    mount('en', <ConsentBlock reach={r} householdId={HH} countryId={GZ} canEdit />);
    expect(screen.queryByRole('columnheader', { name: 'WhatsApp' })).toBeNull();
    expect(document.querySelector('[data-cell="email:digital_id"]')!.textContent).toBe('Yes');
  });
});

describe('stop emails', () => {
  const PURPOSES = ['application_updates', 'digital_id', 'assistance_notifications', 'distribution_reminders'];
  const withEmail = (status?: 'granted' | 'withdrawn') => reach({
    persons: [{ id: HEAD, nameAr: null, nameEn: 'Amal', role: 'head', deceased: false, contacts: [{ kind: 'phone', key: 'p:1', masked: '+970' }, { kind: 'email', key: 'e:amal@x.org', masked: 'a•••@x.org' }] }],
    consent: status ? PURPOSES.map((purpose) => ({ personId: HEAD, contactKey: 'e:amal@x.org', channel: 'email' as const, purpose, status, source: 'public_form', recordedAt: '2026-12-11T08:00:00.000Z' })) : [],
  });
  const ui = (r: HouseholdReach, canEdit = true) => <ConsentBlock reach={r} householdId={HH} countryId={GZ} canEdit={canEdit} />;

  it('asks for the reason, then withdraws every kind of message on that address', async () => {
    mount('en', ui(withEmail('granted')));
    fireEvent.click(screen.getByRole('button', { name: en.reach.consent.stop.button }));
    fireEvent.click(screen.getByRole('button', { name: en.reach.consent.stop.confirm }));
    expect(screen.getByRole('alert').textContent).toBe(en.reach.consent.stop.reasonRequired);
    expect(posts).toHaveLength(0);
    fireEvent.change(screen.getByLabelText(en.reach.consent.stop.reason), { target: { value: ' Asked by phone ' } });
    fireEvent.click(screen.getByRole('button', { name: en.reach.consent.stop.confirm }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]!.path).toBe(`/api/persons/${HEAD}/messaging-consent`);
    expect(posts[0]!.headers.get('x-country-id')).toBe(GZ);
    expect(posts[0]!.body).toEqual({ contact: { email: 'amal@x.org' }, status: 'withdrawn', purposes: PURPOSES, channels: ['email'], reason: 'Asked by phone' });
    await waitFor(() => expect(screen.queryByLabelText(en.reach.consent.stop.reason)).toBeNull());
  });

  it('is offered for an address with nothing recorded yet, and not once stopped or without the right to edit', () => {
    mount('ar', ui(withEmail()));
    expect(screen.getByRole('button', { name: ar.reach.consent.stop.button })).toBeTruthy();
    cleanup();
    mount('en', ui(withEmail('withdrawn')));
    expect(screen.queryByRole('button', { name: en.reach.consent.stop.button })).toBeNull();
    expect(screen.getByText(en.reach.consent.stop.stopped)).toBeTruthy();
    cleanup();
    mount('en', ui(withEmail('granted'), false));
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('a refusal says why and keeps the reason', async () => {
    answer = () => new Response(JSON.stringify({ error: 'consent_contact_not_on_person', params: {} }), { status: 422 });
    mount('en', ui(withEmail('granted')));
    fireEvent.click(screen.getByRole('button', { name: en.reach.consent.stop.button }));
    fireEvent.change(screen.getByLabelText(en.reach.consent.stop.reason), { target: { value: 'Asked' } });
    fireEvent.click(screen.getByRole('button', { name: en.reach.consent.stop.confirm }));
    expect(await screen.findByText(en.errors.consent_contact_not_on_person)).toBeTruthy();
    expect((screen.getByLabelText(en.reach.consent.stop.reason) as HTMLInputElement).value).toBe('Asked');
  });
});

describe('record agreement to emails', () => {
  const G = en.reach.consent.grant;
  const P = en.reach.consent.purposes;
  const person = (deceased = false) => ({ id: HEAD, nameAr: null, nameEn: 'Amal', role: 'head' as const, deceased, contacts: [{ kind: 'phone' as const, key: 'p:1', masked: '+970' }, { kind: 'email' as const, key: 'e:amal@x.org', masked: 'a@x.org' }] });
  const said = (purpose: 'application_updates' | 'digital_id' | 'assistance_notifications' | 'distribution_reminders', status: 'granted' | 'withdrawn') => ({ personId: HEAD, contactKey: 'e:amal@x.org', channel: 'email' as const, purpose, status, source: 'public_form', recordedAt: '2026-12-11T08:00:00.000Z' });
  const ui = (r: HouseholdReach, canEdit = true) => <ConsentBlock reach={r} householdId={HH} countryId={GZ} canEdit={canEdit} />;

  it('nothing is ticked beforehand, and only the kinds the person agreed to are saved', async () => {
    mount('en', ui(reach({ persons: [person()], consent: [said('application_updates', 'granted')] })));
    fireEvent.click(screen.getByRole('button', { name: G.button }));
    const boxes = screen.getAllByRole('checkbox') as HTMLInputElement[];
    expect(boxes).toHaveLength(3); // the fourth is already agreed
    expect(boxes.some((b) => b.checked)).toBe(false);
    expect(screen.queryByText(G.stoppedNote)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: G.confirm }));
    expect(screen.getByRole('alert').textContent).toBe(G.required);
    expect(posts).toHaveLength(0);
    fireEvent.click(screen.getByLabelText(P.distribution_reminders));
    fireEvent.click(screen.getByRole('button', { name: G.confirm }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]!.path).toBe(`/api/persons/${HEAD}/messaging-consent`);
    expect(posts[0]!.headers.get('x-country-id')).toBe(GZ);
    expect(posts[0]!.body).toEqual({ contact: { email: 'amal@x.org' }, status: 'granted', purposes: ['distribution_reminders'], channels: ['email'] });
    await waitFor(() => expect(screen.queryByRole('checkbox')).toBeNull());
  });

  it('after emails were stopped it says the person must have asked for them again', () => {
    mount('ar', ui(reach({ persons: [person()], consent: [said('application_updates', 'withdrawn'), said('digital_id', 'withdrawn'), said('assistance_notifications', 'withdrawn'), said('distribution_reminders', 'withdrawn')] })));
    fireEvent.click(screen.getByRole('button', { name: ar.reach.consent.grant.button }));
    expect(screen.getByText(ar.reach.consent.grant.stoppedNote)).toBeTruthy();
    expect(screen.getAllByRole('checkbox')).toHaveLength(4);
  });

  it('is not offered without the right to edit, for someone who died, when all is agreed, or for a phone', () => {
    const all = (['application_updates', 'digital_id', 'assistance_notifications', 'distribution_reminders'] as const).map((x) => said(x, 'granted'));
    for (const el of [ui(reach({ persons: [person()], consent: [] }), false), ui(reach({ persons: [person(true)], consent: [] })), ui(reach({ persons: [person()], consent: all })), ui(reach())]) {
      mount('en', el);
      expect(screen.queryByRole('button', { name: G.button })).toBeNull();
      cleanup();
    }
  });
});

describe('messaging block', () => {
  it('lists the thread: a reply as an incoming bubble, then the messages with their status and "Not sent: no consent"', () => {
    mount('en', <MessagingBlock reach={reach()} householdId={HH} countryId={GZ} canReply />);
    const history = screen.getByRole('list', { name: en.reach.messages.history });
    const rows = within(history).getAllByRole('listitem');
    expect(rows).toHaveLength(3);
    expect(rows[0]!.className).toContain('reach-reply');
    expect(rows[0]!.textContent).toContain('شكرا، متى التوزيع؟');
    expect(rows[0]!.textContent).toContain(en.reach.messages.reply);
    expect(rows[1]!.textContent).toContain('Approval & digital ID');
    expect(rows[1]!.textContent).toContain('Not sent: no consent');
    expect(rows[2]!.textContent).toContain('Delivered');
    expect(screen.getByText('+970 59 ••• 4412')).toBeTruthy();
  });

  it('says it in Arabic too, with no raw code', () => {
    mount('ar', <MessagingBlock reach={reach()} householdId={HH} countryId={GZ} canReply />);
    expect(screen.getByText(ar.reach.notSent.replace('{reason}', ar.reach.reason.no_consent))).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/no_consent|reach\./);
  });

  it('a reply\'s attachment opens through its presigned URL on click; a refused one says it was not kept, in Arabic too', async () => {
    const r = reach();
    r.thread.items[0] = { ...r.thread.items[0]!, media: [{ id: '41', contentType: 'image/jpeg' }, { refused: 'type', contentType: 'video/mp4' }, { refused: 'size', contentType: 'video/mp4' }] };
    const open = vi.fn();
    vi.stubGlobal('open', open);
    vi.mocked(fetch).mockImplementation(async () => new Response(JSON.stringify({ url: 'https://s3.example/inbound/7/0?sig', expiresInSeconds: 300 }), { status: 200 }));
    mount('en', <MessagingBlock reach={r} householdId={HH} countryId={GZ} canReply />);
    expect(fetch).not.toHaveBeenCalled(); // no extra call on load
    expect(screen.getByText(en.reach.messages.mediaRefused)).toBeTruthy();
    expect(screen.getByText(en.reach.messages.mediaTooLarge)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: en.reach.messages.mediaOpen }));
    await waitFor(() => expect(open).toHaveBeenCalledWith('https://s3.example/inbound/7/0?sig', '_blank', 'noopener,noreferrer'));
    const [url, init] = vi.mocked(fetch).mock.calls[0]!;
    expect(String(url)).toContain('/api/inbound-media/41/url');
    expect(new Headers((init as RequestInit).headers).get('x-country-id')).toBe(GZ);
    cleanup();
    mount('ar', <MessagingBlock reach={r} householdId={HH} countryId={GZ} canReply />);
    expect(screen.getByText(ar.reach.messages.mediaRefused)).toBeTruthy();
    expect(screen.getByText(ar.reach.messages.mediaTooLarge)).toBeTruthy();
    expect(screen.getByRole('button', { name: ar.reach.messages.mediaOpen })).toBeTruthy();
  });

  it('loads the next page of the thread from the cursor', async () => {
    const more = { items: [{ id: 'o:m3', direction: 'out', at: '2026-12-01T09:00:00.000000Z', personId: HEAD, purpose: 'application_received', channel: 'sms', status: 'sent', suppressReason: null, digitalIdId: null, sentAt: null, body: null }], nextCursor: null };
    vi.mocked(fetch).mockImplementation(async () => new Response(JSON.stringify(more), { status: 200 }));
    mount('en', <MessagingBlock reach={reach({ thread: { ...reach().thread, nextCursor: 'CUR' } })} householdId={HH} countryId={GZ} canReply />);
    fireEvent.click(screen.getByRole('button', { name: en.common.loadMore }));
    await waitFor(() => expect(within(screen.getByRole('list', { name: en.reach.messages.history })).getAllByRole('listitem')).toHaveLength(4));
    const url = String(vi.mocked(fetch).mock.calls.at(-1)![0]);
    expect(url).toContain(`/api/households/${HH}/thread?cursor=CUR`);
    expect(screen.queryByRole('button', { name: en.common.loadMore })).toBeNull();
  });
});

describe('staff reply box (free text inside 24 hours)', () => {
  const at = (iso: string) => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(iso)); };
  afterEach(() => { vi.useRealTimers(); });
  const box = () => document.querySelector('[data-reply-box]') as HTMLElement | null;

  it('sits under the latest incoming bubble while the window is open, with the hours left; Send posts the reply', async () => {
    at('2026-12-12T14:00:00Z'); // 4 h after the family wrote
    answer = () => new Response(JSON.stringify({ outboxId: 'o1', quietHoursWarning: false, segments: 1 }), { status: 201 });
    mount('en', <MessagingBlock reach={reach()} householdId={HH} countryId={GZ} canReply />);
    const rows = within(screen.getByRole('list', { name: en.reach.messages.history })).getAllByRole('listitem');
    expect(rows[0]!.contains(box())).toBe(true);
    expect(box()!.textContent).toContain(en.reach.messages.hoursLeft.replace('{hours}', '20'));
    // WhatsApp: no SMS parts shown
    expect(box()!.textContent).not.toContain('SMS parts');
    fireEvent.change(screen.getByLabelText(en.reach.messages.replyLabel), { target: { value: 'Sunday at 10' } });
    fireEvent.click(screen.getByRole('button', { name: en.reach.messages.send }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]!.path).toBe(`/api/households/${HH}/replies`);
    expect(posts[0]!.body).toEqual({ inboundId: 'i:0000000000000000007', body: 'Sunday at 10' });
    expect(posts[0]!.headers.get('x-country-id')).toBe(GZ);
    expect(posts[0]!.headers.get('Idempotency-Key')).toMatch(/^[0-9a-f-]{36}$/);
    await waitFor(() => expect(screen.getByText(en.reach.messages.sent)).toBeTruthy());
  });

  it('on SMS it counts the parts: 700 Arabic characters are 11', () => {
    at('2026-12-12T14:00:00Z');
    const r = reach();
    r.thread.items[0] = { ...r.thread.items[0]!, channel: 'sms' };
    mount('en', <MessagingBlock reach={r} householdId={HH} countryId={GZ} canReply />);
    fireEvent.change(screen.getByLabelText(en.reach.messages.replyLabel), { target: { value: 'ب'.repeat(700) } });
    expect(box()!.textContent).toContain(en.reach.messages.segments.replace('{count}', '11'));
  });

  it('someone who may only read sees the thread without the box', () => {
    at('2026-12-12T14:00:00Z');
    mount('en', <MessagingBlock reach={reach()} householdId={HH} countryId={GZ} canReply={false} />);
    expect(screen.getByText('شكرا، متى التوزيع؟')).toBeTruthy();
    expect(box()).toBeNull();
  });

  it('outside the window it shows the refusal text and no box, in Arabic too', () => {
    at('2026-12-13T10:01:00Z');
    mount('ar', <MessagingBlock reach={reach()} householdId={HH} countryId={GZ} canReply />);
    expect(box()!.textContent).toContain(ar.errors.reply_window_closed);
    expect(screen.queryByRole('button', { name: ar.reach.messages.send })).toBeNull();
  });

  it('in quiet hours a warning line shows above Send', () => {
    at('2026-12-12T14:00:00Z');
    mount('en', <MessagingBlock reach={reach({ quietHoursNow: true })} householdId={HH} countryId={GZ} canReply />);
    const warn = screen.getByText(en.reach.messages.quietWarning);
    const send = screen.getByRole('button', { name: en.reach.messages.send });
    expect(warn.compareDocumentPosition(send) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('a staff reply in the history is labelled, and one that failed at send time says why', () => {
    at('2026-12-20T10:00:00Z');
    const r = reach();
    r.thread.items.unshift({ id: 'o:r1', direction: 'out', at: '2026-12-13T10:00:00.000000Z', personId: HEAD, purpose: null, channel: 'whatsapp', status: 'failed', suppressReason: 'reply_window_closed', digitalIdId: null, sentAt: null, body: null, freeText: true });
    mount('en', <MessagingBlock reach={r} householdId={HH} countryId={GZ} canReply />);
    const row = within(screen.getByRole('list', { name: en.reach.messages.history })).getAllByRole('listitem')[0]!;
    expect(row.textContent).toContain(en.reach.messages.staffReply);
    expect(row.textContent).toContain(en.reach.notSent.replace('{reason}', en.reach.reason.reply_window_closed));
  });
});

describe('digital ID block', () => {
  const view = (r = reach(), canEdit = true, active = true) => mount('en', <DigitalIdBlock active={active} reach={r} householdId={HH} countryId={GZ} canEdit={canEdit} />);

  it('shows the holder, that it is active and that it was not sent for lack of consent', () => {
    view();
    const card = document.querySelector(`[data-holder="${HEAD}"]`) as HTMLElement;
    expect(card.textContent).toContain('Fatima Abu Hasan');
    expect(card.textContent).toContain(en.reach.id.active);
    expect(card.textContent).toContain('Not sent: no consent');
    // the spouse cannot hold one while the country does not issue spouse cards
    expect(document.querySelector(`[data-holder="${SPOUSE}"]`)).toBeNull();
  });

  it('Send again posts to the resend route for that holder with an Idempotency-Key and the country, and says it was queued', async () => {
    view();
    fireEvent.click(screen.getByRole('button', { name: en.reach.id.resend }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]!.path).toBe(`/api/households/${HH}/digital-id/resend`);
    expect(posts[0]!.body).toEqual({ holderPersonId: HEAD });
    expect(posts[0]!.headers.get('x-country-id')).toBe(GZ);
    expect(posts[0]!.headers.get('Idempotency-Key')).toMatch(/^[0-9a-f-]{36}$/);
    expect(await screen.findByText(en.reach.id.queued)).toBeTruthy();
  });

  it('Revoke & reissue posts to reissue; Revoke asks for a reason first', async () => {
    view();
    fireEvent.click(screen.getByRole('button', { name: en.reach.id.reissue }));
    await waitFor(() => expect(posts.map((p) => p.path)).toEqual([`/api/households/${HH}/digital-id/reissue`]));
    fireEvent.click(screen.getByRole('button', { name: en.reach.id.revoke }));
    fireEvent.click(screen.getByRole('button', { name: en.reach.id.revokeConfirm }));
    expect(await screen.findByText(en.reach.id.reasonRequired)).toBeTruthy();
    expect(posts).toHaveLength(1);
    fireEvent.change(screen.getByLabelText(en.reach.id.revokeReason), { target: { value: 'lost phone' } });
    fireEvent.click(screen.getByRole('button', { name: en.reach.id.revokeConfirm }));
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1]).toMatchObject({ path: `/api/households/${HH}/digital-id/revoke`, body: { holderPersonId: HEAD, reason: 'lost phone' } });
  });

  it('a refusal is said in the user\'s language with what is needed (deceased head: choose a holder)', async () => {
    const r = reach({ persons: [
      { id: HEAD, nameAr: null, nameEn: 'Old head', role: 'head', deceased: true, contacts: [] },
      { id: SPOUSE, nameAr: null, nameEn: 'Samir', role: 'spouse', deceased: false, contacts: [] },
    ], digitalIds: [], spouseCards: true });
    answer = () => new Response(JSON.stringify({ error: 'holder_needed', message: 'x', params: { householdRef: 'TP-GZ-1' } }), { status: 422 });
    view(r);
    expect(screen.getByText(en.reach.id.noHead)).toBeTruthy();
    // the deceased head cannot be picked; the living spouse can
    expect(document.querySelector(`[data-holder="${HEAD}"]`)).toBeNull();
    fireEvent.click(within(document.querySelector(`[data-holder="${SPOUSE}"]`) as HTMLElement).getByRole('button', { name: en.reach.id.issue }));
    expect(await screen.findByText(/Choose the living spouse/)).toBeTruthy();
    expect(posts[0]!.body).toEqual({ holderPersonId: SPOUSE });
  });

  it('a family that is not active gets no button to issue one, and the block says what makes it active', () => {
    view(reach({ digitalIds: [] }), true, false);
    expect(screen.getByText(en.reach.id.notActive)).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
    cleanup();
    view(reach(), true, false);
    expect(screen.queryByRole('button', { name: en.reach.id.reissue })).toBeNull();
    expect(screen.getByRole('button', { name: en.reach.id.revoke })).toBeTruthy();
  });

  it('read-only staff see the state and no buttons', () => {
    view(reach(), false);
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('send an email', () => {
  const E = en.reach.email;
  const text = (s: string) => ({ subject: s, heading: s, body: `${s} body` });
  const ready = { id: 't1', name: 'Office hours', hidden: false, texts: { en: text('Hours'), ar: text('ساعات العمل') } };
  const agreed = reach({
    persons: [
      { id: HEAD, nameAr: 'فاطمة أبو حسن', nameEn: 'Fatima Abu Hasan', role: 'head', deceased: false, contacts: [{ kind: 'email', key: 'e:f@x.org', masked: 'f•••@x.org' }] },
      { id: SPOUSE, nameAr: null, nameEn: 'Samir', role: 'spouse', deceased: false, contacts: [] },
    ],
    consent: [{ personId: HEAD, contactKey: 'e:f@x.org', channel: 'email', purpose: 'assistance_notifications', status: 'granted', source: 'staff_intake', recordedAt: '2026-12-11T08:00:00.000Z' }],
  });
  const open = async (r: HouseholdReach, templates: object[] = [ready], settings: object = { familyEmailAllowed: true, familyEmailWordingApproved: true }) => {
    const before = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn(async (input: string, init: RequestInit = {}) => {
      const path = new URL(input, 'http://localhost').pathname;
      if (path === '/api/messaging/email-templates') return new Response(JSON.stringify(templates), { status: 200 });
      if (path === '/api/countries') return new Response(JSON.stringify({ items: [{ id: GZ, code: 'GZ', nameEn: 'Gaza', nameAr: 'غزة', settings }], nextCursor: null }), { status: 200 });
      return before(input, init);
    }));
    mount('en', <MessagingBlock reach={r} householdId={HH} countryId={GZ} canReply />);
    fireEvent.click(screen.getByRole('button', { name: E.title }));
    return screen.findByRole('form', { name: E.title });
  };

  it('shows the email in the language of the family, lists only who agreed, and sends it once', async () => {
    answer = () => new Response(JSON.stringify({ outboxId: 'o', waits: 'quiet_hours' }), { status: 201 });
    const form = await open(agreed, [ready, { ...ready, id: 't2', name: 'Hidden', hidden: true }, { ...ready, id: 't3', name: 'No text', texts: null }]);
    const which = await within(form).findByLabelText(E.which);
    expect(within(which).getAllByRole('option').map((o) => o.textContent)).toEqual([E.choose, 'Office hours']);
    expect(within(within(form).getByLabelText(E.to)).getAllByRole('option').map((o) => o.textContent)).toEqual(['Fatima Abu Hasan']);
    const button = within(form).getByRole('button', { name: E.send }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    fireEvent.change(which, { target: { value: 't1' } });
    const frame = within(form).getByTitle(E.preview).getAttribute('srcdoc')!;
    expect(frame).toContain('ساعات العمل body');
    expect(frame).toContain('فاطمة');
    fireEvent.click(button);
    expect(await within(form).findByText(E.sent.quiet_hours)).toBeTruthy();
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ path: `/api/households/${HH}/emails`, body: { templateId: 't1', personId: HEAD } });
    expect(posts[0]!.headers.get('Idempotency-Key')).toMatch(/^[0-9a-f-]{36}$/);
    expect(button.disabled).toBe(true); // nothing is chosen any more: a second press sends nothing
  });

  it('says why nothing can be sent: nobody agreed, no email is ready, email is off', async () => {
    const say = async (...a: Parameters<typeof open>) => { const f = await open(...a); await waitFor(() => expect(f.querySelector('[aria-busy]')).toBeNull()); const text = f.textContent; cleanup(); return text; };
    expect(await say(reach())).toContain(E.noConsent);
    expect(await say(agreed, [])).toContain(E.none);
    expect(await say(agreed, [ready], { familyEmailAllowed: true })).toContain(en.errors.family_email_off);
  });

  it('who may only read has no button; the history names the email', () => {
    const item = { ...reach().thread.items[2]!, purpose: null, channel: 'email' as const, emailTemplate: 'Office hours' };
    mount('en', <MessagingBlock reach={reach({ thread: { items: [item], nextCursor: null } })} householdId={HH} countryId={GZ} canReply={false} />);
    expect(screen.queryByRole('button', { name: E.title })).toBeNull();
    expect(screen.getByText('Office hours')).toBeTruthy();
  });
});
