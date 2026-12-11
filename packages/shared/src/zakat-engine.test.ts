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
    const r = assessAdult(a('1.00'), { ...s, thresholdMetal: 'silver', silverNisabGrams: '0.5' }, { ...p, silverUsdPerGram: '0.01' });
    expect(r.nisabUsdMinor).toBe(0n); // 0.005 USD -> 0.5 cents -> half-even to 0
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
  it('assesses own status with a non-related caretaker', () => {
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
    expect(assessChild(a('0'), null, 'no', true, s, p).outcome).toBe('needs_review');
  });
});
