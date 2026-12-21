import { describe, expect, it } from 'vitest';
import { decisionKey, decisionPrefix, documentKey, documentPrefix, reminderKey, reminderPrefix } from './keys';

const A = '11111111-1111-1111-1111-111111111111';
const B = '11111111-1111-1111-1111-11111111111b';
const R = '22222222-2222-2222-2222-222222222222';
const starts = (key: string, prefix: string) => key.startsWith(prefix);

describe('versioned idempotency keys (call 2)', () => {
  it('have the exact formats', () => {
    expect(decisionKey(A, 2, 'not_approved')).toBe(`decision:${A}:2:not_approved`);
    expect(reminderKey(A, 3, R, '2026-12-24')).toBe(`remind:${A}:v3:${R}:2026-12-24`);
    expect(documentKey(A, 1)).toBe(`doc:${A}:1:additional_document`);
  });

  it('each prefix matches its own keys and no other', () => {
    const keys = [
      decisionKey(A, 1, 'not_approved'), decisionKey(A, 2, 'waiting_list'), decisionKey(B, 1, 'not_approved'),
      reminderKey(A, 1, R, '2026-12-24'), reminderKey(A, 2, R, '2026-12-25'), reminderKey(B, 1, R, '2026-12-24'),
      documentKey(A, 1), documentKey(A, 2), documentKey(B, 1),
    ];
    const hits = (prefix: string) => keys.filter((k) => starts(k, prefix));
    expect(hits(decisionPrefix(A))).toEqual([decisionKey(A, 1, 'not_approved'), decisionKey(A, 2, 'waiting_list')]);
    expect(hits(reminderPrefix(A))).toEqual([reminderKey(A, 1, R, '2026-12-24'), reminderKey(A, 2, R, '2026-12-25')]);
    expect(hits(documentPrefix(A))).toEqual([documentKey(A, 1), documentKey(A, 2)]);
    // an id that is a prefix of another id does not match it
    expect(starts(decisionKey(`${A}0`, 1, 'not_approved'), decisionPrefix(A))).toBe(false);
  });
});
