import { describe, expect, it } from 'vitest';
import { countryForms, CountryReachSettingsSchema, CountrySettingsPatchSchema, CreateCountrySchema, housingOffered, HOUSING } from '../index';

const jordan = { code: 'jo', nameEn: ' Jordan ', nameAr: 'الأردن', currency: 'JOD', phoneCode: '+962', timeZone: 'Asia/Amman' };

describe('a country', () => {
  it('new: its code is two capitals, and every part is checked', () => {
    expect(CreateCountrySchema.parse(jordan)).toMatchObject({ code: 'JO', nameEn: 'Jordan' });
    for (const bad of [{ code: 'JOR' }, { nameEn: ' ' }, { nameAr: '' }, { currency: 'EUR' }, { phoneCode: '962' }, { phoneCode: '+0' }, { timeZone: 'Amman' }, { timeZone: 'Asia/Nowhere' }]) {
      expect(CreateCountrySchema.safeParse({ ...jordan, ...bad }).success, JSON.stringify(bad)).toBe(false);
    }
  });
  it('the form switches keep what every country had before they existed', () => {
    const before = { staffIntakeOpen: true, gazaArrival: false, displacedHousing: true, allowUsd: true };
    expect(countryForms('GZ', {})).toEqual(before);
    expect(countryForms('EG', {})).toEqual({ ...before, gazaArrival: true });
    expect(countryForms('EG', { staffIntakeOpen: false, askGazaArrival: false, displacedHousing: false, allowUsd: false })).toEqual({ staffIntakeOpen: false, gazaArrival: false, displacedHousing: false, allowUsd: false });
    expect(countryForms('EG', { askGazaArrival: 'no', allowUsd: 1 })).toEqual({ ...before, gazaArrival: true }); // an unusable value is the default
    expect(CountryReachSettingsSchema.parse({})).toMatchObject({ staffIntakeOpen: true, formLanguage: 'ar', displacedHousing: true, allowUsd: true });
  });
  it('a patch may name the currency and the phone code', () => {
    expect(CountrySettingsPatchSchema.parse({ settings: {}, currency: 'JOD', phoneCode: '+962' })).toMatchObject({ currency: 'JOD', phoneCode: '+962' });
    expect(CountrySettingsPatchSchema.safeParse({ settings: {}, currency: 'EUR' }).success).toBe(false);
  });
  it('"displaced" is left out where it is not offered, unless the form already says it', () => {
    expect(housingOffered(true)).toEqual(HOUSING);
    expect(housingOffered(false)).not.toContain('displaced');
    expect(housingOffered(false, 'displaced')).toEqual(HOUSING);
  });
});
