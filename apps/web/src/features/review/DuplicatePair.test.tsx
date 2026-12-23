import { cleanup, render, screen, within } from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import { afterEach, describe, expect, it } from 'vitest';
import ar from '../../../../../packages/shared/src/i18n/ar.json';
import en from '../../../../../packages/shared/src/i18n/en.json';
import { applyDocumentLang, createI18n } from '../../i18n';
import { DuplicatePair } from './DuplicatePair';
import type { CollectionDetailData, DuplicatePairData } from './review-model';

const coll = (o: Partial<CollectionDetailData>): CollectionDetailData => ({
  id: 'c', receivedAt: '2026-12-10T09:00:00Z', late: false, duplicate: false, reversed: false, overrideReason: null,
  station: { id: 's', name: 'Gate 1' }, staff: { id: 'u', name: 'Sara' }, collectedBy: { personId: 'p', nameAr: null, nameEn: 'Omar' },
  items: [{ eventId: 'e1', type: 'cash', method: 'cash', amount: '100.00', currency: 'ILS', fund: 'zakat', status: 'recorded', item: null, quantity: null }], ...o,
});
const pair = (first: Partial<CollectionDetailData>, second: Partial<CollectionDetailData>) => ({
  distribution: { id: 'd', ref: 'DST-1', title: 'T', status: 'closed' }, household: { id: 'h', ref: 'H-1', headNameAr: null, headNameEn: 'Family' },
  first: coll(first), second: coll(second), decision: null,
}) as DuplicatePairData;

function show(p: DuplicatePairData, lang: 'en' | 'ar' = 'en', seeFiles = true) {
  applyDocumentLang(lang);
  return render(<I18nextProvider i18n={createI18n(lang)}><DuplicatePair pair={p} countryId="c1" seeFiles={seeFiles} tz="UTC" lang={lang} /></I18nextProvider>);
}
afterEach(() => { cleanup(); applyDocumentLang('en'); });

describe('the two handovers with their receipts', () => {
  const p = pair(
    { mode: 'online', receipt: 'signature', files: { signature: 'https://files.test/sig.png' } },
    { mode: 'offline', receipt: 'thumbprint', clockGap: true, files: { thumbprint: 'https://files.test/thumb.jpg' } },
  );
  it('shows each handover\'s mode and receipt, and the signature or photo when present', () => {
    show(p);
    const first = within(screen.getByTestId('handover-first'));
    const second = within(screen.getByTestId('handover-second'));
    expect(first.getByText(en.review.distributions.pair.modeValue.online)).toBeTruthy();
    expect(first.getByText(en.review.distributions.pair.receiptValue.signature)).toBeTruthy();
    expect(first.getByRole('img', { name: en.review.distributions.pair.signatureAlt }).getAttribute('src')).toBe('https://files.test/sig.png');
    expect(second.getByText(en.review.distributions.pair.modeValue.offline)).toBeTruthy();
    expect(second.getByText(en.review.distributions.pair.receiptValue.thumbprint)).toBeTruthy();
    expect(second.getByRole('img', { name: en.review.distributions.pair.thumbprintAlt })).toBeTruthy();
  });
  it('notes "Phone clock was off" on the handover that has a clock gap only', () => {
    show(p);
    expect(within(screen.getByTestId('handover-second')).getByText('Phone clock was off')).toBeTruthy();
    expect(within(screen.getByTestId('handover-first')).queryByText('Phone clock was off')).toBeNull();
  });
  it('shows a paper receipt with no image, and no image when none was uploaded', () => {
    show(pair({ mode: 'online', receipt: 'paper', files: {} }, { mode: 'online', receipt: 'signature', files: {} }));
    expect(screen.getByText(en.review.distributions.pair.receiptValue.paper)).toBeTruthy();
    expect(screen.queryAllByRole('img')).toHaveLength(0);
  });
  it('offers the photo and document of the handover that has them, only to staff with the records permission', () => {
    const withFiles = pair({ files: { attachments: ['document'] } }, { files: { attachments: ['family_photo'] } });
    show(withFiles);
    expect(within(screen.getByTestId('handover-first')).getByRole('button', { name: en.distributions.files.document })).toBeTruthy();
    expect(within(screen.getByTestId('handover-first')).queryByRole('button', { name: en.distributions.files.family_photo })).toBeNull();
    expect(within(screen.getByTestId('handover-second')).getByRole('button', { name: en.distributions.files.family_photo })).toBeTruthy();
    cleanup();
    show(withFiles, 'en', false);
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });
  it('reads right to left in Arabic with Latin digits', () => {
    const { container } = show(p, 'ar');
    expect(document.documentElement.dir).toBe('rtl');
    expect(screen.getByText(ar.review.distributions.pair.receiptValue.thumbprint)).toBeTruthy();
    expect(screen.getByText(ar.review.distributions.pair.clockGapBadge)).toBeTruthy();
    expect(container.textContent).not.toMatch(/[\u0660-\u0669]/);
  });
});
