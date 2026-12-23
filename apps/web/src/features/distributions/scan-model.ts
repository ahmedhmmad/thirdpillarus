import { extractToken } from '@bms/shared';
import type { operations } from '../../api/schema';

/** What POST /api/distributions/:id/scan answers: the generated type of the API's response. */
export type ScanResponse = NonNullable<operations['ScanController_resolve']['responses'][200]['content']>['application/json'];
export type ScanRecipient = NonNullable<ScanResponse['recipient']>;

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

export interface CollectionArgs { id: string; recipientId: string; collectorId: string; deviceTime: string; stationReason?: string; stationId?: string }

/** The body of POST .../collections for a scanned card: the person was checked against the record on screen. */
export function toCollectionInput(a: CollectionArgs) {
  const reason = a.stationReason?.trim();
  return {
    id: a.id, recipientId: a.recipientId, method: 'scan' as const, mode: 'online' as const, deviceTime: a.deviceTime,
    collectedByPersonId: a.collectorId, identityChecked: true as const, ...(a.stationId ? { stationId: a.stationId } : {}), ...(reason ? { otherStationReason: reason } : {}),
  };
}

/** Whether a scanned value could be a token at all (typed input is trimmed; empty is never sent). */
export const tokenReady = (s: string): boolean => s.trim().length > 0;

export async function cardDigest(raw: string): Promise<string> {
  const bytes = new TextEncoder().encode(extractToken(raw));
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join('');
}
