import { describe, expect, it } from 'vitest';
import { REVIEW_REASONS } from '@bms/shared';
import ar from '../../../../../packages/shared/src/i18n/ar.json';
import en from '../../../../../packages/shared/src/i18n/en.json';
import { HELD_ERRORS } from './money.errors';

/** The key of a refusal under `review.money.err`: held_review_state -> heldReviewState; the two ledger codes have their own held texts. */
const keyOf = (code: string): string => {
  const key = code.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
  return key.startsWith('held') ? key : `held${key[0]!.toUpperCase()}${key.slice(1)}`;
};

describe('held-zakat review texts', () => {
  for (const [lang, cat] of [['en', en], ['ar', ar]] as const) {
    const money = cat.review.money as unknown as { err: Record<string, string>; reason: Record<string, string> };
    for (const [code, { fields }] of Object.entries(HELD_ERRORS)) {
      it(`${lang}: ${code} says why and who can act`, () => {
        const text = money.err[keyOf(code)];
        expect(text, `review.money.err.${keyOf(code)}`).toBeTruthy();
        for (const f of fields) expect(text).toContain(`{${f}`);
      });
    }
    it(`${lang}: every reason for review and the flag refusals have a text`, () => {
      for (const reason of REVIEW_REASONS) expect(money.reason[reason], `review.money.reason.${reason}`).toBeTruthy();
      for (const key of ['heldReviewNotAvailable', 'zakatNeedsEligibility', 'heldOwnEntry']) expect(money.err[key], key).toBeTruthy();
    });
  }
});
