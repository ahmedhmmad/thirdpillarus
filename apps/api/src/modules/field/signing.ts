import { createPrivateKey, createPublicKey, sign, verify, type KeyObject } from 'node:crypto';
import type { PackageManifest } from '@bms/shared';

/**
 * Signing of the offline package manifest: standard Ed25519 (RFC 8032, node:crypto) over the exact bytes of `manifestBytes`.
 * The Dart verifier (Phase 3c Task 12) builds the same bytes and checks the signature against the public key; the fixed vector in
 * packages/shared/src/field-signing-vectors.json (written by signing.test.ts) is what both sides must agree on.
 */

/** The manifest without its signature, as it is signed. */
export type UnsignedManifest = Omit<PackageManifest, 'signature'>;

const PKCS8_ED25519_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

/** The private key of a base64 32-byte Ed25519 seed (FIELD_SIGNING_KEY). */
export function privateKeyFromSeed(seedBase64: string): KeyObject {
  const seed = Buffer.from(seedBase64, 'base64');
  if (seed.length !== 32) throw new Error('FIELD_SIGNING_KEY must be a base64 Ed25519 seed of 32 bytes');
  return createPrivateKey({ key: Buffer.concat([PKCS8_ED25519_PREFIX, seed]), format: 'der', type: 'pkcs8' });
}

/** The raw 32-byte public key of a seed, base64 (what the app ships to verify). */
export function publicKeyFromSeed(seedBase64: string): string {
  return createPublicKey(privateKeyFromSeed(seedBase64)).export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64');
}

/**
 * The bytes that are signed: the UTF-8 of a JSON object with the keys packageId, distributionId, generatedAt, chunkCount,
 * chunkSha256, publicKeyId in this order and no spaces. The signature itself is not part of it.
 */
export function manifestBytes(m: UnsignedManifest): Buffer {
  return Buffer.from(JSON.stringify({
    packageId: m.packageId,
    distributionId: m.distributionId,
    generatedAt: m.generatedAt,
    chunkCount: m.chunkCount,
    chunkSha256: m.chunkSha256,
    publicKeyId: m.publicKeyId,
  }), 'utf8');
}

/** The base64 Ed25519 signature of the manifest, signed with the key of the given seed. */
export function signManifest(manifest: UnsignedManifest, seedBase64: string): string {
  return sign(null, manifestBytes(manifest), privateKeyFromSeed(seedBase64)).toString('base64');
}

/** True when `signature` is the signature of the manifest under the raw base64 public key. */
export function verifyManifest(manifest: PackageManifest, publicKeyBase64: string): boolean {
  const spki = Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(publicKeyBase64, 'base64')]);
  return verify(null, manifestBytes(manifest), createPublicKey({ key: spki, format: 'der', type: 'spki' }), Buffer.from(manifest.signature, 'base64'));
}
