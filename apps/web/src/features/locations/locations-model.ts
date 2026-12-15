import { isAllowedMapUrl } from '@bms/shared';

export interface LocationRow { id: string; countryId: string; name: string; address: string; directions: string | null; mapUrl: string; active: boolean; usedBy: number }
export interface LocationForm { name: string; address: string; directions: string; mapUrl: string }
export const EMPTY_LOCATION: LocationForm = { name: '', address: '', directions: '', mapUrl: '' };

/** The mockup's three notes under the map link: nothing typed, a Google Maps link, or something else. */
export const mapNote = (url: string): 'empty' | 'ok' | 'bad' => (!url.trim() ? 'empty' : isAllowedMapUrl(url) ? 'ok' : 'bad');

/** Save needs the name, the address and a valid map link (the mockup's `ok`). */
export const locationReady = (f: LocationForm): boolean => Boolean(f.name.trim() && f.address.trim() && isAllowedMapUrl(f.mapUrl));

/** "Search on Google Maps": the name and address, or the country's name when both are empty (the mockup's "Cairo, Egypt"). */
export function searchUrl(f: LocationForm, fallback: string): string {
  const query = `${f.name} ${f.address}`.trim() || fallback;
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
}

/** The create or update body: trimmed, with an empty direction left out (the API does not take an empty one). */
export function locationBody(f: LocationForm): Record<string, string> {
  const body: Record<string, string> = { name: f.name.trim(), address: f.address.trim(), mapUrl: f.mapUrl.trim() };
  if (f.directions.trim()) body.directions = f.directions.trim();
  return body;
}
