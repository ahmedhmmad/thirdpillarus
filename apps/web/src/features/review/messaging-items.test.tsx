import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import en from '../../../../../packages/shared/src/i18n/en.json';
import { createI18n } from '../../i18n';
import { MessagingItems, type MessagingReviewItem } from './MessagingItems';

const R = en.review.messaging;
const item = (over: Partial<MessagingReviewItem> & Pick<MessagingReviewItem, 'kind'>): MessagingReviewItem => ({ key: 'k', action: 'open_messages', actionAllowed: true, params: {}, ...over });

const ALL: MessagingReviewItem[] = [
  item({ kind: 'template_not_approved', key: 'invitation/ar', action: 'open_messaging_settings', params: { purpose: 'invitation', language: 'ar', state: 'rejected' } }),
  item({ kind: 'sender_missing', key: 'whatsapp', action: 'open_messaging_settings', params: { channel: 'whatsapp', sender: 'XE1', state: 'removed' } }),
  item({ kind: 'awaiting_investigation', key: 'm1', action: 'open_messages', params: { channel: 'sms', purpose: 'invitation', recipient: 'invitation', reason: 'ambiguous_candidates' } }),
  item({ kind: 'consent_exception', key: 'relative_number', action: 'open_consent_followup', params: { exceptionKind: 'relative_number', count: 2 } }),
  item({ kind: 'budget_warning', key: '2026-12', action: 'open_country_settings', params: { usedUsd: 8.5, budgetUsd: 10, percent: 85, exhausted: false } }),
];

function setup(items: MessagingReviewItem[], moreMessages = false) {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ items, moreMessages }), { status: 200 })));
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={qc}><I18nextProvider i18n={createI18n('en')}><MemoryRouter><MessagingItems countryId="c1" perms={['messages']} /></MemoryRouter></I18nextProvider></QueryClientProvider>);
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('Needs review: Messaging', () => {
  it('each new kind appears with its action link', async () => {
    setup(ALL);
    const cards = await screen.findAllByTestId('messaging-review-item');
    expect(cards.map((c) => c.getAttribute('data-kind'))).toEqual(ALL.map((i) => i.kind));
    const href = (kind: string) => within(cards.find((c) => c.getAttribute('data-kind') === kind)!).getByRole('link').getAttribute('href');
    expect(href('template_not_approved')).toBe('/settings/messaging');
    expect(href('sender_missing')).toBe('/settings/messaging');
    expect(href('awaiting_investigation')).toBe('/messages?tab=attention');
    expect(href('consent_exception')).toBe('/consent-exceptions');
    expect(href('budget_warning')).toBe('/countries');
    expect(cards[0]!.textContent).toContain('Invitation to apply');
    expect(cards[0]!.textContent).toContain('rejected');
    expect(cards[4]!.textContent).toContain('$8.5 of the $10');
    expect(cards[3]!.textContent).toContain('2 to decide');
  });

  it('an item the user cannot act on says who can instead of showing a dead link', async () => {
    setup([{ ...ALL[0]!, actionAllowed: false }, { ...ALL[4]!, actionAllowed: false, params: { ...ALL[4]!.params, exhausted: true, percent: 100 } }]);
    const cards = await screen.findAllByTestId('messaging-review-item');
    expect(within(cards[0]!).queryByRole('link')).toBeNull();
    expect(cards[0]!.textContent).toContain(R.askAdmin.open_messaging_settings);
    expect(cards[1]!.textContent).toContain(R.askAdmin.open_country_settings);
    expect(cards[1]!.textContent).toContain('is used up');
  });

  it('says so when nothing is wrong, and when more messages wait than are listed', async () => {
    setup([]);
    expect(await screen.findByText(R.empty)).toBeTruthy();
    cleanup();
    setup(ALL, true);
    expect(await screen.findByText(R.moreMessages)).toBeTruthy();
  });
});
