import type { Page, Request } from '@playwright/test';
import { defaultPermissions } from '@bms/shared';
import { wordingV01 } from './wakalah-fixture';

export const GZ = '11111111-1111-4111-8111-111111111111';
export const EG = '22222222-2222-4222-8222-222222222222';

export const financeMe = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', email: 'fin@example.org', name_ar: 'مالية', name_en: 'Finance', locale: 'en',
  isSystemAdmin: false,
  countries: [{ countryId: EG, code: 'EG', roles: ['finance'], permissions: ['dashboard', 'rates', 'ledger_record_spend'] }],
};
export const adminMe = {
  id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', email: 'admin@example.org', name_ar: 'مدير', name_en: 'Admin', locale: 'en',
  isSystemAdmin: true,
  countries: [{ countryId: GZ, code: 'GZ', roles: ['system_admin'], permissions: ['dashboard', 'users', 'programs', 'country_settings', 'country_lock', 'audit'] }],
};
export const caseWorkerMe = {
  ...financeMe, name_en: 'Case Worker',
  countries: [{ countryId: EG, code: 'EG', roles: ['case_worker'], permissions: ['dashboard', 'beneficiaries'] }],
};

/** A Country Manager of Gaza and Egypt who may register staff in Gaza only. */
export const staffManagerMe = {
  ...financeMe, email: 'manager@example.org', name_ar: 'مدير المكتب', name_en: 'Manager',
  countries: [
    { countryId: GZ, code: 'GZ', roles: ['country_manager'], permissions: [...defaultPermissions(['country_manager']), 'staff_accounts'] },
    { countryId: EG, code: 'EG', roles: ['country_manager'], permissions: defaultPermissions(['country_manager']) },
  ],
};

