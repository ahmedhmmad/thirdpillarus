import { EG, GZ } from './helpers';

// The Programs catalogue as in Programs.dc.html: four programs in Gaza, one in Egypt, made-up partners.
export const ORPHAN = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const RENT = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd1';
const FOOD = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd2';
const EID = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd3';
const usd = (amount: string) => ({ amount, currency: 'USD' });
const terms = (frequency: string, amount: unknown = null, slots: number | null = null, startMonth: number | null = null, endMonth: number | null = null, countryId = GZ) => ({
  countryId, frequency, amount, slots, startMonth, endMonth, amountOptions: [], fundRule: 'zakat_and_sadaqah', payLocal: false,
  pay: { currency: 'USD', choices: amount ? [(amount as { amount: string }).amount] : [], rateDate: null, rateMissing: false },
});
const base = { active: true, oneOff: false, chooseChildren: false, extraCashDetails: false, aidUnit: 'household', aidKind: 'cash', countryIds: [GZ] };

export const catalogue = {
  items: [
    { ...base, id: ORPHAN, code: 'orphan_sponsorship', nameEn: 'Orphan Sponsorship', nameAr: 'كفالة الأيتام', category: 'sponsorship', labelColour: 'teal', aidUnit: 'person', chooseChildren: true, settings: [terms('monthly', usd('50.00'), 260)] },
    { ...base, id: RENT, code: 'rent', nameEn: 'Rent and housing support for displaced families', nameAr: 'دعم الإيجار والسكن للأسر النازحة', category: 'housing', labelColour: 'navy', settings: [terms('quarterly', usd('150.00'), 40)] },
    { ...base, id: FOOD, code: 'food', nameEn: 'Food parcels', nameAr: 'طرود غذائية', category: null, labelColour: 'green', aidKind: 'food_parcel', countryIds: [GZ, EG], settings: [terms('monthly'), terms('monthly', { amount: '900.00', currency: 'EGP' }, null, null, null, EG)] },
    { ...base, id: EID, code: 'eid_gifts', nameEn: 'Eid gifts', nameAr: 'هدايا العيد', category: 'events', labelColour: 'amber', active: false, status: 'draft', oneOff: true, settings: [terms('one_time', usd('25.00'), null, 3, 5)] },
  ],
  nextCursor: null,
};

export const allRules = {
  rules: { [ORPHAN]: [{ field: 'tags', op: 'includes', value: 'orphan' }, { field: 'memberCount', op: 'more_than', value: 2 }], [RENT]: [{ field: 'housing', op: 'is_one_of', value: ['renting', 'displaced'] }] },
  tagNames: { orphan: { nameEn: 'Orphan', nameAr: 'يتيم' } },
  partners: { [ORPHAN]: ['Masjid Al-Noor', 'Hope Relief'] },
};

/** GET /api/programs/:id/settings of the orphan program in Gaza, with its schedule on. */
export const orphanSettings = {
  ...terms('monthly', usd('50.00'), 260),
  schedule: {
    active: true, firstMonth: 1, day: 5, onDate: null, startTime: '10:00', endTime: '13:00', locationId: '44444444-4444-4444-8444-444444444444', locationName: 'Gaza City office', locationActive: true,
    fundRule: 'zakat_and_sadaqah', lateDays: 14, daysBefore: 7, addFamilies: true, quarterly: false, createdMonths: [],
  },
};
