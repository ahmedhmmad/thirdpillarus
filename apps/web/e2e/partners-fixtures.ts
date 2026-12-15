import { EG } from './helpers';

export const LOC_A = { id: 'a0000000-0000-4000-8000-000000000001', countryId: EG, name: 'Third Pillar office, Nasr City', address: '14 Abbas El-Akkad St, Nasr City, Cairo', directions: 'Ground floor, next to the pharmacy', mapUrl: 'https://maps.google.com/?q=30.0566,31.3301', active: true, usedBy: 6 };
export const LOC_B = { id: 'a0000000-0000-4000-8000-000000000002', countryId: EG, name: 'Al-Rahma community hall, Faisal', address: '22 King Faisal St, Giza', directions: null, mapUrl: 'https://maps.google.com/?q=30.0103,31.1730', active: true, usedBy: 1 };
export const LOC_C = { id: 'a0000000-0000-4000-8000-000000000003', countryId: EG, name: 'Al-Obour distribution point', address: 'Block 3, El-Obour City, Qalyubia', directions: 'Entrance from the market road', mapUrl: 'https://maps.google.com/?q=30.2300,31.4760', active: false, usedBy: 0 };
export const LOCATIONS = { items: [LOC_A, LOC_B, LOC_C], nextCursor: null };

export const P_NOOR = {
  id: 'b0000000-0000-4000-8000-000000000001', name: 'Masjid Al-Noor', type: 'masjid', registrationId: '47-1234567', country: 'United States', address: '1200 Main St, Dallas, TX 75201',
  mediaUrl: 'https://drive.google.com/d/1AbC', contactName: 'Imam Khalid Rahman', contactEmail: 'k.rahman@alnoor.org', contactPhone: '+1 214 555 0182', status: 'active', createdAt: '2026-01-01T00:00:00Z', programIds: ['c0000000-0000-4000-8000-000000000001'],
};
export const P_UMMAH = {
  id: 'b0000000-0000-4000-8000-000000000002', name: 'Ummah Community Center', type: 'community_group', registrationId: null, country: 'Canada', address: 'Mississauga, ON',
  mediaUrl: null, contactName: 'Bilal Hussain', contactEmail: 'bilal@ummahcc.ca', contactPhone: '+1 905 555 0144', status: 'draft', createdAt: '2026-01-02T00:00:00Z', programIds: [],
};
export const PARTNERS = { items: [P_NOOR, P_UMMAH], nextCursor: null };
const PROG = { id: 'c0000000-0000-4000-8000-000000000001', code: 'ramadan_widows', nameAr: 'نقد رمضان للأرامل', nameEn: 'Ramadan Cash for Widows' };
export const DETAIL_NOOR = {
  ...P_NOOR, programs: [PROG],
  documents: [
    { id: 'd0000000-0000-4000-8000-000000000001', docType: 'mou', documentId: 'e0000000-0000-4000-8000-000000000001', signedOn: '2026-01-05', state: 'active', createdAt: '2026-01-05T00:00:00Z' },
    { id: 'd0000000-0000-4000-8000-000000000002', docType: 'mou', documentId: 'e0000000-0000-4000-8000-000000000002', signedOn: '2024-02-10', state: 'previous', createdAt: '2024-02-10T00:00:00Z' },
    { id: 'd0000000-0000-4000-8000-000000000003', docType: 'charity_status', documentId: 'e0000000-0000-4000-8000-000000000003', signedOn: null, state: 'active', createdAt: '2026-01-06T00:00:00Z' },
  ],
};
export const DETAIL_UMMAH = { ...P_UMMAH, programs: [], documents: [] };
export const SNAPSHOT_NOOR = {
  programs: [PROG],
  distributions: [
    { id: 'f0000000-0000-4000-8000-000000000001', reference: 'DST-EG-0001', date: '2026-03-15', families: 120, people: 410, usdTotal: '485000' },
    { id: 'f0000000-0000-4000-8000-000000000002', reference: 'DST-EG-0002', date: '2026-03-17', families: 90, people: 302, usdTotal: '363500' },
  ],
  families: 210, people: 712, usdTotal: '848500',
};
export const DOC_TYPES = {
  items: [
    { id: '10000000-0000-4000-8000-000000000001', nameAr: 'مذكرة', nameEn: 'MOU', area: 'general', active: true, defaultFor: ['partner_mou'] },
    { id: '10000000-0000-4000-8000-000000000002', nameAr: 'قانوني', nameEn: 'Partner Legal Document', area: 'general', active: true, defaultFor: ['partner_legal'] },
  ],
  nextCursor: null,
};
export const partnerRoutes = {
  'GET /api/partners': PARTNERS,
  [`GET /api/partners/${P_NOOR.id}`]: DETAIL_NOOR,
  [`GET /api/partners/${P_UMMAH.id}`]: DETAIL_UMMAH,
  [`GET /api/partners/${P_NOOR.id}/snapshot`]: SNAPSHOT_NOOR,
  [`GET /api/partners/${P_UMMAH.id}/snapshot`]: { programs: [], distributions: [], families: 0, people: 0, usdTotal: '0' },
  'GET /api/document-types': DOC_TYPES,
};
