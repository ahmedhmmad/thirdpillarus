import { describe, expect, it } from 'vitest';
import { ApiError } from '../../api/client';
import { createI18n } from '../../i18n';
import {
  distributionChoices, emptyForm, localEquivalent, logErrorText, missingRequired, newIdempotencyKey, perUsd, toCollectionBody, toPayload, usdEquivalent, validateForm, zakatOptionState,
  type HouseholdDistribution, type LogForm,
} from './log-model';

const P = '11111111-1111-4111-8111-111111111111';
const C = '22222222-2222-4222-8222-222222222222';
const G = '33333333-3333-4333-8333-333333333333';
const form = (over: Partial<LogForm> = {}): LogForm => ({
  ...emptyForm('ILS', '2026-12-12'), personId: P, collectedByPersonId: C, programId: G, type: 'food_parcel', method: 'cash', amount: '500.00', ...over,
});

describe('toPayload', () => {
  it('turns Arabic digits and the Arabic decimal separator into the API amount (JOD has 3 decimals)', () => {
    expect(toPayload(form({ amount: '٥٠٠٫٥٠٠', currency: 'JOD' })).money).toEqual({ amount: '500.500', currency: 'JOD' });
  });
  it('sends only the fields that apply, trimmed; pool funding in 3a', () => {
    const p = toPayload(form({ reference: '  PAL-PAY 88213 ', notes: '', typeOther: 'ignored', item: 'x', quantity: '2' }));
    expect(p).toEqual({
      personId: P, collectedByPersonId: C, programId: G, type: 'food_parcel', method: 'cash', money: { amount: '500.00', currency: 'ILS' },
      fund: 'sadaqah', fundingSource: 'pool', eventDate: '2026-12-12', reference: 'PAL-PAY 88213',
    });
    const other = toPayload(form({ type: 'other', typeOther: ' Glasses ', method: 'in_kind', item: ' Blankets ', quantity: '٣' }));
    expect(other).toMatchObject({ typeOther: 'Glasses', item: 'Blankets', quantity: 3 });
    expect(toPayload(form({ duplicateReason: ' second parcel ', proofDocumentId: 'd' }))).toMatchObject({ duplicateReason: 'second parcel', proofDocumentId: 'd' });
  });
});

describe('validateForm', () => {
  it('refuses 12.3456 JOD with a field error that names the decimals, not a rounded amount', () => {
    const errors = validateForm(form({ amount: '12.3456', currency: 'JOD' }));
    expect(errors.amount).toEqual({ key: 'assistance.err.amountDecimals', vars: { currency: 'JOD', digits: '3' } });
  });
  it('requires a positive amount, and the mockup required fields', () => {
    expect(validateForm(form({ amount: '0' })).amount?.key).toBe('assistance.err.amountPositive');
    expect(validateForm(form({ amount: 'abc' })).amount?.key).toBe('assistance.err.amountInvalid');
    const e = validateForm(form({ type: '', method: '', eventDate: '', amount: '' }));
    expect(Object.keys(e).sort()).toEqual(['amount', 'eventDate', 'method', 'type']);
    expect(e.type?.key).toBe('assistance.err.required');
    expect(validateForm(form({ type: 'other' })).typeOther?.key).toBe('assistance.err.required');
    const kind = validateForm(form({ method: 'in_kind' }));
    expect(Object.keys(kind).sort()).toEqual(['item', 'quantity']);
    expect(validateForm(form())).toEqual({});
  });
  it('lists the missing required fields in form order for the summary line', () => {
    expect(missingRequired(form({ type: '', method: '', eventDate: '' }))).toEqual(['type', 'eventDate', 'method']);
  });
});

describe('zakatOptionState', () => {
  const en = createI18n('en');
  it('disables Zakat with the mockup note when the person is not eligible on the date', () => {
    const s = zakatOptionState({ zakat: 'not_eligible', rate: null, duplicate: null, blocking: [] });
    expect(s.disabled).toBe(true);
    expect(en.t(s.note!)).toBe('This aid is for someone who is not zakat-eligible, so only Sadaqah can be used. The fund follows the person the aid is for, not the guardian who collects it.');
  });
  it('leaves Zakat open when eligible or not yet checked', () => {
    expect(zakatOptionState({ zakat: 'ok', rate: null, duplicate: null, blocking: [] })).toEqual({ disabled: false, note: null });
    expect(zakatOptionState(undefined)).toEqual({ disabled: false, note: null });
  });
});

