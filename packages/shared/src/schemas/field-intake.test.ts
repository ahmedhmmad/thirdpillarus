import { NAMED } from './intake-names.fixture';
import { describe, expect, it } from 'vitest';
import {
  EvacuationUpdateSchema, IntakeFileCompleteSchema, IntakeFileDeclSchema, IntakeFilePresignSchema, IntakeKitSchema, IntakeSyncItemSchema, makeValidatedIntakeSchema,
  MAX_INTAKE_FILES, resolveForm, SyncBatchSchema, SyncResultSchema,
} from '../index';

const id = '11111111-1111-4111-8111-111111111111';
const hex = 'a'.repeat(64);
const file = { id, personKey: 'a1', kind: 'document', documentTypeId: id, sha256: hex, size: 1000, contentType: 'image/jpeg' };
const item = { type: 'intake', countryId: id, intake: { id, signedAt: '2026-12-25T10:00:00Z', formVersion: null, payload: { familyType: 'elderly' }, files: [file] } };
const without = (o: Record<string, unknown>, k: string) => Object.fromEntries(Object.entries(o).filter(([x]) => x !== k));

describe('files of a registration', () => {
  const ok = (over: object) => IntakeFileDeclSchema.safeParse({ ...file, ...over }).success;
  it('a document file needs a documentTypeId and other kinds refuse one', () => {
    expect(ok({})).toBe(true);
    expect(IntakeFileDeclSchema.safeParse(without(file, 'documentTypeId')).error!.issues[0]!.path).toEqual(['documentTypeId']);
    for (const [kind, contentType] of [['consent_signature', 'image/png'], ['consent_strokes', 'application/json'], ['consent_thumbprint', 'image/jpeg']]) {
      expect(ok({ kind, contentType, documentTypeId: undefined }), kind).toBe(true);
      expect(IntakeFileDeclSchema.safeParse({ ...file, kind, contentType }).error!.issues[0]!.path, kind).toEqual(['documentTypeId']);
    }
  });
  it('each kind has one content type, a size up to 2 MB and a hash', () => {
    expect(ok({ contentType: 'image/png' })).toBe(false);
    expect(ok({ kind: 'consent_signature', documentTypeId: undefined })).toBe(false); // a signature is a PNG
    expect([ok({ size: 2_097_152 }), ok({ size: 2_097_153 }), ok({ size: 0 }), ok({ sha256: 'x' }), ok({ personKey: 'k'.repeat(65) })]).toEqual([true, false, false, false, false]);
  });
  it('presign and complete name the file by its id', () => {
    expect(IntakeFilePresignSchema.safeParse({ fileId: id, sha256: hex, size: 1, contentType: 'image/png' }).success).toBe(true);
    expect(IntakeFilePresignSchema.safeParse({ fileId: id, sha256: hex, size: 2_097_153, contentType: 'image/png' }).success).toBe(false);
    expect(IntakeFileCompleteSchema.safeParse({ fileId: 'x' }).success).toBe(false);
  });
});

describe('a registration in the sync', () => {
  const batch = (x: unknown) => SyncBatchSchema.safeParse({ batchId: id, deviceId: id, items: [x] }).success;
  it('an intake item needs no distributionId, the others still do', () => {
    expect(batch(item)).toBe(true);
    const denial = { type: 'scan_denial', distributionId: id, denial: { id, stationId: id, result: 'unknown_token', deviceTime: '2026-12-20T10:00:00Z' } };
    expect(batch(denial)).toBe(true);
    expect(batch(without(denial, 'distributionId'))).toBe(false);
    expect(batch(without(item, 'countryId'))).toBe(false);
  });
  it('carries when it was signed, the form version (or null) and at most 60 files', () => {
    const ok = (over: object) => IntakeSyncItemSchema.safeParse({ ...item, intake: { ...item.intake, ...over } }).success;
    expect([ok({ formVersion: 3 }), ok({ formVersion: undefined }), ok({ signedAt: '2026-12-25' }), ok({ files: [] })]).toEqual([true, false, false, true]);
    expect(ok({ files: Array.from({ length: MAX_INTAKE_FILES }, () => file) })).toBe(true);
    expect(ok({ files: Array.from({ length: MAX_INTAKE_FILES + 1 }, () => file) })).toBe(false);
  });
  it('the result can say that the medical answers were not saved', () => {
    expect(SyncResultSchema.safeParse({ items: [{ id, status: 'accepted', flags: ['medical_not_saved'] }] }).success).toBe(true);
  });
});

