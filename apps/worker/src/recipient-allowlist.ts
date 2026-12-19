/**
 * A recipient allowlist for environments that must never message the public (staging). Set MESSAGING_ALLOWED_RECIPIENTS to a
 * comma-separated list of E.164 numbers: every family or test message to any other number is suppressed `recipient_not_allowed`
 * before Twilio is called, in live mode as in fake mode. Unset or empty: no allowlist (production).
 */
const E164 = /^\+[1-9]\d{6,14}$/;

export function parseAllowedRecipients(raw: string | undefined): ReadonlySet<string> | null {
  const list = (raw ?? '').split(',').map((s) => s.trim()).filter((s) => s !== '');
  if (list.length === 0) return null;
  const bad = list.filter((s) => !E164.test(s));
  // A typo must not silently become "nobody allowed" or, worse, be ignored: refuse to start.
  if (bad.length > 0) throw new Error(`MESSAGING_ALLOWED_RECIPIENTS has entries that are not E.164 numbers (${bad.length} of ${list.length})`);
  return new Set(list);
}

/** The number a message goes to, without a channel prefix such as `whatsapp:`. */
export const recipientNumber = (address: string): string => address.replace(/^[a-z]+:/i, '').trim();

/**
 * Live only when asked for AND bounded: an allowlist (staging), or MESSAGING_ALL_RECIPIENTS=yes said on purpose (production).
 * Live without either is refused, so a staging switch to live can never reach the public.
 */
export function senderMode(twilioMode: string | undefined, allowed: ReadonlySet<string> | null, allRecipients: string | undefined): 'live' | 'fake' | 'refused' {
  if (twilioMode !== 'live') return 'fake';
  return allowed || allRecipients === 'yes' ? 'live' : 'refused';
}