export const countries = {
  items: [
    { id: GZ, code: 'GZ', nameAr: 'غزة', nameEn: 'Gaza', currency: 'ILS', phoneCode: '+970', timeZone: 'Asia/Gaza', settings: { a: 1 }, lockedAt: null },
    { id: EG, code: 'EG', nameAr: 'مصر', nameEn: 'Egypt', currency: 'EGP', phoneCode: '+20', timeZone: 'Africa/Cairo', settings: {}, lockedAt: null },
  ],
  nextCursor: null,
};
export const users = {
  items: [{ id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', email: 'w@example.org', nameEn: 'Worker', nameAr: null, locale: 'ar', deactivatedAt: null, createdAt: '2026-01-01T00:00:00Z', roles: [{ countryId: GZ, role: 'case_worker' }], access: [{ countryId: GZ, roles: ['case_worker'], permissions: defaultPermissions(['case_worker']) }] }],
  nextCursor: null,
};
export const programs = { items: [{ id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', code: 'food', nameAr: 'غذاء', nameEn: 'Food', active: true, countryIds: [GZ] }], nextCursor: null };
export const audit = {
  items: [{ id: '5', at: '2026-12-10T10:00:00Z', tableName: 'countries', rowId: GZ, action: 'UPDATE', before: null, after: { settings: '***' }, changedFields: ['settings'], userId: null, requestId: null, kind: 'row', reason: null, context: null }],
  nextCursor: null,
};

export interface Recorded { method: string; path: string; headers: Record<string, string>; body: unknown; raw: string | null }

/** The JSON body of a request, or null (a CSV upload is not JSON). */
function jsonBody(req: Request): unknown {
  try {
    return req.postDataJSON?.() ?? null;
  } catch {
    return null;
  }
}

const FIT_EMPTY = {
  householdId: 'a1111111-1111-4111-8111-111111111111', householdStatus: 'pending_review', submittedAt: null,
  snapshot: { familyType: null, memberCount: 0, governorate: null, housing: null, tags: [] }, programs: [], others: [], orphanChildren: [], openSuggestions: [], decidable: [], outsideAid: [],
};
/**
 * Empty 5b answers only for GETs that a screen older than 5b makes on its own while rendering: the review decision panel reads
 * program fit and the possible duplicates, and the programs pages read every program's rules. Specs that assert 5b
 * behaviour (tags, outside aid, program fit, rules) mock those routes themselves, so a forgotten mock fails instead of passing on empty data.
 */
const FIVE_B_DEFAULTS: Array<[RegExp, unknown]> = [
  // The Needs review badge and pills, the people line and the program counts: on every beneficiary page. Empty unless a spec says otherwise.
  [/^\/api\/review\/counts$/, { total: 0, kinds: {} }],
  [/^\/api\/review\/done-counts$/, { total: 0, approve: 0, waiting_list: 0, deny: 0 }],
  [/^\/api\/households\/summary$/, { adults: 0, dependents: 0, total: 0 }],
  // The people in the Case worker filter of the beneficiaries list.
  [/^\/api\/households\/case-workers$/, []],
  [/^\/api\/programs\/active-counts$/, { counts: {} }],
  [/^\/api\/programs\/rules$/, { rules: {}, tagNames: {}, partners: {} }],
  [/^\/api\/programs\/[^/]+\/rules$/, { programId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', rules: [], updatedAt: null }],
  [/^\/api\/programs\/[^/]+\/settings$/, { countryId: GZ, frequency: 'monthly', amount: null, slots: null, startMonth: null, endMonth: null, amountOptions: [], fundRule: 'zakat_and_sadaqah', payLocal: false, pay: { currency: 'USD', choices: [], rateDate: null, rateMissing: false }, schedule: null }],
  // The cards at the top of the Messages page: a quiet month.
  [/^\/api\/messages\/summary$/, {
    sent: 0, delivered: 0, failed: 0, whatsapp: 0, sms: 0, costMicros: 0, sentByPurpose: {},
    quietStart: '22:00', quietEnd: '06:30', paused: false, providers: { whatsapp: 'connected', sms: 'connected' },
  }],
  // Program matches: nothing to work through.
  [/^\/api\/program-backlog$/, { items: [], nextCursor: null, families: 0, programs: [] }],
  [/^\/api\/home-matches$/, { totals: { waiting: 0, linkedThisMonth: 0, familiesSharing: 0 }, items: [] }],
  [/^\/api\/households\/[^/]+\/program-fit$/, FIT_EMPTY],
  [/^\/api\/review\/[^/]+\/duplicates$/, { items: [] }],
];

/** Mocks the API. `me` null means signed out (401). Returns every /api request seen, in order. */
export async function mockApi(page: Page, me: unknown, extra: Record<string, unknown | ((r: Request) => unknown)> = {}): Promise<Recorded[]> {
  const seen: Recorded[] = [];
  const table: Record<string, unknown | ((r: Request) => unknown)> = {
    'GET /api/countries': countries, 'GET /api/users': users, 'GET /api/programs': programs, 'GET /api/audit': audit,
    'GET /api/notifications': { items: [], unread: 0 },
    'GET /api/rates/for': { id: 'e', usdPerUnit: '0.0200000000', stale: false },
    'GET /api/rates/nisab': { countries: [{ countryId: EG, nisab: { metal: 'XAU', grams: '87.48', priceSource: 'global', usdPerGram: '100.0000000000' } }] },
    'GET /api/intake/form': { version: null, overrides: {} },
    'GET /api/wakalah/wording': () => wordingV01(),
    ...extra,
  };
  await page.route('**/api/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    seen.push({ method: req.method(), path: url.pathname + url.search, headers: req.headers(), body: jsonBody(req), raw: req.postData() });
    if (url.pathname === '/api/me') {
      return me ? route.fulfill({ json: me }) : route.fulfill({ status: 401, json: { message: 'Unauthorized' } });
    }
    // See FIVE_B_DEFAULTS: only what an older screen needs to render.
    const byId = req.method() === 'GET' ? FIVE_B_DEFAULTS.find(([re]) => re.test(url.pathname))?.[1] : undefined;
    const hit = table[`${req.method()} ${url.pathname}`] ?? byId;
    if (hit === undefined) return route.fulfill({ status: 201, json: { ok: true } });
    return route.fulfill({ json: typeof hit === 'function' ? hit(req) : hit });
  });
  return seen;
}
