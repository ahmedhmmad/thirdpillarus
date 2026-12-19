import type { Page, Route } from '@playwright/test';

/** What the page asks the server for, answered from here. The server's own behaviour is covered by the API tests. */
export const CONFIG = {
  country: { code: 'GZ', nameAr: 'غزة', nameEn: 'Gaza', phoneCode: '+970' },
  languages: ['ar', 'en'],
  applicationsOpen: true,
  pausedMessage: null as null | { ar: string; en: string },
  turnstileSiteKey: null,
  familyEmailAllowed: false,
  consent: {
    version: '2026-12-v1',
    privacy: { en: 'I have read the privacy notice and I agree that Third Pillar keeps my family’s details to review our application.', ar: 'قرأتُ إشعار الخصوصية وأوافق على أن تحتفظ ثيرد بيلر ببيانات أسرتي لمراجعة طلبنا.' },
    whatsapp: { en: 'Send me updates about our application, our family ID and distributions by WhatsApp.', ar: 'أرسلوا لي عبر واتساب مستجدات طلبنا وبطاقة العائلة والتوزيعات.' },
    sms: { en: 'Send me the same updates by SMS.', ar: 'أرسلوا لي المستجدات نفسها برسالة نصية SMS.' },
    email: { en: 'Send me the same updates by email.', ar: 'أرسلوا لي المستجدات نفسها بالبريد الإلكتروني.' },
    declineNote: { en: 'These boxes are optional. If you leave them empty your application is reviewed in exactly the same way.', ar: 'هذه الخانات اختيارية. إن تركتها فارغة فسيُراجَع طلبك بالطريقة نفسها تمامًا.' },
  },
  csrfToken: 'k'.repeat(43),
};

export const SAVED = {
  familyType: 'single_mother', governorate: 'مدينة غزة', area: 'حي الرمال', housing: 'renting', otherParentStatus: 'deceased',
  members: [
    { key: 'm1', role: 'head', name: 'فاطمة أبو حسن', dob: '1990-03-04', gender: 'female', idLast4: '4567' },
    { key: 'm2', role: 'child', name: 'عمر أبو حسن', dob: '2015-05-06', gender: 'male', schooling: 'in_school' },
    { key: 'm3', role: 'child', name: 'Salma Abu Hasan', dob: '2018-07-08', gender: 'female' },
  ],
  phone: '0599 123 456', privacyAccepted: true,
};

export interface Seen { method: string; path: string; body: unknown; headers: Record<string, string> }

/** Routes /api/public/apply/GZ/* for the page. `draft` is what GET draft returns (null = none). Returns what the page sent. */
export async function mockApply(page: Page, o: { config?: Partial<typeof CONFIG>; draft?: Record<string, unknown> | null; draftStatus?: number; submit?: (n: number) => { status: number; body: unknown } } = {}): Promise<Seen[]> {
  const seen: Seen[] = [];
  let submits = 0;
  await page.route('**/api/public/apply/**', (route: Route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    seen.push({ method: req.method(), path, body: req.postDataJSON?.() ?? null, headers: req.headers() });
    const json = (status: number, body: unknown) => route.fulfill({ status, json: body });
    if (path.endsWith('/config')) return json(200, { ...CONFIG, ...o.config });
    if (path.endsWith('/draft') && req.method() === 'GET') return o.draftStatus ? json(o.draftStatus, { code: 'draft_expired' }) : json(200, { draft: o.draft ?? null });
    if (path.endsWith('/draft')) return json(200, { saved: true, savedAt: new Date().toISOString() });
    if (path.endsWith('/submit')) {
      submits += 1;
      const r = o.submit?.(submits) ?? { status: 200, body: { reference: 'TP-1A2B3C4D', households: 1 } };
      return json(r.status, r.body);
    }
    return json(404, {});
  });
  return seen;
}
