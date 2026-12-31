import { createHash, randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import { INTAKE_FILE_CONTENT_TYPES, type IntakeFileDecl, type IntakeFileKind } from '@bms/shared';
import { completeIntake } from './complete';
import { named } from './named';
import { FIELD_CLIENT, type startHarness } from './harness';

type H = Awaited<ReturnType<typeof startHarness>>;
type Terms = Record<string, unknown>;

export const sha = (b: Buffer): string => createHash('sha256').update(b).digest('hex');

/** The answers of a mother and her two sons, as the phone sends them. `wakalah`: by person key. */
export function motherForm(idNumber: string, over: { wakalah?: Record<string, Terms>; phone?: string; medical?: { persons: Array<{ personKey: string; condition: string; urgency?: string; evacuated?: boolean }> } } = {}) {
  const person = (key: string, o: object) => named({ key, nameEn: `${key} Probe${idNumber}`, muslim: 'yes', sayyid: 'no', gender: 'male', ...o });
  const members = [
    person('mother', { dob: '1985-04-04', gender: 'female', roleInHousehold: 'head', maritalStatus: 'widowed', idNumber, phone: over.phone ?? '' }),
    person('elder', { dob: '2012-05-05', roleInHousehold: 'child' }),
    person('younger', { dob: '2016-06-06', roleInHousehold: 'child' }),
  ];
  return completeIntake({
    familyType: 'single_mother', units: [{ key: 'u1', headKey: 'mother', members }],
    address: { governorate: 'Gaza', area: 'Rimal' }, housing: 'renting', fatherDetails: { status: { status: 'deceased' } },
    children: [{ personKey: 'elder', schooling: 'in_school' }], ...(over.medical ? { medical: over.medical } : {}),
    consent: {
      privacyNoticeVersion: 'v1.0', wakalahWordingVersion: 'v0.1', wakalahAcknowledged: true, privacyAcknowledged: true,
      perPerson: members.map((m) => ({ personKey: m.key, agreed: true, ...(over.wakalah?.[m.key] ? { wakalah: over.wakalah[m.key] } : {}) })),
    },
  }, { country: 'GZ' });
}

/** A file as the phone declares it with the registration. */
export const fileOf = (personKey: string, kind: IntakeFileKind, bytes: Buffer, documentTypeId?: string): IntakeFileDecl =>
  ({ id: randomUUID(), personKey, kind, sha256: sha(bytes), size: bytes.length, contentType: INTAKE_FILE_CONTENT_TYPES[kind], ...(documentTypeId ? { documentTypeId } : {}) });

export const intakeItem = (countryId: string, payload: object, over: { id?: string; signedAt?: string; formVersion?: number | null; files?: IntakeFileDecl[] } = {}) =>
  ({ type: 'intake', countryId, intake: { id: randomUUID(), signedAt: new Date().toISOString(), formVersion: null, files: [], ...over, payload } });
export type IntakeItem = ReturnType<typeof intakeItem>;

/** A registered phone of a new staff member. `country` is what it asks for when no other is named. */
export async function intakePhone(h: H, country: string, roles: Array<[string, string]>) {
  const u = await h.newUser(roles);
  const device = randomUUID();
  const as = (token: string) => {
    const set = (r: ReturnType<H['withOrigin']>, c = country) => r.set('Authorization', `Bearer ${token}`).set('X-Device-Id', device).set('X-App-Version', '1.0.0').set('x-country-id', c);
    const post = (p: string, b: object = {}) => set(h.withOrigin(h.http().post(p))).send(b);
    return {
      post,
      get: (p: string, c?: string) => set(h.withOrigin(h.http().get(p)), c),
      send: (...items: object[]) => post('/api/field/sync', { batchId: randomUUID(), deviceId: device, items }),
    };
  };
  const signIn = async () => as(await h.loginField(u, device));
  const first = await signIn();
  expect((await first.post('/api/field/devices', { deviceId: device, platform: 'android', model: 'Pixel', osVersion: '14', appVersion: '1.0.0' })).status).toBe(201);
  return {
    ...first, u, device, signIn,
    kit: async (c?: string) => { expect((await first.get('/api/field/intake/kit', c)).status).toBe(200); },
    /** The recovery sign-in, which sends the listed records and nothing else. */
    queueSignIn: async (...itemIds: string[]) => {
      const r = await h.withOrigin(h.http().post('/api/auth/queue-exchange')).send({ idToken: await h.sign({ sub: u.sub }, FIELD_CLIENT), deviceId: device, itemIds });
      expect(r.status).toBe(201);
      return as(r.body.token as string);
    },
    /** Every sign-in of this phone is older than it may be. */
    expire: () => h.admin(`update sessions set created_at = created_at - interval '3 days', last_seen_at = last_seen_at - interval '3 days' where device_id = $1`, [device]),
    override: (c: string, permission: string, effect: 'grant' | 'revoke') =>
      h.admin(`insert into user_permission_overrides (user_id, country_id, permission, effect) values ($1,$2,$3,$4)`, [u.id, c, permission, effect]),
  };
}
export type IntakePhone = Awaited<ReturnType<typeof intakePhone>>;
