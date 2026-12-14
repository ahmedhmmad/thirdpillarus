import type { DistributionStatus, FundRule, RecipientStatus, RecipientUnit, ScanResultCode, TokenKind } from './schemas/distributions';

/**
 * What a phone downloads (token hashes, recipient rows, eligibility), and what the online API loads.
 * `classifyScan` is pure; the Dart port of phase 3c must pass `scan-vectors.json`.
 */
export type ScanFacts = {
  tokenHash: string;
  /** Absent when no digital id has this hash. */
  tokenKind?: TokenKind;
  tokenRevoked?: boolean;
  /** For a distribution token: the distribution it was issued for. */
  tokenDistributionId?: string;
  distribution: { id: string; status: DistributionStatus; unit: RecipientUnit };
  /** The recipient row of this token's household (or person) in this distribution, if listed. */
  recipient?: { id: string; stationId: string; status: RecipientStatus; fundRule: FundRule; eligibleForFund: boolean };
  scannedStationId?: string;
};

export type ScanResult = { result: ScanResultCode; recipientId?: string };

/** zakat_only blocks an ineligible recipient (null); the other rules never block. */
export function decideFund(rule: FundRule, eligible: boolean): 'zakat' | 'sadaqah' | null {
  if (rule === 'sadaqah_only') return 'sadaqah';
  if (eligible) return 'zakat';
  return rule === 'zakat_only' ? null : 'sadaqah';
}

/** Accepts the raw token (what a card's QR holds) or a URL whose last path segment is the token. */
export function extractToken(raw: string): string {
  const s = raw.trim();
  if (!/^https?:\/\//i.test(s)) return s;
  const path = s.replace(/^https?:\/\/[^/]*/i, '').split(/[?#]/)[0] ?? '';
  const segs = path.split('/').filter((p) => p.length > 0);
  return segs[segs.length - 1] ?? s;
}

export function classifyScan(f: ScanFacts): ScanResult {
  if (f.tokenKind === undefined) return { result: 'unknown_token' };
  if (f.tokenRevoked === true) return { result: 'revoked' };
  if (f.tokenKind === 'distribution') {
    const open = f.distribution.status === 'pending' || f.distribution.status === 'scheduled';
    if (f.tokenDistributionId !== f.distribution.id || !open) return { result: 'not_valid_for_distribution' };
  }
  const r = f.recipient;
  if (r === undefined || r.status === 'removed') return { result: 'not_on_list' };
  if (r.status === 'collected') return { result: 'already_collected', recipientId: r.id };
  if (decideFund(r.fundRule, r.eligibleForFund) === null) return { result: 'not_eligible_for_fund', recipientId: r.id };
  if (f.scannedStationId !== undefined && f.scannedStationId !== r.stationId) return { result: 'on_list_other_station', recipientId: r.id };
  return { result: 'on_list', recipientId: r.id };
}
