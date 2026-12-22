import { ForbiddenException } from '@nestjs/common';

/**
 * The countries a read covers: the asked ones, else the x-country-id country. The route guard checked only the header's country, so every
 * asked country is checked here against those the user holds the permission in.
 */
export function readCountries(asked: string[] | undefined, header: string, allowed: string[] | undefined): string[] {
  const ids = asked ?? [header.toLowerCase()];
  if (ids.some((id) => !allowed?.includes(id))) {
    throw new ForbiddenException({ error: 'country_not_allowed', message: 'You do not have access to this country. Ask a Country Manager or System Admin of that country to give you a role there.', params: {} });
  }
  return ids;
}
