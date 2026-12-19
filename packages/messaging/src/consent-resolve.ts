import type { Channel, ConsentPurpose, ConsentStatus } from '@bms/shared';

/** One row of messaging_consents. `id` is the bigint identity (pg returns it as text). */
export interface ConsentEvent {
  id: number | string;
  personId: string;
  /** `p:<phone_number_id>` or `e:<lowercased email>`, as in the current_messaging_consent view. */
  contactKey: string;
  status: ConsentStatus;
  purposes: ConsentPurpose[];
  channels: Channel[];
  recordedAt: Date;
}

/**
 * What is in force for one (person, contact point, channel, purpose): the newest event whose sets contain that tuple
 * decides (newest = greatest recordedAt, then id). Each tuple stands alone, so a later grant for one purpose never
 * cancels another purpose's grant, and withdrawing one channel leaves the others. Same rule as the database view.
 */
export function resolveConsent(
  events: ConsentEvent[],
  t: { personId: string; contactKey: string; channel: Channel; purpose: ConsentPurpose },
): 'granted' | 'withdrawn' | 'none' {
  let best: ConsentEvent | undefined;
  for (const e of events) {
    if (e.personId !== t.personId || e.contactKey !== t.contactKey) continue;
    if (!e.channels.includes(t.channel) || !e.purposes.includes(t.purpose)) continue;
    if (!best || isNewer(e, best)) best = e;
  }
  return best ? best.status : 'none';
}

function isNewer(a: ConsentEvent, b: ConsentEvent): boolean {
  const d = a.recordedAt.getTime() - b.recordedAt.getTime();
  return d !== 0 ? d > 0 : BigInt(a.id) > BigInt(b.id);
}
