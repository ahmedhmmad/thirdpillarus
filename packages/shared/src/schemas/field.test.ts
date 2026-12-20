import { describe, expect, it } from 'vitest';
import {
  ChangesSchema, CollectionInputSchema, DeviceRegisterSchema, ExchangeSchema, FieldConfigSchema, FilePresignSchema, PackageChunkSchema,
  PackageManifestSchema, SyncBatchSchema, SyncResultSchema,
} from '../index';

const id = '11111111-1111-4111-8111-111111111111';
const hex = 'a'.repeat(64);
const collection = { id, recipientId: id, method: 'scan', mode: 'offline', deviceTime: '2026-12-20T10:00:00Z', collectedByPersonId: id, identityChecked: true, deviceId: id };
const item = { type: 'collection', distributionId: id, collection };

describe('field schemas', () => {
  it('registers a device', () => {
    const d = { deviceId: id, platform: 'android', model: 'Pixel 7', osVersion: '14', appVersion: '1.2.3' };
    expect(DeviceRegisterSchema.safeParse(d).success).toBe(true);
    expect(DeviceRegisterSchema.safeParse({ ...d, appVersion: '1.2' }).success).toBe(false);
    expect(DeviceRegisterSchema.safeParse({ ...d, platform: 'windows' }).success).toBe(false);
  });
  it('exchange: web by default, field needs a device id', () => {
    expect(ExchangeSchema.parse({ idToken: 'x' }).client).toBe('web');
    const bad = ExchangeSchema.safeParse({ idToken: 'x', client: 'field' });
    expect(bad.success).toBe(false);
    if (!bad.success) expect(bad.error.issues[0]!.path).toEqual(['deviceId']);
    expect(ExchangeSchema.safeParse({ idToken: 'x', client: 'field', deviceId: id }).success).toBe(true);
  });
  it('an offline collection needs a device id, with the error at deviceId', () => {
    const noDevice: Partial<typeof collection> = { ...collection };
    delete noDevice.deviceId;
    const r = CollectionInputSchema.safeParse(noDevice);
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.issues[0]!.path).toEqual(['deviceId']);
    expect(CollectionInputSchema.safeParse(collection).success).toBe(true);
    expect(CollectionInputSchema.safeParse({ ...noDevice, mode: 'online' }).success).toBe(true);
  });
  it('collection files: up to five different kinds, each at most 2 MB', () => {
    const f = { kind: 'signature', sha256: hex, size: 2_097_152 };
    expect(CollectionInputSchema.safeParse({ ...collection, receipt: 'signature', files: [f] }).success).toBe(true);
    expect(CollectionInputSchema.safeParse({ ...collection, files: [{ ...f, size: 2_097_153 }] }).success).toBe(false);
    const files = ['signature','signature_strokes','thumbprint','family_photo','document'].map(kind => ({ ...f, kind }));
    expect(CollectionInputSchema.safeParse({ ...collection, files }).success).toBe(true);
    expect(CollectionInputSchema.safeParse({ ...collection, files: [...files, f] }).success).toBe(false);
    expect(CollectionInputSchema.safeParse({ ...collection, files: [f, f] }).success).toBe(false);
    expect(CollectionInputSchema.safeParse({ ...collection, files: [f, f, f, f] }).success).toBe(false);
  });
  it('a batch is 1..100 items', () => {
    expect(SyncBatchSchema.safeParse({ batchId: id, deviceId: id, items: [item] }).success).toBe(true);
    expect(SyncBatchSchema.safeParse({ batchId: id, deviceId: id, items: [] }).success).toBe(false);
    expect(SyncBatchSchema.safeParse({ batchId: id, deviceId: id, items: Array.from({ length: 101 }, () => item) }).success).toBe(false);
  });
  it('a scan denial item', () => {
    const denial = { id, stationId: id, result: 'unknown_token', deviceTime: '2026-12-20T10:00:00Z' };
    expect(SyncBatchSchema.safeParse({ batchId: id, deviceId: id, items: [{ type: 'scan_denial', distributionId: id, denial }] }).success).toBe(true);
    expect(SyncBatchSchema.safeParse({ batchId: id, deviceId: id, items: [{ type: 'scan_denial', distributionId: id, denial: { ...denial, result: 'nope' } }] }).success).toBe(false);
  });
  it('sync result, manifest, chunk, changes, presign and config round-trip', () => {
    expect(SyncResultSchema.safeParse({ items: [{ id, status: 'duplicate', flags: ['clock_gap'] }, { id, status: 'rejected', error: 'receipt_required', params: {} }] }).success).toBe(true);
    expect(SyncResultSchema.safeParse({ items: [{ id, status: 'maybe' }] }).success).toBe(false);
    expect(PackageManifestSchema.safeParse({ packageId: id, distributionId: id, generatedAt: '2026-12-20T10:00:00Z', chunkCount: 1, chunkSha256: [hex], publicKeyId: 'k1', signature: 'YWJj' }).success).toBe(true);
    const recipient = {
      id, householdId: id, householdRef: 'H-1', displayName: 'A family', size: 4, stationId: id, status: 'waiting', fundRule: 'zakat_only', eligibleForFund: true,
      amount: { items: [{ kind: 'cash', money: { amount: '10.00', currency: 'USD' } }] },
      tokenHashes: [{ hash: hex, kind: 'family', revoked: false }],
      people: [{ id, name: 'A', role: 'head', mayCollect: true }], mayReceive: [{ name: 'B', note: 'wakalah' }],
    };
    expect(PackageChunkSchema.safeParse({ index: 0, recipients: [recipient] }).success).toBe(true);
    expect(ChangesSchema.safeParse({ cursor: 'c', revokedHashes: [hex], removedRecipientIds: [id], reversedRecipientIds: [id], collectedRecipientIds: [{ id, at: '2026-12-20T10:00:00Z', stationName: 'S', staffName: 'N' }], wipe: 'all' }).success).toBe(true);
    expect(ChangesSchema.safeParse({ cursor: 'c', revokedHashes: [], removedRecipientIds: [], reversedRecipientIds: [], collectedRecipientIds: [], wipe: 'some' }).success).toBe(false);
    expect(FilePresignSchema.safeParse({ collectionId: id, kind: 'signature', sha256: hex, size: 10, contentType: 'image/png' }).success).toBe(true);
    expect(FilePresignSchema.safeParse({ collectionId: id, kind: 'signature', sha256: hex, size: 10, contentType: 'text/html' }).success).toBe(false);
    expect(FieldConfigSchema.safeParse({ onlineTimeoutMs: 3000, minAppVersion: '1.0.0', packageMaxAgeHours: 24, changesIntervalSeconds: 60 }).success).toBe(true);
  });
});
