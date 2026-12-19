import { redactSecrets } from '@bms/messaging';

/** Secret values currently in play (Twilio, Turnstile). Anything logged is scrubbed of them, whatever the caller meant to log. */
const knownSecrets: string[] = [];
const MAX_KNOWN = 24;

/** Called by code that handles secrets, before it can fail: the newest values are kept, the oldest forgotten. */
export function registerLogSecrets(values: Array<string | null | undefined>): void {
  for (const v of values) {
    if (!v || knownSecrets.includes(v)) continue;
    knownSecrets.push(v);
    if (knownSecrets.length > MAX_KNOWN) knownSecrets.shift();
  }
}

/** One JSON line with an `event` key, like the worker's logs. Never put names, ref codes or report data in `fields`. */
export function logWarn(event: string, fields: Record<string, string | number | boolean> = {}): void {
  const line = JSON.stringify({ level: 'warn', event, ...fields });
  console.warn(knownSecrets.length > 0 ? redactSecrets(line, knownSecrets) : line);
}

/** Scrubs registered secrets from text that is about to be cut or embedded (cut first and half a secret could survive). */
export function redactForLog(text: string): string {
  return knownSecrets.length > 0 ? redactSecrets(text, knownSecrets) : text;
}