describe('the intake kit', () => {
  const text = { statement: 's', introSelf: '{name}', introGuardian: '{name}', orphan: 'o', rent: 'r', school: 's', other: '{project}', outro: 'x' };
  const both = { textEn: 'a', textAr: 'b' };
  const kit = {
    wipe: null, issuedAt: '2026-12-25T10:00:00.000Z', countryId: id, countryCode: 'GZ', phoneCode: '+970', currency: 'ILS', holdsMedical: false,
    form: { version: null, questions: resolveForm({}, 'staff') },
    wakalah: { label: 'v0.1', textEn: text, textAr: text, approvedAt: null },
    privacyNotice: { version: 'v1.0', ...both }, messaging: { version: 'v1', whatsapp: both, sms: both },
    documentTypes: [{ id, nameEn: 'ID card', nameAr: 'بطاقة هوية', fields: ['id_document'] }],
  };
  it('keeps everything it was given', () => expect(IntakeKitSchema.parse(kit)).toEqual(kit));
  it('of a locked country is only the order to wipe', () => {
    expect(IntakeKitSchema.parse({ wipe: 'lockdown' })).toEqual({ wipe: 'lockdown' });
    expect(IntakeKitSchema.safeParse({ wipe: null }).success).toBe(false);
  });
});

describe('the day a registration was signed', () => {
  const person = { key: 'a1', ...NAMED, dob: '1950-01-01', gender: 'female', muslim: 'yes', sayyid: 'no', roleInHousehold: 'head' };
  const form = (validUntil: string, evacuatedOn: string) => ({
    familyType: 'elderly', units: [{ key: 'main', headKey: 'a1', members: [person] }], address: { governorate: 'Gaza', area: 'Rimal' }, housing: 'renting',
    medical: { persons: [{ personKey: 'a1', condition: '', urgency: 'routine', evacuated: true, evacuatedOn }] },
    consent: {
      privacyNoticeVersion: 'v1.0', wakalahWordingVersion: 'v0.1', wakalahAcknowledged: true, privacyAcknowledged: true,
      perPerson: [{ personKey: 'a1', agreed: true, wakalah: { scopes: ['rent'], consentMethod: 'signature', validUntil } }],
    },
  });
  const paths = (v: unknown, asOf?: string, resolved?: Parameters<typeof makeValidatedIntakeSchema>[1]) => {
    const r = makeValidatedIntakeSchema('+970', resolved, undefined, asOf ? new Date(asOf) : undefined).safeParse(v);
    return r.success ? [] : r.error.issues.map((i) => i.path[i.path.length - 1]);
  };
  it('asOf moves the past and future checks', () => {
    for (const resolved of [undefined, resolveForm({}, 'staff')]) {
      // both dates are long past today, so only asOf can make them pass or fail
      expect(paths(form('2020-06-10', '2020-06-10'), '2020-06-10T23:59:00Z', resolved)).toEqual([]);
      expect(paths(form('2020-06-10', '2020-06-10'), '2020-06-11T00:00:00Z', resolved)).toEqual(['validUntil']);
      expect(paths(form('2020-06-10', '2020-06-10'), '2020-06-09T23:59:00Z', resolved)).toEqual(['evacuatedOn']);
      expect(paths(form('2020-06-10', '2020-06-10'), undefined, resolved)).toEqual(['validUntil']); // the default stays today
    }
  });
  it('the profile edit still reads today', () => {
    expect(EvacuationUpdateSchema.safeParse({ evacuated: true, evacuatedOn: '2999-01-01' }).success).toBe(false);
    expect(EvacuationUpdateSchema.safeParse({ evacuated: true, evacuatedOn: '2020-01-01' }).success).toBe(true);
  });
});
