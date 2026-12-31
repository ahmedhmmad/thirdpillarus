import { useQuery } from '@tanstack/react-query';
import { assessAdult, assessChild, todayUtc, WealthAnswersSchema, type Assessment, type Prices, type Tri, type ZakatSettings } from '@bms/shared';
import { api } from '../../api/client';
import { fatherSayyidOf, ownFatherSayyid, wealthPayload, type IntakeForm, type PersonForm } from './model';

interface RateRow { usdPerUnit: string }

/** What the form can see of the zakat rules. `unavailable` = this user cannot read the settings or rates (or they are still loading). */
export type ZakatInputs =
  | { status: 'unavailable' }
  | { status: 'ready'; settings: ZakatSettings | null; prices: Prices | null };

/**
 * Settings (and, once somebody has answered the zakat questions, the rates) as far as this user may read them. Any failure,
 * such as a 403 for a role without zakat or rates access, leaves the badge neutral rather than guessing.
 */
export function useZakatInputs(countryId: string, currency: string, wantPrices: boolean): ZakatInputs {
  const settingsQ = useQuery({
    queryKey: ['zakat-settings', countryId],
    queryFn: () => api<{ current: (ZakatSettings & { priceSource: 'global' | 'local' }) | null }>(`/api/zakat/settings?countryId=${countryId}`),
    retry: false,
    staleTime: 5 * 60_000,
  });
  const s = settingsQ.data?.current ?? null;
  const date = todayUtc();
  const headers = { 'x-country-id': countryId };
  const useRate = (code: string, enabled: boolean) =>
    useQuery({
      queryKey: ['zakat-rate', code, date, s?.priceSource === 'local' ? countryId : 'global'],
      enabled: enabled && wantPrices,
      retry: false,
      staleTime: 5 * 60_000,
      queryFn: () => api<RateRow | null>(`/api/rates/for?currency=${code}&date=${date}${s?.priceSource === 'local' ? `&countryId=${countryId}` : ''}`, { headers }),
    });
  const gold = useRate('XAU', s?.thresholdMetal === 'gold');
  const silver = useRate('XAG', s?.thresholdMetal === 'silver');
  const fx = useRate(currency, Boolean(s) && currency !== 'USD');

  if (!settingsQ.isSuccess) return { status: 'unavailable' };
  if (!s) return { status: 'ready', settings: null, prices: null };
  if (!wantPrices) return { status: 'unavailable' };
  const needed = [s.thresholdMetal === 'gold' ? gold : silver, ...(currency !== 'USD' ? [fx] : [])];
  if (needed.some((q) => q.isError || q.isPending)) return { status: 'unavailable' };
  const metal = (s.thresholdMetal === 'gold' ? gold : silver).data;
  const usd = currency === 'USD' ? { usdPerUnit: '1' } : fx.data;
  const settings: ZakatSettings = {
    goldNisabGrams: s.goldNisabGrams, silverNisabGrams: s.silverNisabGrams, thresholdMetal: s.thresholdMetal,
    banuHashimMayReceive: s.banuHashimMayReceive, childRule: s.childRule,
  };
  if (!metal || !usd) return { status: 'ready', settings, prices: null };
  return {
    status: 'ready',
    settings,
    prices: { goldUsdPerGram: s.thresholdMetal === 'gold' ? metal.usdPerUnit : '0', silverUsdPerGram: s.thresholdMetal === 'silver' ? metal.usdPerUnit : '0', usdPerUnit: usd.usdPerUnit },
  };
}

export type Badge = { kind: 'neutral' } | { kind: 'result'; outcome: Assessment['outcome']; closeToNisab: boolean; reason: string | null };

const review = (reason: string): Badge => ({ kind: 'result', outcome: 'needs_review', closeToNisab: false, reason });
const tri = (v: '' | Tri): Tri => (v === '' ? 'unsure' : v);

function toBadge(a: Assessment): Badge {
  return { kind: 'result', outcome: a.outcome, closeToNisab: a.closeToNisab, reason: a.reasons.find((r) => r !== 'follows_guardian') ?? null };
}

/** Answers as the engine reads them; `incomplete` when anything the engine needs was left unanswered or malformed. */
function answersOf(p: PersonForm, isChild: boolean, currency: string, sayyid: '' | Tri) {
  const w = wealthPayload(p, currency);
  const parsed = w ? WealthAnswersSchema.safeParse(w) : null;
  const wealthBad = Boolean(w) && !parsed?.success;
  // A child with no recorded wealth counts as having none; an adult must answer.
  const incomplete = p.muslim === '' || sayyid === '' || wealthBad || (!isChild && p.hasWealth === '') || (p.hasWealth === 'yes' && (p.wealth.monthlyIncome.trim() === '' || p.wealth.cash.trim() === ''));
  return { incomplete, answers: { muslim: tri(p.muslim), sayyid: tri(sayyid), wealth: parsed?.success ? parsed.data : null } };
}

/**
 * The live per-person preview. It is only ever a preview: anything unsure, incomplete, or missing settings or rates is
 * `needs_review`, never `eligible`, and a user who cannot read the rules sees a neutral "assessed after submit".
 */
export function adultBadge(p: PersonForm, inputs: ZakatInputs, currency: string): { badge: Badge; assessment: Assessment | null } {
  if (inputs.status === 'unavailable') return { badge: { kind: 'neutral' }, assessment: null };
  const { incomplete, answers } = answersOf(p, false, currency, p.sayyid);
  if (inputs.settings && inputs.prices && incomplete) return { badge: review('incomplete'), assessment: null };
  try {
    const a = assessAdult(answers, inputs.settings, inputs.prices);
    if (incomplete && a.outcome === 'eligible') return { badge: review('incomplete'), assessment: null };
    return { badge: toBadge(a), assessment: a };
  } catch {
    return { badge: review('incomplete'), assessment: null };
  }
}

export function childBadge(p: PersonForm, f: IntakeForm, guardian: Assessment | null, inputs: ZakatInputs, currency: string): Badge {
  if (inputs.status === 'unavailable') return { kind: 'neutral' };
  // Another child in a parents' home follows their own father, on the form or as described there; the preview never borrows the applicant's answer.
  const caretaker = f.familyType === 'kin' || f.familyType === 'nonkin';
  const other = p.kind === 'other' && !caretaker;
  const father = other ? ownFatherSayyid(f, p) || 'unsure' : fatherSayyidOf(f);
  const { incomplete, answers } = answersOf(p, true, currency, father);
  if (inputs.settings && inputs.prices && incomplete) return review('incomplete');
  try {
    const a = assessChild(answers, guardian, tri(father), !caretaker && !other, inputs.settings, inputs.prices);
    return incomplete && a.outcome === 'eligible' ? review('incomplete') : toBadge(a);
  } catch {
    return review('incomplete');
  }
}
