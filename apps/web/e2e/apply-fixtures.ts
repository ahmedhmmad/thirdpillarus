import type { Page, Route } from '@playwright/test';
import { PUBLIC_CONSENT_WORDING } from '@bms/shared';

/** What the page asks the server for, answered from here. The server's own behaviour is covered by the API tests. */
export const CONFIG = {
  country: { code: 'GZ', nameAr: 'غزة', nameEn: 'Gaza', phoneCode: '+970', currency: 'ILS' },
  languages: ['ar', 'en'],
  applicationsOpen: true,
  pausedMessage: null as null | { ar: string; en: string },
  turnstileSiteKey: null,
  familyEmailAllowed: false,
  consent: PUBLIC_CONSENT_WORDING,
  wakalah: {
    version: 'v0.1', en: 'I authorize Third Pillar to receive zakat and charity on behalf of my family and to spend it on our needs.',
    ar: 'أوكّل ثيرد بيلر في قبض الزكاة والصدقات نيابة عن أسرتي وصرفها في احتياجاتنا.',
  },
  csrfToken: 'k'.repeat(43),
};

const missing = (personKey: string, question: string) => ({ personKey, question, state: 'missing', reason: 'being_issued' });
/** A finished application: a mother with two children, every needed answer given, no document at hand. */
export const SAVED = {
  familyType: 'single_mother', governorate: 'مدينة غزة', area: 'حي الرمال', housing: 'renting', otherParentStatus: 'missing', fatherSayyid: 'no',
  members: [
    { key: 'm1', role: 'head', nameParts: { first: 'فاطمة', father: 'محمود', family: 'أبو حسن' }, dob: '1990-03-04', gender: 'female', idLast4: '4567', maritalStatus: 'widowed', muslim: 'yes', sayyid: 'no', hasWealth: 'no', agreed: true },
    { key: 'm2', role: 'child', relation: 'son', nameParts: { first: 'عمر', father: 'خالد', family: 'أبو حسن' }, dob: '2015-05-06', gender: 'male', schooling: 'in_school', muslim: 'yes', hasWealth: 'no', agreed: true },
    { key: 'm3', role: 'child', relation: 'daughter', nameParts: { first: 'Salma', father: 'Khaled', family: 'Abu Hasan' }, dob: '2018-07-08', gender: 'female', schooling: 'too_young', muslim: 'yes', hasWealth: 'no', agreed: true },
  ],
  answers: {
    family: {
      adultsInHome: '1', otherFamilies: '0', buildingName: 'شارع النصر', buildingNumber: '4', apartment: '2', rent: '300', rentingSince: '2025-01-01', ownChildren: '2', otherChildren: '0',
      fatherName: 'خالد أبو حسن', fatherMissingSince: '2024-01-01', medicalNeed: 'no', aidReceived: 'no',
    },
    people: { m2: { grade: 'g4' } },
  },
  documents: [missing('m1', 'photo'), missing('m1', 'idDocument'), ...['m2', 'm3'].flatMap((k) => ['photo', 'birthCertificate', 'idDocument'].map((q) => missing(k, q)))],
  phone: '0599 123 456', privacyAccepted: true, wakalahAccepted: true,
};

/** The first step of a mother's application: the home, the address, their rented flat and the children's father. */
export async function fillHousehold(page: Page): Promise<void> {
  const answer = (id: string, value: string) => page.locator(`#answers-family-${id}`).fill(value);
  await page.locator('input[name="familyType"]').first().check();
  await answer('adultsInHome', '1');
  await answer('otherFamilies', '0');
  await page.locator('#governorate').fill('Gaza City');
  await page.locator('#area').fill('Rimal');
  await page.locator('#housing').selectOption('renting');
  await answer('buildingName', 'Nasr Street');
  await answer('buildingNumber', '4');
  await answer('apartment', '2');
  await answer('rent', '300');
  await answer('rentingSince', '2025-01-01');
  await page.locator('#otherParentStatus').selectOption('missing');
  await page.locator('input[name="fatherSayyid"][value="no"]').check();
  await answer('fatherName', 'Ali Khatib');
  await answer('fatherMissingSince', '2024-01-01');
}

/** What the page for missing documents (/apply/u) is told. */
export const UPLOAD_VIEW = {
  language: 'en', helpline: '+970 59 000 0000',
  documents: [
    { id: '11111111-1111-4111-8111-111111111111', name: { en: 'Birth Certificate', ar: 'شهادة ميلاد' }, person: { en: 'Omar', ar: 'عمر' } },
    { id: '22222222-2222-4222-8222-222222222222', name: { en: 'Lease Agreement', ar: 'عقد إيجار' }, person: { en: 'Fatima', ar: 'فاطمة' } },
  ],
};

export interface Seen { method: string; path: string; body: unknown; headers: Record<string, string> }

/** Routes /api/public/apply/GZ/* for the page. `draft` is what GET draft returns (null = none). Returns what the page sent. */
export async function mockApply(page: Page, o: { config?: Partial<typeof CONFIG>; draft?: Record<string, unknown> | null; draftStatus?: number; submit?: (n: number) => { status: number; body: unknown }; invitation?: { status: number; body: unknown }; documents?: { status: number; body: unknown } } = {}): Promise<Seen[]> {
  const seen: Seen[] = [];
  let submits = 0;
  await page.route('**/api/public/apply/**', (route: Route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    seen.push({ method: req.method(), path, body: req.postDataJSON?.() ?? null, headers: req.headers() });
    const json = (status: number, body: unknown) => route.fulfill({ status, json: body });
    if (path.endsWith('/invitation/open')) return json(o.invitation?.status ?? 200, o.invitation?.body ?? { countryCode: 'GZ', language: 'en', earlierAnswersExpired: false, resumed: false });
    if (path.endsWith('/documents/open')) return json(o.documents?.status ?? 200, o.documents?.body ?? UPLOAD_VIEW);
    if (path.endsWith('/confirm')) return json(200, { ok: true });
    if (path.endsWith('/config')) return json(200, { ...CONFIG, ...o.config });
    if (path.endsWith('/draft') && req.method() === 'GET') return o.draftStatus ? json(o.draftStatus, { code: 'draft_expired' }) : json(200, { draft: o.draft ?? null });
    if (path.endsWith('/draft')) return json(200, { saved: true, savedAt: new Date().toISOString() });
    if (path.endsWith('/submit')) {
      submits += 1;
      const r = o.submit?.(submits) ?? { status: 200, body: { reference: 'TP-1A2B3C4D', households: 1, uploads: [] } };
      return json(r.status, r.body);
    }
    if (path.endsWith('/upload')) return json(200, { documentId: 'd1', uploadUrl: '/files-of-the-test' });
    if (path.endsWith('/upload/confirm')) return json(200, { ok: true });
    return json(404, {});
  });
  await page.route('**/files-of-the-test', (route) => route.fulfill({ status: 200, body: '' }));
  return seen;
}
