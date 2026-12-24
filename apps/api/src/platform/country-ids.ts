import { ForbiddenException, HttpException } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import type { PermissionName } from '@bms/shared';
import type { DB } from './db';
import { permissionDenied } from './permission';
import type { RequestCtx } from './tx';

/**
 * The countries a read covers: the asked ones, else the x-country-id country. The route guard checked only the header's country, so every
 * asked country is checked here against `allowed`, those the user holds `permission` in. The refusal says which of the two is missing:
 * the permission (the user has a role there), or access to the country at all.
 */
export function readCountries(ctx: RequestCtx, asked: string[] | undefined, header: string, permission: PermissionName, allowed: string[] | undefined): string[] {
  const ids = asked ?? [header.toLowerCase()];
  const refused = ids.filter((id) => !allowed?.includes(id));
  if (refused.length === 0) return ids;
  if (refused.every((id) => ctx.countryIds.includes(id))) throw permissionDenied(permission, true);
  throw new ForbiddenException({
    error: 'country_not_allowed',
    message: 'You do not have access to this country. Ask a Country Manager or System Admin of that country to give you a role there. If you could open it before, it may have been locked: reload the page.',
    params: {},
  });
}

/** 423 `country_locked`: nothing in the country opens until someone unlocks it. Its name is in the caller's language (Accept-Language). */
export function countryLocked(c: { name_en: string; name_ar: string }, acceptLanguage: string | string[] | undefined): HttpException {
  const countryName = /^\s*ar/i.test(String(acceptLanguage ?? '')) ? c.name_ar : c.name_en;
  return new HttpException({
    error: 'country_locked',
    message: `${countryName} is locked, so nothing in it can be opened or changed right now. A System Admin can unlock it, or a Country Manager they gave that permission. Until then, work in another country, or ask a System Admin to unlock it.`,
    params: { countryName },
  }, 423);
}

/** Nothing leaves a locked country, for any role: a System Admin, who can still read it, is refused too (423, naming it in `lang`). */
export async function refuseLockedExport(tx: Kysely<DB>, countryIds: string[], lang: 'en' | 'ar'): Promise<void> {
  const c = (await sql<{ name_en: string; name_ar: string }>`
    select name_en, name_ar from countries where id = any (${countryIds}::uuid[]) and locked_at is not null order by name_en limit 1`.execute(tx)).rows[0];
  if (!c) return;
  const countryName = lang === 'ar' ? c.name_ar : c.name_en;
  throw new HttpException({ error: 'country_locked', message: `${countryName} is locked, so nothing can be exported from it. Ask a System Admin to unlock it.`, params: { countryName } }, 423);
}
