import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { sql } from 'kysely';
import type { CountryLockInput, CountrySettingsPatch, Page, PageQuery } from '@bms/shared';
import { decodeCursor, toPage } from '../../platform/pagination';
import { countActiveAdmins, MIN_SYSTEM_ADMINS } from '../identity/admin-floor';
import { withTx, type RequestCtx } from '../../platform/tx';

export interface CountryRow {
  id: string; code: string; nameAr: string; nameEn: string; currency: string; phoneCode: string;
  timeZone: string; settings: Record<string, unknown>; lockedAt: Date | null;
}
interface Raw { id: string; code: string; name_ar: string; name_en: string; currency: string; phone_code: string; time_zone: string; settings: Record<string, unknown>; locked_at: Date | null }
const COLS = sql`id, code, name_ar, name_en, currency, phone_code, time_zone, settings, locked_at`;
const toCountry = (r: Raw): CountryRow => ({
  id: r.id, code: r.code, nameAr: r.name_ar, nameEn: r.name_en, currency: r.currency, phoneCode: r.phone_code,
  timeZone: r.time_zone, settings: r.settings, lockedAt: r.locked_at,
});

export const UNLOCK_APPROVALS_NEEDED = 2;

@Injectable()
export class CountriesService {
  /** The countries in the caller's session scope (locked ones are already absent for non-admins). */
  list(ctx: RequestCtx, q: PageQuery & { cursor?: string }): Promise<Page<CountryRow>> {
    const after = decodeCursor(q.cursor);
    return withTx(ctx, async (tx) => {
      const rows = (await sql<Raw>`select ${COLS} from countries
        where id = any(${ctx.countryIds}::uuid[]) and (${after}::uuid is null or id > ${after}::uuid)
        order by id limit ${q.limit + 1}`.execute(tx)).rows;
      return toPage(rows.map(toCountry), q);
    });
  }

  updateSettings(ctx: RequestCtx, id: string, patch: CountrySettingsPatch): Promise<CountryRow> {
    return withTx(ctx, async (tx) => {
      const r = await sql<Raw>`update countries set settings = settings || ${JSON.stringify(patch.settings)}::jsonb
        where id = ${id} returning ${COLS}`.execute(tx);
      if (!r.rows[0]) throw new NotFoundException('country not found');
      await sql`select app.audit_business('country_settings', ${patch.reason}, ${JSON.stringify({ countryId: id, keys: Object.keys(patch.settings) })}::jsonb)`.execute(tx);
      return toCountry(r.rows[0]);
    });
  }

  lock(ctx: RequestCtx, id: string, input: CountryLockInput): Promise<{ locked: true }> {
    return withTx(ctx, async (tx) => {
      const r = await sql<{ locked_at: Date | null }>`select locked_at from countries where id = ${id} for update`.execute(tx);
      if (!r.rows[0]) throw new NotFoundException('country not found');
      if (r.rows[0].locked_at) throw new ConflictException('country is already locked');
      if ((await countActiveAdmins(tx)) < MIN_SYSTEM_ADMINS) {
        throw new ConflictException(`locking needs at least ${MIN_SYSTEM_ADMINS} active system admins so the country can be unlocked`);
      }
      await sql`update countries set locked_at = now() where id = ${id}`.execute(tx);
      await sql`update country_unlock_approvals set consumed_at = now() where country_id = ${id} and consumed_at is null`.execute(tx);
      // End sessions of non-admins left with no unlocked country, immediately (SessionGuard would
      // notice within 60 s anyway). Same rule as SessionService.verdict.
      await sql`
        update sessions set ended_at = now()
        where ended_at is null and user_id in (
          select u.id from users u
          where exists (select 1 from user_country_roles r where r.user_id = u.id)
            and not exists (select 1 from user_country_roles r where r.user_id = u.id and r.role = 'system_admin')
            and not exists (select 1 from user_country_roles r join countries c on c.id = r.country_id
                            where r.user_id = u.id and c.locked_at is null))`.execute(tx);
      await sql`select app.audit_business('country_lock', ${input.reason}, ${JSON.stringify({ countryId: id })}::jsonb)`.execute(tx);
      return { locked: true } as const;
    });
  }

  /** Needs two different system admins within 24 h; the second distinct approval clears the lock. */
  unlock(ctx: RequestCtx, id: string): Promise<{ unlocked: boolean; approvals: number }> {
    return withTx(ctx, async (tx) => {
      const c = await sql<{ locked_at: Date | null }>`select locked_at from countries where id = ${id} for update`.execute(tx);
      if (!c.rows[0]) throw new NotFoundException('country not found');
      if (!c.rows[0].locked_at) throw new ConflictException('country is not locked');
      const open = await sql<{ admin_user_id: string }>`
        select distinct admin_user_id from country_unlock_approvals
        where country_id = ${id} and consumed_at is null
          and approved_at > now() - interval '24 hours' and approved_at >= ${c.rows[0].locked_at}`.execute(tx);
      if (open.rows.some((r) => r.admin_user_id === ctx.userId)) {
        throw new ConflictException('you have already approved this unlock; a different system admin must approve');
      }
      await sql`insert into country_unlock_approvals (country_id, admin_user_id) values (${id}, ${ctx.userId})`.execute(tx);
      const approvals = open.rows.length + 1;
      if (approvals < UNLOCK_APPROVALS_NEEDED) return { unlocked: false, approvals };
      await sql`update countries set locked_at = null where id = ${id}`.execute(tx);
      await sql`update country_unlock_approvals set consumed_at = now() where country_id = ${id} and consumed_at is null`.execute(tx);
      await sql`select app.audit_business('country_unlock', 'two system admins approved', ${JSON.stringify({ countryId: id })}::jsonb)`.execute(tx);
      return { unlocked: true, approvals };
    });
  }
}
