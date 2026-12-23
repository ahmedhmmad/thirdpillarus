import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ar from '../../../../../packages/shared/src/i18n/ar.json';
import en from '../../../../../packages/shared/src/i18n/en.json';
import { applyDocumentLang, createI18n } from '../../i18n';
import { HandoverFiles } from './HandoverFiles';
import { RecipientRow } from './RecipientRow';
import type { DistView, RecipientData, RecipientPerms } from './detail-model';

const LINK = 'https://files.test/family.jpg?sig=x';
interface Call { path: string; country: string | null; cache: string | undefined }

function stub(answer: () => Response) {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', vi.fn(async (path: string, init: RequestInit = {}) => {
    calls.push({ path: new URL(path, 'http://localhost').pathname, country: new Headers(init.headers).get('x-country-id'), cache: init.cache });
    return answer();
  }));
  const open = vi.fn();
  vi.stubGlobal('open', open);
  return { calls, open };
}
const ok = () => new Response(JSON.stringify({ url: LINK }), { status: 200 });

function wrap(ui: React.ReactNode, lang: 'en' | 'ar' = 'en') {
  applyDocumentLang(lang);
  return render(<QueryClientProvider client={new QueryClient()}><I18nextProvider i18n={createI18n(lang)}><MemoryRouter>{ui}</MemoryRouter></I18nextProvider></QueryClientProvider>);
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); applyDocumentLang('en'); });

describe('the family photo and document of a handover', () => {
  it('fetches nothing until a button is pressed, then opens the link in a new tab', async () => {
    const { calls, open } = stub(ok);
    wrap(<HandoverFiles distributionId="d1" collectionId="h1" countryId="c1" attachments={['family_photo', 'document']} />);
    expect(screen.getByRole('group', { name: en.distributions.files.group })).toBeTruthy();
    const photo = screen.getByRole('button', { name: en.distributions.files.family_photo });
    expect(screen.getByRole('button', { name: en.distributions.files.document })).toBeTruthy();
    expect(calls).toEqual([]);
    fireEvent.click(photo);
    await waitFor(() => expect(open).toHaveBeenCalledWith(LINK, '_blank', 'noopener,noreferrer'));
    expect(calls).toEqual([{ path: '/api/distributions/d1/collections/h1/files/family_photo', country: 'c1', cache: 'no-store' }]);
  });

  it('shows only what exists, and nothing at all when there is nothing to open', () => {
    stub(ok);
    const { container } = wrap(<HandoverFiles distributionId="d1" collectionId="h1" countryId="c1" attachments={['document']} />);
    expect(screen.queryByRole('button', { name: en.distributions.files.family_photo })).toBeNull();
    expect(screen.getByRole('button', { name: en.distributions.files.document })).toBeTruthy();
    cleanup();
    const none = wrap(<HandoverFiles distributionId="d1" collectionId="h1" countryId="c1" attachments={[]} />);
    expect(none.container.textContent).toBe('');
    expect(container).toBeTruthy();
  });

  it('says in place why a file did not open, and tries again on the next click', async () => {
    let first = true;
    const { open } = stub(() => { if (first) { first = false; return new Response(JSON.stringify({ error: 'collection_file_not_found', params: {} }), { status: 404 }); } return ok(); });
    wrap(<HandoverFiles distributionId="d1" collectionId="h1" countryId="c1" attachments={['document']} />);
    const button = screen.getByRole('button', { name: en.distributions.files.document });
    fireEvent.click(button);
    expect((await screen.findByRole('alert')).textContent).toBe(en.errors.collection_file_not_found);
    expect(open).not.toHaveBeenCalled();
    fireEvent.click(button);
    await waitFor(() => expect(open).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('reads right to left in Arabic', () => {
    stub(ok);
    wrap(<HandoverFiles distributionId="d1" collectionId="h1" countryId="c1" attachments={['family_photo']} />, 'ar');
    expect(document.documentElement.dir).toBe('rtl');
    expect(screen.getByRole('button', { name: ar.distributions.files.family_photo })).toBeTruthy();
  });
});

describe('a collected family on the distribution page', () => {
  const dist = { id: 'd1', status: 'closed', stations: [], items: [], unit: 'household', fundRule: 'zakat_only', fundingSource: 'pool' } as unknown as DistView;
  const row = {
    id: 'r1', householdId: 'f1', householdRef: 'H-1', personId: null, name: 'Omar', size: 4, status: 'collected', stationId: 's1', stationName: 'Gate', via: 'listed', fund: 'zakat', heldBalance: null, collectors: [], deniedReason: null,
    collection: { receivedAt: '2026-12-10T09:00:00Z', late: false, collectedByName: 'Omar', eventIds: ['e1'], id: 'h1', attachments: ['family_photo'] },
  } as RecipientData;
  const show = (perms: Partial<RecipientPerms>, r: RecipientData = row) => wrap(<RecipientRow row={r} dist={dist} countryId="c1" lang="en" tz="UTC" perms={{ collecting: false, afterMainDay: false, canReverse: false, ...perms }} onChanged={() => {}} />);

  it('offers the photo to staff with the records permission only', () => {
    const { calls } = stub(ok);
    show({ seeFiles: true });
    expect(screen.getByRole('button', { name: en.distributions.files.family_photo })).toBeTruthy();
    cleanup();
    show({ seeFiles: false });
    expect(screen.queryByRole('button', { name: en.distributions.files.family_photo })).toBeNull();
    expect(calls).toEqual([]);
  });

  it('offers nothing when the server names no attachments', () => {
    stub(ok);
    show({ seeFiles: true }, { ...row, collection: { receivedAt: '2026-12-10T09:00:00Z', late: false, collectedByName: 'Omar', eventIds: ['e1'] } });
    expect(screen.queryByRole('group', { name: en.distributions.files.group })).toBeNull();
  });
});
