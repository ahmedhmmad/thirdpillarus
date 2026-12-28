import { describe, expect, it } from 'vitest';
import { CHILD_NOT_YOUNGER, childrenNotYounger } from './schemas/families';

const head = { roleInHousehold: 'head', dob: '1990-01-01' };
const wife = (dob: string) => ({ roleInHousehold: 'spouse', dob });
const child = (dob: string, roleInHousehold = 'child') => ({ roleInHousehold, dob });

describe('a child of the family is younger than the parents', () => {
  it('names each child born on or before the day the head was born', () => {
    expect(childrenNotYounger('single_mother', [head, child('1985-05-05'), child('1990-01-01'), child('2015-01-01')])).toEqual([1, 2]);
  });

  it('compares with the wife too, and with two wives one of them is enough', () => {
    expect(childrenNotYounger('two_parents', [head, wife('2000-01-01'), child('1999-01-01')])).toEqual([2]);
    expect(childrenNotYounger('two_parents', [head, wife('2000-01-01'), { roleInHousehold: 'other_adult', relationToHead: 'co_wife', dob: '1991-01-01' }, child('1999-01-01')])).toEqual([]);
  });

  it('leaves out another child living with the family, caretaker families and missing dates', () => {
    expect(childrenNotYounger('two_parents', [head, wife('2000-01-01'), child('1980-01-01', 'other_child')])).toEqual([]);
    for (const type of ['kin', 'nonkin']) expect(childrenNotYounger(type, [head, child('1980-01-01')])).toEqual([]);
    expect(childrenNotYounger('single_mother', [{ ...head, dob: null }, child('1980-01-01')])).toEqual([]);
    expect(childrenNotYounger(null, [child('1980-01-01')])).toEqual([]);
  });

  it('an imported family has no family type and is checked too', () => {
    expect(childrenNotYounger(null, [head, child('1980-01-01'), child('2015-01-01')])).toEqual([1]);
  });

  it('has a message of its own', () => expect(CHILD_NOT_YOUNGER).toMatch(/younger/));
});
