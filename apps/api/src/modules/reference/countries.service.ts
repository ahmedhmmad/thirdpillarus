import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { sql } from 'kysely';
import { CountryReachSettingsSchema, type CountryLockInput, type CountrySettingsNotice, type CountrySettingsPatch, type Page, type PageQuery } from '@bms/shared';
import { decodeCursor, toPage } from '../../platform/pagination';
import { countActiveAdmins, MIN_SYSTEM_ADMINS } from '../identity/admin-floor';
import { withTx, type RequestCtx } from '../../platform/tx';
import { MessagingError } from '../messaging/messaging.errors';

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

  /**
   * Merges the patch into the country's settings. The Messaging & public keys are checked here (each against its own schema, and the
   * quiet hours as a pair: equal start and end would mean no quiet time and no sending time at once); other keys stay free-form.
   * A saved patch can carry notices, things the Country Manager should know that do not stop the save.
   */
  updateSettings(ctx: RequestCtx, id: string, patch: CountrySettingsPatch): Promise<CountryRow & { notices: CountrySettingsNotice[] }> {
    return withTx(ctx, async (tx) => {
      const cur = (await sql<{ settings: Record<string, unknown> }>`select settings from countries where id = ${id} for update`.execute(tx)).rows[0];
      if (!cur) throw new NotFoundException('country not found');
      const shape = CountryReachSettingsSchema.shape as Record<string, { safeParse(v: unknown): { success: boolean } }>;
      for (const [key, value] of Object.entries(patch.settings)) {
        if (shape[key] && !shape[key]!.safeParse(value).success) {
          throw new MessagingError('country_setting_invalid', `The setting ${key} has a value that cannot be used. Correct it and save again. Only a System Admin can change country settings.`, { setting: key });
        }
      }
      const merged = { ...cur.settings, ...patch.settings };
      const reach = CountryReachSettingsSchema.safeParse(merged);
      const quietStart = reach.success ? reach.data.quietStart : CountryReachSettingsSchema.parse({}).quietStart;
      const quietEnd = reach.success ? reach.data.quietEnd : CountryReachSettingsSchema.parse({}).quietEnd;
      if ((patch.settings.quietStart !== undefined || patch.settings.quietEnd !== undefined) && quietStart === quietEnd) {
        throw new MessagingError('quiet_hours_invalid', 'The quiet hours start and end at the same time, so there would be no time to send in. Choose different times: an end earlier than the start means the quiet time runs overnight. Only a System Admin can change country settings.');
      }
      const r = await sql<Raw>`update countries set settings = settings || ${JSON.stringify(patch.settings)}::jsonb
        where id = ${id} returning ${COLS}`.execute(tx);
      await sql`select app.audit_business('country_settings', ${patch.reason ?? null}, ${JSON.stringify({ countryId: id, keys: Object.keys(patch.settings) })}::jsonb)`.execute(tx);
      const notices: CountrySettingsNotice[] = [];
      const budget = patch.settings.monthlyBudgetUsd;
      if (typeof budget === 'number') {
        const used = (await sql<{ micros: string }>`
          select coalesce(sum(spent_micros + reserved_micros), 0)::text as micros from messaging_budget_months
          where country_id = ${id}::uuid and month = date_trunc('month', now() at time zone 'utc')::date`.execute(tx)).rows[0]!;
        const usedUsd = Number(used.micros) / 1_000_000;
        if (budget < usedUsd) notices.push({ code: 'budget_below_spent', params: { spentUsd: Math.round(usedUsd * 100) / 100, budgetUsd: budget } });
      }
      if (patch.settings.spouseCards === true && cur.settings.spouseCards !== true) notices.push({ code: 'spouse_cards_not_retroactive', params: {} });
      return { ...toCountry(r.rows[0]!), notices };
    });
  }

  lock(ctx: RequestCtx, id: string, input: CountryLockInput): Promise<{ locked: true }> {
    return withTx(ctx, async (tx) => {
      // Before the country's row, in the order a change of someone's access takes them: the other way round the two could deadlock.
      const admins = await countActiveAdmins(tx);
      const r = await sql<{ locked_at: Date | null }>`select locked_at from countries where id = ${id} for update`.execute(tx);
      if (!r.rows[0]) throw new NotFoundException('country not found');
      if (r.rows[0].locked_at) throw new ConflictException('country is already locked');
      if (admins < MIN_SYSTEM_ADMINS) {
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
