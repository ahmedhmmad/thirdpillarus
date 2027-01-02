import { describe, expect, it } from 'vitest';
import { householdFacts, suggestionFactsKey } from './facts';

const facts = (housing: string | null, wouldRent?: boolean | null) => householdFacts({ housing, ...(wouldRent !== undefined ? { wouldRent } : {}) }, {}, []);

describe('needsRent', () => {
  it('renting, or displaced and would rent; not asked yet is unknown, never no', () => {
    expect(facts('renting').needsRent).toBe(true);
    expect(facts('displaced', true).needsRent).toBe(true);
    expect(facts('displaced', false).needsRent).toBe(false);
    expect(facts('displaced').needsRent).toBeNull();
    expect(facts(null).needsRent).toBeNull();
    expect(facts('owned', true).needsRent).toBe(false);
  });

  it('only a new answer of a displaced family changes the text a denial is remembered by', () => {
    expect(suggestionFactsKey(facts('displaced', true))).not.toBe(suggestionFactsKey(facts('displaced')));
    expect(suggestionFactsKey(facts('renting'))).toBe(JSON.stringify([null, null, null, 'renting', null, []]));
  });
});