describe('idempotency key', () => {
  it('is a fresh uuid each time it is made', () => {
    const a = newIdempotencyKey();
    expect(a).toMatch(/^[0-9a-f-]{36}$/);
    expect(newIdempotencyKey()).not.toBe(a);
  });
});

describe('USD equivalent', () => {
  it('rounds half to even to cents from the confirmed rate, and shows the local units per USD', () => {
    expect(usdEquivalent('555.00', 'ILS', '0.2702702703')).toBe('150.00');
    expect(usdEquivalent('٥٥٥', 'ILS', '0.2702702703')).toBe('150.00');
    expect(usdEquivalent('12.3456', 'JOD', '1.41')).toBeNull();
    expect(perUsd('0.2702702703')).toBe('3.70');
    expect(perUsd('1.41')).toBe('0.71');
  });
});

describe('logErrorText', () => {
  const en = createI18n('en');
  const ar = createI18n('ar');
  const text = (i18n: ReturnType<typeof createI18n>, lang: 'en' | 'ar', e: unknown) => {
    const r = logErrorText(e, lang);
    return i18n.t(r.key, r.vars);
  };
  it('gives every refusal code this screen can receive its own text in both languages, never the API message', () => {
    const codes: Array<[number, string]> = [
      [422, 'future_date'], [422, 'person_household'], [422, 'program_country'], [422, 'not_enrolled'], [422, 'not_eligible'], [422, 'no_wakalah'],
      [422, 'wakalah_scope'], [422, 'proof_document'], [409, 'possible_duplicate'], [409, 'insufficient_balance'], [409, 'account_closed'],
      [403, 'forbidden_fund'], [404, 'person_not_found'], [422, 'idempotency_key_reused'], [400, 'idempotency_key_required'], [0, 'upload_failed'],
      [0, 'no_proof_document_type'],
    ];
    const seen = new Set<string>();
    for (const [status, error] of codes) {
      const r = logErrorText(new ApiError(status, { error, message: 'English for logs' }), 'en');
      expect(r.key, error).toMatch(/^assistance\.err\./);
      expect(en.t(r.key)).not.toBe(r.key);
      expect(ar.t(r.key)).not.toBe(r.key);
      expect(en.t(r.key, r.vars)).not.toMatch(/English for logs|\{/);
      seen.add(r.key);
    }
    expect(seen.size).toBe(codes.length);
  });
  it('says what is needed: enrollment, eligibility on the date, or reaching the server', () => {
    expect(text(en, 'en', new ApiError(422, { error: 'not_enrolled' }))).toMatch(/not enrolled in this program/);
    expect(text(en, 'en', new ApiError(422, { error: 'not_eligible' }))).toMatch(/Sadaqah/);
    expect(text(en, 'en', new TypeError('Failed to fetch'))).toMatch(/will not be saved twice/);
    expect(text(ar, 'ar', new ApiError(500, { error: 'internal_error' }))).not.toBe('assistance.err.unknown');
  });
  it('too-large amounts and quantities (client and API 422) have their own text', () => {
    expect(validateForm(form({ amount: '100000000000.01', currency: 'USD' })).amount?.key).toBe('assistance.err.amountTooLarge');
    expect(validateForm(form({ amount: '100000000000.00', currency: 'USD' })).amount).toBeUndefined();
    expect(validateForm(form({ method: 'in_kind', item: 'x', quantity: '100001' })).quantity?.key).toBe('assistance.err.quantityTooLarge');
    const big = new ApiError(422, { error: 'validation_failed', issues: [{ path: ['money', 'amount'], message: 'amount_too_large: x' }] });
    expect(text(en, 'en', big)).toMatch(/larger than the system accepts/);
    expect(text(ar, 'ar', big)).not.toMatch(/assistance\.err/);
    const q = new ApiError(422, { error: 'validation_failed', issues: [{ path: ['quantity'], message: 'quantity_too_large: x' }] });
    expect(logErrorText(q, 'en').key).toBe('assistance.err.quantityTooLarge');
    // the country turned US dollars off
    const usd = new ApiError(422, { error: 'usd_not_allowed', params: { countryName: 'Egypt', currency: 'EGP' } });
    expect(text(en, 'en', usd)).toMatch(/turned off in Egypt.*in EGP/);
    expect(text(ar, 'ar', usd)).toMatch(/EGP/);
    // held zakat that handovers waiting in Needs review already gave to the family
    expect(logErrorText(new ApiError(409, { error: 'held_handovers_waiting', params: { count: 2 } }), 'en')).toEqual({ key: 'ledger.err.heldHandoversWaiting', vars: { action: 'spend', count: '2' } });
  });
  it('a missing proof document type says to ask an administrator', () => {
    expect(text(en, 'en', new ApiError(0, { error: 'no_proof_document_type' }))).toMatch(/administrator/);
  });
  it('maps a validation refusal of the amount to the amount text', () => {
    const e = new ApiError(422, { error: 'validation_failed', issues: [{ path: ['money', 'amount'], message: 'too many decimals' }] });
    expect(logErrorText(e, 'en').key).toBe('assistance.err.validation');
  });
});

describe('localEquivalent', () => {
  it('converts USD to the local currency at the confirmed rate, half to even, in the currency digits', () => {
    // 0.27027027 USD per ILS is 3.70 ILS per USD: 500.00 USD = 1850.00 ILS
    expect(localEquivalent('500.00', 'ILS', '0.2702702703')).toBe('1850.00');
    expect(localEquivalent('٥٠٠٫٠٠', 'ILS', '0.25')).toBe('2000.00');
    expect(localEquivalent('10.00', 'JOD', '1.41')).toBe('7.092');
    expect(localEquivalent('abc', 'ILS', '0.27')).toBeNull();
    expect(localEquivalent('10.00', 'ILS', '0')).toBeNull();
  });
});

const D = (over: Partial<HouseholdDistribution> & { recipientStatus?: string; recipientPerson?: string | null } = {}): HouseholdDistribution => {
  const { recipientStatus = 'waiting', recipientPerson = null, ...rest } = over;
  return {
    id: 'd1', refCode: 'DST-GZ-0031', title: 'Winter food parcels', status: 'scheduled', date: '2026-12-12', lateUntil: null, programId: G, programNameAr: 'برنامج', programNameEn: 'Program',
    currency: 'ILS', unit: 'household', fundRule: 'zakat_and_sadaqah', recipient: { id: 'r1', personId: recipientPerson, status: recipientStatus }, items: [], ...rest,
  };
};

describe('distributionChoices', () => {
  const person = { id: P };
  const today = '2026-12-12';
  it('offers a scheduled distribution where the household is still waiting', () => {
    expect(distributionChoices(person, [D()], today).map((d) => d.id)).toEqual(['d1']);
  });
  it('leaves out one the household already collected from, one that is closed or not started, and one past its late-collection date', () => {
    const list = [
      D({ id: 'got', recipientStatus: 'collected' }),
      D({ id: 'closed', status: 'closed' }),
      D({ id: 'pending', status: 'pending' }),
      D({ id: 'future', date: '2026-12-20' }),
      D({ id: 'late-ok', date: '2026-12-01', lateUntil: '2026-12-15' }),
      D({ id: 'late-over', date: '2026-12-01', lateUntil: '2026-12-10' }),
      D({ id: 'denied', recipientStatus: 'denied' }),
    ];
    expect(distributionChoices(person, list, today).map((d) => d.id)).toEqual(['late-ok']);
  });
  it('a per-person distribution is offered only for the person it is for', () => {
    const list = [D({ id: 'kid', unit: 'person', recipientPerson: C }), D({ id: 'me', unit: 'person', recipientPerson: P })];
    expect(distributionChoices(person, list, today).map((d) => d.id)).toEqual(['me']);
  });
});

describe('toCollectionBody', () => {
  it('sends the manual, online collection with the confirmed identity and one id per form', () => {
    const b = toCollectionBody({ id: 'k1', recipientId: 'r1', collectedByPersonId: C, now: new Date('2026-12-12T10:00:00Z') });
    expect(b).toEqual({ id: 'k1', recipientId: 'r1', method: 'manual', mode: 'online', deviceTime: '2026-12-12T10:00:00.000Z', collectedByPersonId: C, identityChecked: true });
  });
});
