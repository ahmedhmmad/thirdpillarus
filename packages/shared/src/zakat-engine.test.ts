import { describe, expect, it } from 'vitest';
import { assessAdult, assessChild, type Answers, type Prices, type ZakatSettings } from './zakat-engine';

const s: ZakatSettings = { goldNisabGrams: '87.48', silverNisabGrams: '612.36', thresholdMetal: 'gold', banuHashimMayReceive: false, childRule: 'follow_guardian' };
const p: Prices = { goldUsdPerGram: '100.00', silverUsdPerGram: '1.00', usdPerUnit: '0.2702702703' };
const w = (cash: string, over: Record<string, string> = {}) => ({ currency: 'ILS' as const, monthlyIncome: '0', cash, gold: '0', silver: '0', otherAssets: '0', owedToThem: '0', debts: '0', ...over });
const a = (cash: string, over: Partial<Answers> = {}): Answers => ({ muslim: 'yes', sayyid: 'no', wealth: w(cash), ...over });

describe('assessAdult', () => {
  it('computes nisab and an eligible, close-to-nisab result', () => {
    const r = assessAdult(a('30000.00'), s, p);
    expect(r).toMatchObject({ outcome: 'eligible', nisabUsdMinor: 874800n, netWealthUsdMinor: 810811n, closeToNisab: true });
  });
  it('is not eligible at or above nisab', () => {
    expect(assessAdult(a('33000.00'), s, p).outcome).toBe('not_eligible_nisab');
  });
  it('is not close when well below nisab', () => {
    expect(assessAdult(a('1000.00'), s, p).closeToNisab).toBe(false);
  });
  it('uses silver as threshold metal and half-even rounding', () => {
    const r = assessAdult(a('1.00'), { ...s, thresholdMetal: 'silver', silverNisabGrams: '2.5' }, { ...p, silverUsdPerGram: '0.01' });
    expect(r.nisabUsdMinor).toBe(2n); // 2.5 cents -> half-even 2
    const r2 = assessAdult(a('1.00'), { ...s, thresholdMetal: 'silver', silverNisabGrams: '1.5' }, { ...p, silverUsdPerGram: '0.01' });
    expect(r2.nisabUsdMinor).toBe(2n); // 1.5 cents -> 2
  });
  it('nets owed minus debts and ignores income', () => {
    const r = assessAdult({ muslim: 'yes', sayyid: 'no', wealth: w('100.00', { owedToThem: '50.00', debts: '30.00', gold: '10.00', silver: '5.00', otherAssets: '5.00', monthlyIncome: '99999.00' }) }, s, { ...p, usdPerUnit: '1' });
    expect(r.netWealthUsdMinor).toBe(14000n);
  });
  it('needs review without settings or prices', () => {
    expect(assessAdult(a('1.00'), null, p)).toMatchObject({ outcome: 'needs_review', reasons: ['no_settings'], netWealthUsdMinor: null, nisabUsdMinor: null });
    expect(assessAdult(a('1.00'), s, null)).toMatchObject({ outcome: 'needs_review', reasons: ['no_rate'] });
  });
  it('rejects non-Muslims before anything else', () => {
    expect(assessAdult(a('1.00', { muslim: 'no', sayyid: 'yes' }), s, p).outcome).toBe('not_eligible_non_muslim');
  });
  it('applies the Banu Hashim rule only when configured', () => {
    expect(assessAdult(a('1.00', { sayyid: 'yes' }), s, p).outcome).toBe('not_eligible_banu_hashim');
    expect(assessAdult(a('1.00', { sayyid: 'yes' }), { ...s, banuHashimMayReceive: true }, p).outcome).toBe('eligible');
  });
  it('needs review on unsure answers or missing wealth, never eligible', () => {
    expect(assessAdult(a('1.00', { muslim: 'unsure' }), s, p).outcome).toBe('needs_review');
    expect(assessAdult(a('1.00', { sayyid: 'unsure' }), s, p).outcome).toBe('needs_review');
    expect(assessAdult({ muslim: 'yes', sayyid: 'no', wealth: null }, s, p).outcome).toBe('needs_review');
  });
});

