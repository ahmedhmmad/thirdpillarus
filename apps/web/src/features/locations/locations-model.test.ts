import { describe, expect, it } from 'vitest';
import { EMPTY_LOCATION, locationBody, locationReady, mapNote, searchUrl } from './locations-model';

const ok = { name: 'Hall', address: '22 King Faisal St', directions: '', mapUrl: 'https://maps.app.goo.gl/abc' };

describe('map note and save gate', () => {
  it('notes empty, valid and invalid links', () => {
    expect(mapNote('')).toBe('empty');
    expect(mapNote('https://maps.google.com/?q=30.05,31.33')).toBe('ok');
    expect(mapNote('https://example.com/maps')).toBe('bad');
    expect(mapNote('http://maps.app.goo.gl/abc')).toBe('bad');
  });
  it('saving needs a name, an address and a valid link', () => {
    expect(locationReady(ok)).toBe(true);
    expect(locationReady({ ...ok, mapUrl: 'https://example.com' })).toBe(false);
    expect(locationReady({ ...ok, name: ' ' })).toBe(false);
    expect(locationReady(EMPTY_LOCATION)).toBe(false);
  });
  it('the body leaves out empty directions', () => {
    expect(locationBody(ok)).toEqual({ name: 'Hall', address: '22 King Faisal St', mapUrl: 'https://maps.app.goo.gl/abc' });
    expect(locationBody({ ...ok, directions: ' next to the pharmacy ' }).directions).toBe('next to the pharmacy');
  });
  it('an update clears emptied directions with null', () => {
    expect(locationBody(ok, true).directions).toBeNull();
    expect(locationBody(ok)).not.toHaveProperty('directions');
  });
  it('the Google Maps search uses the place, or the country when nothing is typed', () => {
    expect(searchUrl(ok, 'Egypt')).toBe('https://www.google.com/maps/search/?api=1&query=Hall%2022%20King%20Faisal%20St');
    expect(searchUrl(EMPTY_LOCATION, 'Egypt')).toContain('query=Egypt');
  });
});
