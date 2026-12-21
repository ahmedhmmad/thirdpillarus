import { describe, expect, it } from 'vitest';
import { findHomePairs, matchHomes, type HomeCandidate } from './match';
import { normaliseText, parseAddress, placeKey } from './normalize';

const at = (details: string, extra: Partial<HomeCandidate> = {}, area = 'Gaza City'): HomeCandidate => ({ id: Math.random().toString(), governorate: 'Gaza', area, details, ...extra });

describe('address normalisation', () => {
  it('folds Arabic letters, diacritics, tatweel and Arabic-Indic digits', () => {
    expect(normaliseText('أإآ ة ى مـــبنى ٣٧')).toBe('ااا ه ي مبني 37');
  });
  it('drops al / el / ال and compares places as one word', () => {
    expect(placeKey('Deir al-Balah')).toBe(placeKey('Deir el Balah'));
    expect(placeKey('دير البلح')).toBe(placeKey('دير بلح'));
  });
  it('reads the unit words before stripping spaces', () => {
    expect(parseAddress('Al-Amal building, Floor 3, flat 7')).toEqual({ name: 'amal', units: { floor: '3', flat: '7' } });
    expect(parseAddress('Al Amal bldg, 3rd floor, apt 7')).toEqual({ name: 'amal', units: { floor: '3', flat: '7' } });
    expect(parseAddress('Amal bld fl3 unit 7')).toEqual({ name: 'amal', units: { floor: '3', flat: '7' } });
    expect(parseAddress('عمارة الأمل ط3 شقة 7')).toEqual({ name: 'امل', units: { floor: '3', flat: '7' } });
    expect(parseAddress('بناية الامل الطابق ٣ شقه ٧')).toEqual({ name: 'امل', units: { floor: '3', flat: '7' } });
    expect(parseAddress('Mawasi camp, Tent B-12')).toEqual({ name: 'mawasi', units: { tent: 'b12' } });
    expect(parseAddress('مخيم المواصي خيمة B 12')).toEqual({ name: 'مواصي', units: { tent: 'b12' } });
    expect(parseAddress('مركز إيواء الرمال صف 4')).toEqual({ name: 'رمال', units: { classroom: '4' } });
  });
});

describe('same-home matching', () => {
  it('mockup: same shelter and classroom → High, with both families sharing', () => {
    const a = at('UNRWA school, Classroom 4', { sharesWith: 'unrelated' }, 'Deir al-Balah');
    const b = at('UNRWA school, classroom 4', { sharesWith: 'unrelated' }, 'Deir al Balah');
    expect(matchHomes(a, b)).toEqual({ strength: 'high', reasons: ['same_area', 'same_name', 'same_units', 'both_share'] });
  });
  it('mockup: same building and flat after spelling differences → High', () => {
    expect(matchHomes(at('Al-Amal building, Floor 3, flat 7'), at('Al Amal bldg, 3rd floor, apt 7'))?.strength).toBe('high');
  });
  it('mockup: same camp, tent numbers with swapped digits → Medium', () => {
    const m = matchHomes(at('Mawasi camp, Tent B-12', {}, 'Khan Younis'), at('Mawasi camp, Tent B-21', {}, 'Khan Younis'));
    expect(m).toEqual({ strength: 'medium', reasons: ['same_area', 'same_name', 'unit_digits_swapped'] });
  });
  it('Arabic pair from Review Focus 4 → High', () => {
    const a = { ...at('عمارة الأمل ط3 شقة 7'), governorate: 'غزة', area: 'مدينة غزة' };
    const b = { ...at('بناية الامل الطابق 3 شقه 7'), governorate: 'غزه', area: 'مدينه غزة' };
    expect(matchHomes(a, b)?.strength).toBe('high');
  });
  it('different floor → no match', () => {
    expect(matchHomes(at('Al-Amal building, Floor 3, flat 7'), at('Al-Amal building, Floor 4, flat 7'))).toBeNull();
  });
  it('different area → no match', () => {
    expect(matchHomes(at('Al-Amal building, Floor 3, flat 7', {}, 'Gaza City'), at('Al-Amal building, Floor 3, flat 7', {}, 'Rafah'))).toBeNull();
  });
  it('one edit on a two-digit unit, or a name within two edits → Medium', () => {
    expect(matchHomes(at('Amal building flat 12'), at('Amal building flat 13'))?.strength).toBe('medium');
    expect(matchHomes(at('Nasser tower flat 7'), at('Naser tower flat 7'))).toEqual({ strength: 'medium', reasons: ['same_area', 'name_similar', 'same_units'] });
  });
  it('sharesWith both answered raises Medium to High; one answer or "none" does not', () => {
    const a = (s?: HomeCandidate['sharesWith']) => at('Mawasi camp, Tent B-12', { sharesWith: s });
    const b = (s?: HomeCandidate['sharesWith']) => at('Mawasi camp, Tent B-21', { sharesWith: s });
    expect(matchHomes(a('related'), b('unrelated'))?.strength).toBe('high');
    expect(matchHomes(a('related'), b())?.strength).toBe('medium');
    expect(matchHomes(a('none'), b('related'))?.strength).toBe('medium');
  });
  it('findHomePairs orders each pair and limits to one household', () => {
    const list = [{ ...at('Amal building flat 7'), id: 'c' }, { ...at('Amal building flat 7'), id: 'a' }, { ...at('Other place'), id: 'b' }, { ...at('Amal bldg apt 7'), id: 'd' }];
    expect(findHomePairs(list).map((p) => `${p.a}-${p.b}`).sort()).toEqual(['a-c', 'a-d', 'c-d']);
    expect(findHomePairs(list, 'd').map((p) => `${p.a}-${p.b}`).sort()).toEqual(['a-d', 'c-d']);
  });
});