describe('assessChild', () => {
  const mother = assessAdult(a('1000.00'), s, p);
  it('follows an eligible related guardian', () => {
    const r = assessChild(a('0'), mother, 'no', true, s, p);
    expect(r.outcome).toBe('eligible');
    expect(r.reasons).toContain('follows_guardian');
  });
  it('applies Banu Hashim via father lineage', () => {
    expect(assessChild(a('0'), mother, 'yes', true, s, p).outcome).toBe('not_eligible_banu_hashim');
  });
  it('needs review when father lineage is unsure', () => {
    expect(assessChild(a('0'), mother, 'unsure', true, s, p).outcome).toBe('needs_review');
  });
  it('assesses own status with a caretaker, related or not', () => {
    expect(assessChild(a('0'), assessAdult(a('99999.00'), s, p), 'no', false, s, p).outcome).toBe('eligible');
  });
  it('uses own wealth only when configured', () => {
    const rich = assessAdult(a('99999.00'), s, p);
    expect(assessChild(a('0'), rich, 'no', true, { ...s, childRule: 'own_wealth_only' }, p).outcome).toBe('eligible');
    expect(assessChild(a('0'), rich, 'no', true, s, p).outcome).toBe('not_eligible_nisab');
  });
  it('own inherited wealth above nisab is not eligible', () => {
    const r = assessChild({ muslim: 'yes', sayyid: 'no', wealth: w('0', { gold: '33000.00' }) }, mother, 'no', true, s, p);
    expect(r.outcome).toBe('not_eligible_nisab');
  });
  it('needs review without settings, or without guardian when following', () => {
    expect(assessChild(a('0'), mother, 'no', true, null, p).reasons).toEqual(['no_settings']);
    expect(assessChild(a('0'), null, 'no', true, s, p)).toMatchObject({ outcome: 'needs_review', reasons: ['guardian_missing'] });
  });
});

describe('assessChild fixes', () => {
  it('passes on only the guardian wealth decision', () => {
    const nonMuslim = assessAdult(a('1.00', { muslim: 'no' }), s, p);
    expect(assessChild(a('0'), nonMuslim, 'no', true, s, p)).toMatchObject({ outcome: 'needs_review', reasons: ['guardian_wealth_unknown'] });
    const sayyid = assessAdult(a('0', { sayyid: 'yes', wealth: null }), s, p); // her wealth was never recorded
    expect(assessChild(a('0'), sayyid, 'no', true, s, p)).toMatchObject({ outcome: 'needs_review', reasons: ['guardian_wealth_unknown'] });
    const rich = assessAdult(a('33000.00'), s, p);
    expect(assessChild(a('0'), rich, 'no', true, s, p)).toMatchObject({ outcome: 'not_eligible_nisab', reasons: ['follows_guardian'], nisabUsdMinor: 874800n });
    const review = assessAdult(a('1.00', { muslim: 'unsure' }), s, p);
    expect(assessChild(a('0'), review, 'no', true, s, p)).toMatchObject({ outcome: 'needs_review', reasons: ['follows_guardian', 'unsure_answer'] });
  });
  it('treats null child wealth as zero', () => {
    const own: Answers = { muslim: 'yes', sayyid: 'no', wealth: null };
    expect(assessChild(own, null, 'no', false, s, p).outcome).toBe('eligible');
    expect(assessChild(own, null, 'no', true, { ...s, childRule: 'own_wealth_only' }, p).outcome).toBe('eligible');
  });
});

describe('boundaries', () => {
  const usd = (cash: string, debts = '0'): Answers => ({ muslim: 'yes', sayyid: 'no', wealth: { ...w(cash, { debts }), currency: 'USD' } });
  const one: Prices = { ...p, usdPerUnit: '1' };
  it('net == nisab is not eligible', () => expect(assessAdult(usd('8748.00'), s, one).outcome).toBe('not_eligible_nisab'));
  it('80% boundary', () => {
    expect(assessAdult(usd('6998.40'), s, one).closeToNisab).toBe(true);
    expect(assessAdult(usd('6998.39'), s, one).closeToNisab).toBe(false);
  });
  it('debts above assets is eligible, not close', () => {
    expect(assessAdult(usd('10.00', '50.00'), s, one)).toMatchObject({ outcome: 'eligible', netWealthUsdMinor: -4000n, closeToNisab: false });
  });
  it('zero nisab needs review', () => {
    expect(assessAdult(a('1.00'), s, { ...p, goldUsdPerGram: '0' })).toMatchObject({ outcome: 'needs_review', reasons: ['no_rate'] });
    expect(assessChild(a('1.00'), null, 'no', false, { ...s, goldNisabGrams: '0' }, p).reasons).toEqual(['no_rate']);
  });
});

describe('a parent who is Banu Hashim', () => {
  const hashimi = (cash: string) => assessAdult({ ...a(cash), sayyid: 'yes' }, s, { ...p, usdPerUnit: '1' });
  it('keeps the wealth figures beside the decision, when the wealth is known', () => {
    expect(hashimi('100.00')).toMatchObject({ outcome: 'not_eligible_banu_hashim', reasons: ['banu_hashim'], netWealthUsdMinor: 10000n, nisabUsdMinor: 874800n });
    expect(assessAdult({ muslim: 'yes', sayyid: 'yes', wealth: null }, s, p)).toMatchObject({ outcome: 'not_eligible_banu_hashim', netWealthUsdMinor: null });
  });
  it('a mother\'s lineage does not affect the child: only her wealth passes on', () => {
    expect(assessChild(a('0'), hashimi('100.00'), 'no', true, s, p)).toMatchObject({ outcome: 'eligible', reasons: ['follows_guardian'] });
    expect(assessChild(a('0'), hashimi('99999.00'), 'no', true, s, p)).toMatchObject({ outcome: 'not_eligible_nisab', reasons: ['follows_guardian'] });
  });
});
