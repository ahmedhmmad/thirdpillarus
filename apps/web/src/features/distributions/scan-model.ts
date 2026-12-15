import type { AidKind, ScanResultCode } from '@bms/shared';

/** What POST /api/distributions/:id/scan answers (the API's ScanResponse). */
export interface ScanRecipient {
  id: string;
  householdRef: string | null;
  displayName: string;
  size: number;
  stationName: string | null;
  status: string | null;
  fund: 'zakat' | 'sadaqah' | null;
  /** `note` is a code: beneficiary, guardian or head_of_household. */
  mayReceive: { name: string; note: string }[];
  items: { kind: AidKind; amount: string; item?: string; quantity?: number }[];
  photoDocumentId?: string;
  collector?: { id: string; name: string };
}
export interface ScanResponse {
  result: ScanResultCode;
  recipient?: ScanRecipient;
  previous?: { at: string; stationName: string; staffName: string };
}

export type ScanStep = 'match' | 'notlisted' | 'dup' | 'blocked' | 'revoked' | 'invalid';

/** The card each scan result opens. */
export function stepFor(response: ScanResponse): ScanStep {
  switch (response.result) {
    case 'on_list':
    case 'on_list_other_station': return 'match';
    case 'not_on_list': return 'notlisted';
    case 'already_collected': return 'dup';
    case 'not_eligible_for_fund': return 'blocked';
    case 'revoked': return 'revoked';
    case 'not_valid_for_distribution':
    case 'unknown_token': return 'invalid';
  }
}

/** One id per confirm attempt: the screen keeps it across retries, so a repeat can never record twice. */
export const newCollectionId = (): string => crypto.randomUUID();

export interface CollectionArgs { id: string; recipientId: string; collectorId: string; deviceTime: string; stationReason?: string }

/** The body of POST .../collections for a scanned card: the person was checked against the record on screen. */
export function toCollectionInput(a: CollectionArgs) {
  const reason = a.stationReason?.trim();
  return {
    id: a.id, recipientId: a.recipientId, method: 'scan' as const, mode: 'online' as const, deviceTime: a.deviceTime,
    collectedByPersonId: a.collectorId, identityChecked: true as const, ...(reason ? { otherStationReason: reason } : {}),
  };
}

/** Whether a scanned value could be a token at all (typed input is trimmed; empty is never sent). */
export const tokenReady = (s: string): boolean => s.trim().length > 0;
