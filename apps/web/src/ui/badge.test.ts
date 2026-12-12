import { describe, expect, it } from 'vitest';
import { householdTone, reviewTone, zakatTone } from './Badge';

describe('badge tones', () => {
  it('maps household statuses', () => {
    expect(householdTone('pending_review')).toBe('warn');
    expect(householdTone('waiting_list')).toBe('warn');
    expect(householdTone('active')).toBe('info');
    expect(householdTone('active_imported')).toBe('info');
    expect(householdTone('denied')).toBe('danger');
    expect(householdTone('draft')).toBe('neutral');
    expect(householdTone('inactive')).toBe('neutral');
    expect(householdTone('weird')).toBe('neutral');
  });
  it('maps zakat outcomes, expired eligibility is a warning', () => {
    expect(zakatTone('eligible')).toBe('solid');
    expect(zakatTone('eligible', true)).toBe('warn');
    expect(zakatTone('needs_review')).toBe('warn');
    expect(zakatTone('not_eligible_nisab')).toBe('danger');
    expect(zakatTone('not_eligible_non_muslim')).toBe('danger');
    expect(zakatTone(undefined)).toBe('neutral');
  });
  it('maps review outcomes, unknown is neutral', () => {
    expect(reviewTone('approve')).toBe('solid');
    expect(reviewTone('approved')).toBe('solid');
    expect(reviewTone('waiting_list')).toBe('warn');
    expect(reviewTone('deny')).toBe('danger');
    expect(reviewTone('denied')).toBe('danger');
    expect(reviewTone('weird')).toBe('neutral');
  });
});
