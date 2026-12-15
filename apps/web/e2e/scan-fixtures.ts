import { EG, financeMe } from './helpers';

export const DIST = '33333333-3333-4333-8333-333333333333';
export const REC = '44444444-4444-4444-8444-444444444444';
export const HEAD = '55555555-5555-4555-8555-555555555555';

const perms = ['dashboard', 'distributions'];
export const workerMe = { ...financeMe, name_en: 'Amina R.', countries: [{ countryId: EG, code: 'EG', roles: ['case_worker'], permissions: perms }] };
export const leadMe = { ...financeMe, name_en: 'Lead', countries: [{ countryId: EG, code: 'EG', roles: ['country_manager'], permissions: [...perms, 'approve_overrides', 'records'] }] };

export const HEAD_ROW = { title: 'Winter food parcels – Deir al-Balah', currency: 'EGP', recipientsTotal: 180, recipientsCollected: 64 };

const person = { id: REC, householdRef: 'TP-GZ-00418', displayName: 'Amal Abu Hasan', size: 5, stationName: 'Main hall', status: 'waiting', fund: 'zakat' as const, mayReceive: [{ name: 'Amal Abu Hasan', note: 'head_of_household' }], items: [{ kind: 'food_parcel', amount: '45.00' }], collector: { id: HEAD, name: 'Amal Abu Hasan' } };

/** What the scan route answers for a typed token. */
export const SCANS: Record<string, unknown> = {
  match: { result: 'on_list', recipient: person },
  notlisted: { result: 'not_on_list', recipient: { ...person, id: '66666666-6666-4666-8666-666666666666', householdRef: 'TP-GZ-00587', displayName: 'Rania Khoury', size: 4, stationName: null, status: null, fund: null, mayReceive: [] } },
  dup: { result: 'already_collected', recipient: { ...person, status: 'collected' }, previous: { at: '2026-12-12T09:36:00.000Z', stationName: 'Main hall', staffName: 'Khaled M.' } },
  blocked: { result: 'not_eligible_for_fund', recipient: { ...person, fund: null, mayReceive: [] } },
  revoked: { result: 'revoked' },
  unknown: { result: 'unknown_token' },
  invalid: { result: 'not_valid_for_distribution' },
};

export const TWO_STATIONS = { ...HEAD_ROW, stations: [{ id: '77777777-7777-4777-8777-777777777771', name: 'Main hall' }, { id: '77777777-7777-4777-8777-777777777772', name: 'Side door' }] };
SCANS.other = { result: 'on_list_other_station', recipient: (SCANS.match as { recipient: object }).recipient };
