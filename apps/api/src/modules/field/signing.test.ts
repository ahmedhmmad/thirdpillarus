import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PackageManifestSchema } from '@bms/shared';
import { publicKeyIdFromSeed, TEST_FIELD_SIGNING_KEY } from '../../config';
import { manifestBytes, publicKeyFromSeed, signManifest, verifyManifest, type UnsignedManifest } from './signing';

const VECTORS = resolve(__dirname, '../../../../../packages/shared/src/field-signing-vectors.json');

const manifest: UnsignedManifest = {
  packageId: '11111111-1111-4111-8111-111111111111',
  distributionId: '22222222-2222-4222-8222-222222222222',
  generatedAt: '2031-01-10T08:30:00.000Z',
  chunkCount: 2,
  chunkSha256: ['a'.repeat(64), 'b'.repeat(64)],
  publicKeyId: publicKeyIdFromSeed(TEST_FIELD_SIGNING_KEY),
};

/** What Task 12's Dart verifier must reproduce: the bytes, the public key and the signature. */
const vector = () => ({
  note: 'Ed25519 (RFC 8032) over the UTF-8 bytes `signedBytes`; the seed is the NODE_ENV=test field signing key and signs nothing real.',
  seedBase64: TEST_FIELD_SIGNING_KEY,
  publicKeyBase64: publicKeyFromSeed(TEST_FIELD_SIGNING_KEY),
  manifest: { ...manifest, signature: signManifest(manifest, TEST_FIELD_SIGNING_KEY) },
  signedBytes: manifestBytes(manifest).toString('utf8'),
});

describe('manifest signing', () => {
  it('signs the unsigned manifest as JSON with fixed key order and no spaces', () => {
    expect(manifestBytes(manifest).toString('utf8')).toBe(
      `{"packageId":"${manifest.packageId}","distributionId":"${manifest.distributionId}","generatedAt":"${manifest.generatedAt}","chunkCount":2,` +
      `"chunkSha256":["${'a'.repeat(64)}","${'b'.repeat(64)}"],"publicKeyId":"${manifest.publicKeyId}"}`,
    );
  });

  it('signs deterministically, verifies, and fails when any signed field changes', () => {
    const signed = { ...manifest, signature: signManifest(manifest, TEST_FIELD_SIGNING_KEY) };
    expect(PackageManifestSchema.safeParse(signed).success).toBe(true);
    expect(signManifest(manifest, TEST_FIELD_SIGNING_KEY)).toBe(signed.signature);
    const pub = publicKeyFromSeed(TEST_FIELD_SIGNING_KEY);
    expect(verifyManifest(signed, pub)).toBe(true);
    expect(verifyManifest({ ...signed, chunkCount: 3 }, pub)).toBe(false);
    expect(verifyManifest({ ...signed, chunkSha256: [signed.chunkSha256[1]!, signed.chunkSha256[0]!] }, pub)).toBe(false);
    expect(verifyManifest({ ...signed, distributionId: '33333333-3333-4333-8333-333333333333' }, pub)).toBe(false);
    const otherKey = Buffer.alloc(32, 9).toString('base64');
    expect(verifyManifest(signed, publicKeyFromSeed(otherKey))).toBe(false);
  });

  it('matches the vector file the Dart verifier tests against', () => {
    // the file is created on the first run (and by deleting it); after that it must equal what the code produces, so it cannot drift
    if (!existsSync(VECTORS)) writeFileSync(VECTORS, `${JSON.stringify(vector(), null, 2)}\n`);
    expect(JSON.parse(readFileSync(VECTORS, 'utf8'))).toEqual(vector());
  });
});
