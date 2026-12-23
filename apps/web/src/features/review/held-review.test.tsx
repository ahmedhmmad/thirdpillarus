import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ar from '../../../../../packages/shared/src/i18n/ar.json';
import en from '../../../../../packages/shared/src/i18n/en.json';
import { applyDocumentLang, createI18n } from '../../i18n';
import { MoneyItems } from './MoneyItems';
import type { FlaggedEvent } from './review-model';

const ME = 'me';
const event = (over: Partial<FlaggedEvent> = {}): FlaggedEvent => ({
  id: 'e1', type: 'monthly_cash', typeOther: null, amount: '100.00', currency: 'USD', usdAmount: '100.00', fund: 'zakat', fundingSource: 'held_trust', eventDate: '2026-12-10', flags: ['needs_review'],
  createdBy: 'other', person: { id: 'p1', nameAr: 'فاطمة', nameEn: 'Fatima' }, householdRefCode: 'TP-GZ-00418', program: { id: 'g1', nameAr: 'غذاء', nameEn: 'Food' },
  reviewReasons: [], recordedBy: null, clockGap: false, heldState: 'held', ...over,
});
interface Sent { path: string; body: unknown; key: string | null }

function show(e: FlaggedEvent, perms: string[], o: { lang?: 'en' | 'ar'; answer?: () => Response } = {}) {
  const lang = o.lang ?? 'en';
  applyDocumentLang(lang);
  const sent: Sent[] = [];
  const list = { items: [e] as FlaggedEvent[] };
  vi.stubGlobal('fetch', vi.fn(async (path: string, init: RequestInit = {}) => {
    const p = new URL(path, 'http://localhost').pathname;
    if ((init.method ?? 'GET') === 'GET') return new Response(JSON.stringify(p === '/api/money/flagged' ? { items: list.items, nextCursor: null } : { items: [], nextCursor: null }), { status: 200 });
    sent.push({ path: p, body: JSON.parse(String(init.body)), key: new Headers(init.headers).get('idempotency-key') });
    const r = o.answer?.() ?? new Response('{}', { status: 200 });
    if (r.ok) list.items = [];
    return r;
  }));
  render(
    <QueryClientProvider client={new QueryClient()}>
      <I18nextProvider i18n={createI18n(lang)}><MemoryRouter><MoneyItems countryId="c1" userId={ME} perms={perms} lang={lang} /></MemoryRouter></I18nextProvider>
    </QueryClientProvider>,
  );
  return { sent, card: () => screen.findByTestId('money-flagged-item') };
}
const buttons = (card: HTMLElement) => within(card).queryAllByRole('button').map((b) => b.textContent);
const T = en.review.money.trust;
const CM = ['approve_overrides'];
const FINANCE = ['ledger_record_spend'];
afterEach(() => { cleanup(); vi.unstubAllGlobals(); applyDocumentLang('en'); });

