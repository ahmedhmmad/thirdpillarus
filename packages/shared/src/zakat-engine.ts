import { Money, toUsdMinor } from './money';
import type { Tri, WealthAnswers } from './schemas/families';
import type { ZakatOutcome } from './schemas/zakat';

export type ZakatSettings = {
  goldNisabGrams: string;
  silverNisabGrams: string;
  thresholdMetal: 'gold' | 'silver';
  banuHashimMayReceive: boolean;
  childRule: 'follow_guardian' | 'own_wealth_only';
};
export type Prices = { goldUsdPerGram: string; silverUsdPerGram: string; usdPerUnit: string };
export type Answers = { muslim: Tri; sayyid: Tri; wealth: WealthAnswers | null };
export type Assessment = {
  outcome: ZakatOutcome;
  reasons: string[];
  netWealthUsdMinor: bigint | null;
  nisabUsdMinor: bigint | null;
  closeToNisab: boolean;
};

const DEC_RE = /^(\d+)(?:\.(\d+))?$/;

function parseDec(s: string): { int: bigint; scale: number } {
  const m = DEC_RE.exec(s);
  if (!m) throw new Error(`Invalid decimal: ${JSON.stringify(s)}`);
  const frac = m[2] ?? '';
  return { int: BigInt(m[1]! + frac), scale: frac.length };
}

/** grams x USD/gram in USD cents, rounded half to even. */
export function nisabUsdMinor(grams: string, usdPerGram: string): bigint {
  const g = parseDec(grams);
  const p = parseDec(usdPerGram);
  const product = g.int * p.int; // scale g.scale + p.scale, in USD
  const shift = g.scale + p.scale - 2;
  if (shift <= 0) return product * 10n ** BigInt(-shift);
  const divisor = 10n ** BigInt(shift);
  let q = product / divisor;
  const twice = (product % divisor) * 2n;
  if (twice > divisor || (twice === divisor && q % 2n === 1n)) q += 1n;
  return q;
}

const ZERO_WEALTH: WealthAnswers = { currency: 'USD', monthlyIncome: '0', cash: '0', gold: '0', silver: '0', otherAssets: '0', owedToThem: '0', debts: '0' };

function review(reason: string): Assessment {
  return { outcome: 'needs_review', reasons: [reason], netWealthUsdMinor: null, nisabUsdMinor: null, closeToNisab: false };
}

function netUsdMinor(w: WealthAnswers, usdPerUnit: string): bigint {
  const m = (v: string) => Money.parse(v, w.currency).minor;
  const net = m(w.cash) + m(w.gold) + m(w.silver) + m(w.otherAssets) + m(w.owedToThem) - m(w.debts);
  return toUsdMinor(Money.fromMinor(net, w.currency), usdPerUnit);
}

function nisabFor(s: ZakatSettings, p: Prices): bigint {
  return s.thresholdMetal === 'gold' ? nisabUsdMinor(s.goldNisabGrams, p.goldUsdPerGram) : nisabUsdMinor(s.silverNisabGrams, p.silverUsdPerGram);
}

export function assessAdult(a: Answers, s: ZakatSettings | null, p: Prices | null): Assessment {
  if (!s) return review('no_settings');
  if (!p) return review('no_rate');
  if (a.muslim === 'no') return { ...review('non_muslim'), outcome: 'not_eligible_non_muslim' };
  if (a.sayyid === 'yes' && !s.banuHashimMayReceive) {
    // The figures stay beside the decision: a child of this person's follows the wealth, not the lineage (assessChild).
    const known = a.wealth !== null && nisabFor(s, p) > 0n;
    return {
      ...review('banu_hashim'), outcome: 'not_eligible_banu_hashim',
      netWealthUsdMinor: known ? netUsdMinor(a.wealth!, p.usdPerUnit) : null, nisabUsdMinor: known ? nisabFor(s, p) : null,
    };
  }
  const unsure = a.muslim === 'unsure' || a.sayyid === 'unsure';
  if (unsure || !a.wealth) return review(unsure ? 'unsure_answer' : 'wealth_missing');
  const nisab = nisabFor(s, p);
  if (nisab <= 0n) return review('no_rate');
  const net = netUsdMinor(a.wealth, p.usdPerUnit);
  if (net >= nisab) return { outcome: 'not_eligible_nisab', reasons: ['above_nisab'], netWealthUsdMinor: net, nisabUsdMinor: nisab, closeToNisab: false };
  return { outcome: 'eligible', reasons: ['below_nisab'], netWealthUsdMinor: net, nisabUsdMinor: nisab, closeToNisab: net * 10n >= nisab * 8n };
}

/**
 * `parent` is the standing of the father or mother the child lives with; `livesWithParent` is false for a child in a caretaker's home
 * (related or not), who has a status of their own. The settings key `follow_guardian` keeps its first name: it means this rule.
 */
export function assessChild(
  own: Answers,
  parent: Assessment | null,
  fatherSayyid: Tri,
  livesWithParent: boolean,
  s: ZakatSettings | null,
  p: Prices | null,
): Assessment {
  if (!s) return review('no_settings');
  if (!p) return review('no_rate');
  const nisab = nisabFor(s, p);
  if (nisab <= 0n) return review('no_rate');
  if (own.wealth) {
    const net = netUsdMinor(own.wealth, p.usdPerUnit);
    if (net >= nisab) return { outcome: 'not_eligible_nisab', reasons: ['own_wealth_above_nisab'], netWealthUsdMinor: net, nisabUsdMinor: nisab, closeToNisab: false };
  }
  if (own.muslim === 'no') return { ...review('non_muslim'), outcome: 'not_eligible_non_muslim' };
  if (fatherSayyid === 'yes' && !s.banuHashimMayReceive) return { ...review('banu_hashim'), outcome: 'not_eligible_banu_hashim' };
  if (fatherSayyid === 'unsure' || own.muslim === 'unsure') return review('unsure_answer');
  if (s.childRule === 'follow_guardian' && livesWithParent) {
    if (!parent) return review('guardian_missing');
    // Only the parent's wealth decision passes on; religion and lineage are personal.
    if (parent.outcome === 'eligible' || parent.outcome === 'not_eligible_nisab') return { ...parent, reasons: ['follows_guardian'] };
    if (parent.outcome === 'needs_review') return { ...parent, reasons: ['follows_guardian', ...parent.reasons] };
    // A Sayyid mother: her lineage does not reach the child (it follows the father), her wealth does.
    if (parent.outcome === 'not_eligible_banu_hashim' && parent.netWealthUsdMinor !== null) {
      const net = parent.netWealthUsdMinor;
      const above = net >= nisab;
      return { outcome: above ? 'not_eligible_nisab' : 'eligible', reasons: ['follows_guardian'], netWealthUsdMinor: net, nisabUsdMinor: nisab, closeToNisab: !above && net * 10n >= nisab * 8n };
    }
    return review('guardian_wealth_unknown');
  }
  // A child with no recorded wealth of their own counts as having none.
  return assessAdult({ ...own, sayyid: fatherSayyid, wealth: own.wealth ?? ZERO_WEALTH }, s, p);
}
