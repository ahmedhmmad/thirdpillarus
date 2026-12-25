import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { INTAKE_FLAGS } from '@bms/shared';
import ar from '../../../../../packages/shared/src/i18n/ar.json';
import en from '../../../../../packages/shared/src/i18n/en.json';
import { createI18n } from '../../i18n';
import { ApplicationPanel, type QueueItem } from './DecisionPanel';

const posts: string[] = [];
beforeEach(() => {
  posts.length = 0;
  vi.stubGlobal('fetch', vi.fn((input: string, init: RequestInit = {}) => {
    if (init.method === 'POST') posts.push(input);
    return Promise.resolve(new Response(JSON.stringify(input.endsWith('/duplicates') ? { items: [] } : {}), { status: init.method === 'POST' ? 201 : 200 }));
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const mount = (over: Partial<QueueItem>, lang: 'en' | 'ar' = 'en') => {
  const item = {
    id: 'r1', kind: 'application', status: 'open', household: { id: 'h1', refCode: null, status: 'pending_review', familyType: null, head: null, source: 'staff', people: 1 },
    missingDocuments: null, assignee: null, decider: null, person: null, zakat: null, assignedTo: null, createdAt: '2026-12-01T00:00:00Z', decidedAt: null, decidedBy: null, decision: null, ...over,
  } as QueueItem;
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nextProvider i18n={createI18n(lang)}><MemoryRouter><ApplicationPanel item={item} countryId="c1" mode="deny" onClose={() => undefined} /></MemoryRouter></I18nextProvider>
    </QueryClientProvider>,
  );
};

describe('a registration that came from a phone', () => {
  it.each([['en', en], ['ar', ar]] as const)('each flag is one sentence, and the files still on the phone are counted (%s)', (lang, texts) => {
    mount({ flags: [...INTAKE_FLAGS], filesWaiting: 3 }, lang);
    const lines = within(screen.getByRole('region', { name: texts.review.phone.title })).getAllByRole('listitem').map((l) => l.textContent);
    expect(lines).toEqual([...INTAKE_FLAGS.map((f) => texts.review.phone.flag[f]), texts.review.phone.filesWaiting.replace('{n}', '3')]);
    for (const l of lines) expect(l).toMatch(/\.$/);
  });

  it('blocks no decision', async () => {
    mount({ flags: ['country_locked'], filesWaiting: 1 });
    fireEvent.change(screen.getByLabelText(en.review.denyReason), { target: { value: 'criteria' } });
    fireEvent.click(screen.getByRole('button', { name: en.review.confirmDeny }));
    await waitFor(() => expect(posts).toEqual(['/api/review/r1/decision']));
  });

  it.each([[{ flags: [], filesWaiting: 0 }], [{}]])('nothing is shown when there is nothing to say', (over) => {
    mount(over);
    expect(screen.queryByText(en.review.phone.title)).toBeNull();
  });
});
