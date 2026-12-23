import { createPublicKey, sign, verify } from 'node:crypto';
import { privateKeyFromSeed } from './signing';

interface StaffScope {
  countryId: string;
  distributionId: string;
  userId: string;
  deviceId: string;
  packageId: string;
}

const maxAge = 72 * 60 * 60 * 1000;

// All IDs come from UUID columns. The version prefix separates these signatures from manifest signatures.
function prefix(s: StaffScope): string {
  return ['field-hub-v1', s.countryId, s.distributionId, s.userId, s.deviceId, s.packageId].join('.');
}

export function issueHubToken(scope: StaffScope, issued: number, end: number, seed: string): string | undefined {
  const expires = Math.min(end, issued + maxAge);
  if (!Number.isSafeInteger(issued) || !Number.isSafeInteger(expires) || expires <= issued) return undefined;
  const body = `${prefix(scope)}.${issued}.${expires}`;
  return body + '.' + sign(null, Buffer.from(body), privateKeyFromSeed(seed)).toString('base64');
}

/**
 * The time window of a token this server signed for exactly this scope, or null. The server never compares the window with the
 * present: a handover made in time often arrives after the day is over. The sync compares it with the handover's own time.
 */
export function verifyHubToken(token: string, scope: StaffScope, publicKey: string): { issued: number; expires: number } | null {
  if (token.length > 512) return null;
  const fields = token.split('.');
  if (fields.length !== 9 || fields.slice(0, 6).join('.') !== prefix(scope)) return null;
  const issued = Number(fields[6]);
  const expires = Number(fields[7]);
  if (!Number.isSafeInteger(issued) || !Number.isSafeInteger(expires) || expires <= issued || expires - issued > maxAge) return null;
  const signature = Buffer.from(fields[8]!, 'base64');
  const raw = Buffer.from(publicKey, 'base64');
  if (raw.length !== 32 || signature.length !== 64 || signature.toString('base64') !== fields[8]) return null;
  const spki = Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), raw]);
  return verify(null, Buffer.from(fields.slice(0, 8).join('.')), createPublicKey({ key: spki, format: 'der', type: 'spki' }), signature) ? { issued, expires } : null;
}
