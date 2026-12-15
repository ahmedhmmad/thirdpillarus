import { describe, expect, it } from 'vitest';
import {
  blockReason, EMPTY_FORM, fundNote, newIdempotencyKey, rowFundBadge, toCreatePayload, toUpdatePayload, totalMinor, listStatus, type DistributionForm,
} from './distribution-model';

const base: DistributionForm = {
  ...EMPTY_FORM('EGP'), programId: 'p1', title: 'Winter parcels', disclaimerEn: 'Bring your card.', disclaimerAr: 'أحضر بطاقتك.', date: '2026-12-20', locationId: 'l1', kinds: ['cash'], amounts: { cash: '150' },
};

describe('toCreatePayload', () => {
  it('turns Arabic digits into Latin and keeps two decimals', () => {
    const p = toCreatePayload({ ...base, amounts: { cash: '٤٥٫٠٠' } });
    expect(p.items).toEqual([{ kind: 'cash', money: { amount: '45.00', currency: 'EGP' } }]);
  });
  it('makes one item per selected kind, in the mockup order, with the description for other aid', () => {
    const p = toCreatePayload({ ...base, kinds: ['blankets', 'cash', 'other_aid'], amounts: { cash: '100', blankets: '٢٠', other_aid: '5' }, otherAid: ' tents ' });
    expect(p.items.map((i) => i.kind)).toEqual(['cash', 'blankets', 'other_aid']);
    expect(p.items[1]!.money.amount).toBe('20');
    expect(p.items[2]).toMatchObject({ item: 'tents' });
  });
  it('sends held_trust only with Zakat only', () => {
    expect(toCreatePayload({ ...base, fundRule: 'zakat_only', heldTrust: true }).fundingSource).toBe('held_trust');
    expect(toCreatePayload({ ...base, fundRule: 'zakat_and_sadaqah', heldTrust: true }).fundingSource).toBe('pool');
  });
  it('sends the chosen unit and, for held trust only, the assigned staff', () => {
    expect(toCreatePayload({ ...base, unit: 'person' }).unit).toBe('person');
    expect(toCreatePayload({ ...base, fundRule: 'zakat_only', heldTrust: true, staffIds: ['u1', 'u2'] }).staffIds).toEqual(['u1', 'u2']);
    expect(toCreatePayload({ ...base, staffIds: ['u1'] })).not.toHaveProperty('staffIds');
  });
  it('leaves out an empty late date and times', () => {
    const p = toCreatePayload(base);
    expect(p).not.toHaveProperty('lateUntil');
    expect(p).not.toHaveProperty('startTime');
  });
});

describe('toUpdatePayload', () => {
  it('sends items only when asked', () => {
    expect(toUpdatePayload(base, false)).not.toHaveProperty('items');
    expect(toUpdatePayload(base, true).items).toHaveLength(1);
  });
});

describe('fund rule', () => {
  it('words the note by rule and unit', () => {
    expect(fundNote('zakat_only', 'household')).toBe('distributions.fundNote.zakat_only.household');
    expect(fundNote('sadaqah_only', 'person')).toBe('distributions.fundNote.sadaqah_only.person');
  });
  it('Zakat only blocks a family that is not eligible; Zakat and Sadaqah pays them from Sadaqah', () => {
    expect(rowFundBadge({ zakat: 'not_eligible_nisab' }, 'zakat_only')).toBe('blocked');
    expect(rowFundBadge({ zakat: 'not_eligible_nisab' }, 'zakat_and_sadaqah')).toBe('sadaqah');
    expect(rowFundBadge({ zakat: 'not_eligible_nisab' }, 'sadaqah_only')).toBeNull();
    expect(rowFundBadge({ zakat: 'eligible' }, 'zakat_only')).toBeNull();
  });
  it('a family whose zakat status is not confirmed cannot be added under Zakat only', () => {
    expect(rowFundBadge({ zakat: null }, 'zakat_only')).toBe('unconfirmed');
    expect(rowFundBadge({ zakat: 'needs_review' }, 'zakat_and_sadaqah')).toBeNull();
  });
});

describe('blockReason', () => {
  it('asks for what is missing, in the mockup order', () => {
    expect(blockReason({ ...base, programId: '' }, 0)?.key).toBe('noProgram');
    expect(blockReason({ ...base, title: ' ' }, 0)?.key).toBe('noTitle');
    expect(blockReason({ ...base, date: '' }, 0)?.key).toBe('noDate');
    expect(blockReason({ ...base, locationId: '' }, 0)?.key).toBe('noLocation');
    expect(blockReason({ ...base, amounts: { cash: '' } }, 0)?.key).toBe('noAmount');
  });
  it('Scheduled with zero families is blocked with the status in the text; Pending is not', () => {
    expect(blockReason({ ...base, status: 'scheduled' }, 0)).toEqual({ key: 'noFamilies', vars: { status: 'scheduled' } });
    expect(blockReason({ ...base, status: 'pending' }, 0)).toBeNull();
    expect(blockReason({ ...base, status: 'scheduled' }, 2)).toBeNull();
  });
  it('needs both disclaimers, and no family the fund rule does not allow', () => {
    expect(blockReason({ ...base, disclaimerAr: '' }, 0)?.key).toBe('noDisclaimer');
    expect(blockReason(base, 1, 2)).toEqual({ key: 'ineligibleFamilies', vars: { count: '2' } });
  });
  it('held trust without assigned staff is blocked', () => {
    expect(blockReason({ ...base, fundRule: 'zakat_only', heldTrust: true }, 0)?.key).toBe('noStaff');
    expect(blockReason({ ...base, fundRule: 'zakat_only', heldTrust: true, staffIds: ['u1'] }, 0)).toBeNull();
  });
  it('a late date before the day is refused', () => {
    expect(blockReason({ ...base, lateUntil: '2026-12-01' }, 0)?.key).toBe('lateBeforeDate');
  });
});

describe('totals and status', () => {
  it('multiplies the summed item amounts by the families', () => {
    expect(totalMinor({ ...base, kinds: ['cash', 'blankets'], amounts: { cash: '100', blankets: '20.50' } }, 3)).toBe(36150n);
    expect(totalMinor({ ...base, amounts: { cash: '' } }, 3)).toBeNull();
  });
  it('live is its own status, cancelled and closed stay as stored', () => {
    expect(listStatus({ status: 'scheduled', live: true })).toBe('live');
    expect(listStatus({ status: 'scheduled', live: false })).toBe('scheduled');
    expect(listStatus({ status: 'closed', live: false })).toBe('closed');
  });
  it('makes a new key each time', () => {
    expect(newIdempotencyKey()).not.toBe(newIdempotencyKey());
  });
});