describe('a handover paid from held zakat without internet', () => {
  it('waits for a Country Manager: they may approve, move to sadaqah or reject; Finance may only reject, and is told who approves', async () => {
    const manager = await show(event(), CM).card();
    expect(manager.textContent).toContain(T.held);
    expect(buttons(manager)).toEqual([T.approve.button, T.move_to_sadaqah.button, T.reject.button]);
    cleanup();
    const finance = await show(event(), FINANCE).card();
    expect(buttons(finance)).toEqual([T.reject.button]);
    expect(finance.textContent).toContain(T.managerNext);
    cleanup();
    const recorded = await show(event({ createdBy: ME }), FINANCE).card();
    expect(buttons(recorded)).toEqual([]);
    expect(recorded.textContent).toContain('You recorded this handover');
    expect(recorded.textContent).not.toContain(T.managerNext);
    cleanup();
    const rejected = await show(event({ heldState: 'rejected' }), FINANCE).card();
    expect(buttons(rejected)).toEqual([]);
    expect(rejected.textContent).toContain(T.managerOnlyNow);
  });

  it('after the approval waits for Finance: they may post or reject; a Country Manager may still move or reject it, not post it', async () => {
    const finance = await show(event({ heldState: 'approved' }), FINANCE).card();
    expect(finance.textContent).toContain(T.approved);
    expect(buttons(finance)).toEqual([T.post.button, T.reject.button]);
    cleanup();
    const manager = await show(event({ heldState: 'approved' }), CM).card();
    expect(manager.textContent).toContain(T.approved);
    expect(buttons(manager)).toEqual([T.move_to_sadaqah.button, T.reject.button]);
  });

  it.each(['approved', 'rejected'] as const)('shows Finance and the next Country Manager who approved it and why (%s)', async (heldState) => {
    const approvedBy = { id: 'cm', nameAr: 'سامي نور', nameEn: 'Sami Nour', reason: 'The paper list agrees' };
    const card = await show(event({ heldState, approvedBy }), FINANCE).card();
    expect(within(card).getByTestId('held-approved-by').textContent).toBe('Approved by \u2068Sami Nour\u2069. Reason: \u2068The paper list agrees\u2069');
    cleanup();
    const arabic = await show(event({ heldState, approvedBy: { ...approvedBy, nameAr: null } }), FINANCE, { lang: 'ar' }).card();
    expect(within(arabic).getByTestId('held-approved-by').textContent).toMatch(/Sami Nour.*The paper list agrees/);
    cleanup();
    const unnamed = await show(event({ heldState, approvedBy: { ...approvedBy, nameAr: null, nameEn: null } }), FINANCE).card();
    expect(within(unnamed).getByTestId('held-approved-by').textContent).toContain(en.review.money.role.country_manager);
    cleanup();
    const waiting = await show(event({ approvedBy: null }), CM).card();
    expect(within(waiting).queryByTestId('held-approved-by')).toBeNull();
  });

  it('offers nothing to the person who recorded it and no posting to the one who approved it, and says who must act', async () => {
    const own = await show(event({ createdBy: ME }), CM).card();
    expect(buttons(own)).toEqual([]);
    expect(own.textContent).toContain('You recorded this handover');
    expect(own.textContent).toContain('Another Country Manager');
    cleanup();
    const handedOver = await show(event({ heldState: 'approved', recordedBy: { id: ME, nameAr: null, nameEn: 'Me' } }), FINANCE).card();
    expect(buttons(handedOver)).toEqual([]);
    expect(handedOver.textContent).toContain('Another person with Finance access');
    cleanup();
    const approver = await show(event({ heldState: 'approved', approvedByMe: true }), [...CM, ...FINANCE]).card();
    expect(buttons(approver)).toEqual([T.move_to_sadaqah.button, T.reject.button]);
    expect(approver.textContent).toContain(T.approvedByMe);
  });

  it('puts an open collected-twice decision first: no action, only the way to that decision', async () => {
    const manager = await show(event({ flags: ['needs_review', 'duplicate'] }), CM).card();
    expect(buttons(manager)).toEqual([]);
    expect(manager.textContent).toContain(T.duplicateFirst);
    expect(within(manager).getByRole('link', { name: T.duplicateLink }).getAttribute('href')).toBe('/review?view=distributions');
    cleanup();
    const finance = await show(event({ flags: ['needs_review', 'duplicate'], heldState: 'approved' }), FINANCE).card();
    expect(buttons(finance)).toEqual([]);
    expect(finance.textContent).toContain(T.duplicateFirst);
    expect(within(finance).queryByRole('link')).toBeNull();
  });

  it.each(['en', 'ar'] as const)('says which check failed, in words, also for a code this page does not know (%s)', async (lang) => {
    const words = (lang === 'ar' ? ar : en).review.money;
    const card = await show(event({ reviewReasons: ['no_wakalah', 'brand_new_check'] as FlaggedEvent['reviewReasons'] }), CM, { lang }).card();
    const why = within(card).getByTestId('review-reasons').textContent;
    expect(why).toContain(words.reason.no_wakalah);
    expect(why).toContain(words.reason.other);
    expect(why).not.toMatch(/no_wakalah|brand_new_check/);
  });

  it.each([
    ['approve', 'held', CM], ['move_to_sadaqah', 'held', CM], ['reject', 'held', CM], ['reject', 'held', FINANCE], ['post', 'approved', FINANCE], ['reject', 'approved', FINANCE],
  ] as const)('%s (%s) asks its own question, says what will happen and sends the decision with the reason', async (decision, heldState, perms) => {
    const { sent, card } = show(event({ heldState }), [...perms]);
    fireEvent.click(within(await card()).getByRole('button', { name: T[decision].button }));
    const form = screen.getByRole('form', { name: T[decision].title });
    expect(form.textContent).toContain(decision === 'reject' && !perms.some((p) => p === 'approve_overrides') ? T.reject.helpFinance : T[decision].help);
    expect(form.textContent).not.toContain(en.review.money.reasonLabel);
    const reason = within(form).getByLabelText(T[decision].reason);
    fireEvent.click(within(form).getByRole('button', { name: T[decision].confirm }));
    expect((await within(form).findByRole('alert')).textContent).toBe(en.review.money.reasonShort);
    expect(sent).toEqual([]);
    fireEvent.change(reason, { target: { value: ' The paper list agrees ' } });
    fireEvent.click(within(form).getByRole('button', { name: T[decision].confirm }));
    await screen.findByText(en.review.money.emptyFlagged);
    expect(sent.map((s) => [s.path, s.body])).toEqual([['/api/assistance-events/e1/held-review', { decision, reason: 'The paper list agrees' }]]);
    expect(sent[0]!.key).toBeTruthy();
  });

  it('tells a Country Manager who rejects after the approval that the handover is reversed, not that somebody else decides', async () => {
    fireEvent.click(within(await show(event({ heldState: 'approved' }), CM).card()).getByRole('button', { name: T.reject.button }));
    expect(screen.getByRole('form', { name: T.reject.title }).textContent).toContain(T.reject.help);
  });

  it('keeps the reason when the server refuses, says why, and sends the same request again on the next press', async () => {
    let refuse = true;
    const { sent, card } = show(event({ heldState: 'approved' }), FINANCE, {
      answer: () => (refuse ? new Response(JSON.stringify({ error: 'insufficient_balance', message: 'English for logs' }), { status: 409 }) : new Response('{}', { status: 200 })),
    });
    fireEvent.click(within(await card()).getByRole('button', { name: T.post.button }));
    const reason = screen.getByLabelText(T.post.reason);
    fireEvent.change(reason, { target: { value: 'Checked with the paper list' } });
    fireEvent.click(screen.getByRole('button', { name: T.post.confirm }));
    expect((await screen.findByRole('alert')).textContent).toBe(en.review.money.err.heldInsufficientBalance);
    expect((reason as HTMLTextAreaElement).value).toBe('Checked with the paper list');
    refuse = false;
    fireEvent.click(screen.getByRole('button', { name: T.post.confirm }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toEqual(sent[0]);
  });

  it('a repeat logged online, with no handover waiting, is still resolved here', async () => {
    const card = await show(event({ flags: ['duplicate'], heldState: undefined }), CM).card();
    expect(buttons(card)).toEqual([en.review.money.resolve]);
  });

  it('reads right to left in Arabic with Latin digits', async () => {
    const card = await show(event(), CM, { lang: 'ar' }).card();
    expect(document.documentElement.dir).toBe('rtl');
    expect(card.textContent).toContain(ar.review.money.trust.held);
    expect(buttons(card)).toEqual([ar.review.money.trust.approve.button, ar.review.money.trust.move_to_sadaqah.button, ar.review.money.trust.reject.button]);
    expect(card.textContent).not.toMatch(/[\u0660-\u0669]/);
  });
});

describe('aid waiting for a review of its facts', () => {
  const pool = (over: Partial<FlaggedEvent>) => event({ fundingSource: 'pool', heldState: undefined, ...over });

  it.each(['held', undefined] as const)('warns that the phone clock was wrong, also when every other check passed (%s)', async (heldState) => {
    const card = await show(event({ heldState, fundingSource: heldState ? 'held_trust' : 'pool', clockGap: true, reviewReasons: [] }), CM).card();
    expect(within(card).getByTestId('review-reasons').textContent).toContain(en.review.money.reason.clock_gap);
  });

  it('says it once when the clock is also among the reasons, next to the others', async () => {
    const card = await show(pool({ clockGap: true, reviewReasons: ['clock_gap', 'recipient_marked'] }), CM).card();
    const why = within(card).getByTestId('review-reasons').textContent!;
    expect(why.split(en.review.money.reason.clock_gap)).toHaveLength(2);
    expect(why).toContain(en.review.money.reason.recipient_marked);
  });

  it.each(['en', 'ar'] as const)('zakat given to a person who was not eligible cannot be resolved: it says that it must be reversed (%s)', async (lang) => {
    const words = (lang === 'ar' ? ar : en).review.money;
    const card = await show(pool({ reviewReasons: ['not_eligible'] }), CM, { lang }).card();
    expect(buttons(card)).toEqual([]);
    expect(card.textContent).toContain(words.err.zakatNeedsEligibility);
  });

  it('the possible duplicate of that aid can still be resolved', async () => {
    const card = await show(pool({ flags: ['needs_review', 'duplicate'], reviewReasons: ['not_eligible'] }), CM).card();
    expect(buttons(card)).toEqual([`${en.review.money.resolve}: ${en.history.flag.duplicate}`]);
  });
});
