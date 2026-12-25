import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { sql } from 'kysely';
import { ALERT_LIMIT_KEYS, ALERT_LIMIT_MAX, CountryReachSettingsSchema, MisuseSettingsSchema, RETENTION_KEYS, RETENTION_LIMITS, isRetentionPeriod, type CountryLockInput, type CountrySettingsNotice, type CountrySettingsPatch, type Page, type PageQuery } from '@bms/shared';
import { decodeCursor, toPage } from '../../platform/pagination';
import { SessionService } from '../auth/session.service';
import { lockAdminSet } from '../identity/admin-floor';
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

@Injectable()
export class CountriesService {
  constructor(@Inject(SessionService) private readonly sessions: SessionService) {}

  /** The countries in the caller's session scope (locked ones are already absent for non-admins), and locked ones they may unlock. */
  list(ctx: RequestCtx, q: PageQuery & { cursor?: string }): Promise<Page<CountryRow>> {
    const after = decodeCursor(q.cursor);
    return withTx(ctx, async (tx) => {
      const rows = (await sql<Raw>`select ${COLS} from countries
        where id = any(${ctx.countryIds}::uuid[] || app.unlockable_country_ids(${ctx.userId}::uuid)) and (${after}::uuid is null or id > ${after}::uuid)
        order by id limit ${q.limit + 1}`.execute(tx)).rows;
      return toPage(rows.map(toCountry), q);
    });
  }

  /**
   * Merges the patch into the country's settings. The Messaging & public keys and the alert limits are checked here (each against its own
   * schema, and the working hours and the quiet hours as pairs: equal start and end would mean no quiet time and no sending time at once); other keys stay free-form.
   * A saved patch can carry notices, things the Country Manager should know that do not stop the save.
   */
  updateSettings(ctx: RequestCtx, id: string, patch: CountrySettingsPatch): Promise<CountryRow & { notices: CountrySettingsNotice[] }> {
    return withTx(ctx, async (tx) => {
      const cur = (await sql<{ settings: Record<string, unknown> }>`select settings from countries where id = ${id} for update`.execute(tx)).rows[0];
      if (!cur) throw new NotFoundException('country not found');
      const shape = { ...CountryReachSettingsSchema.shape, ...MisuseSettingsSchema.shape } as Record<string, { safeParse(v: unknown): { success: boolean } }>;
      for (const [key, value] of Object.entries(patch.settings)) {
        if (shape[key] && !shape[key]!.safeParse(value).success) {
          if ((ALERT_LIMIT_KEYS as readonly string[]).includes(key)) {
            const max = ALERT_LIMIT_MAX.toLocaleString('en-US');
            throw new MessagingError('alert_limit_invalid', `The alert limit ${key} must be a whole number from 1 to ${max}, so nothing was saved. Correct it and save again. Only a System Admin can change country settings.`, { setting: key, max });
          }
          throw new MessagingError('country_setting_invalid', `The setting ${key} has a value that cannot be used. Correct it and save again. Only a System Admin can change country settings.`, { setting: key });
        }
      }
      for (const key of RETENTION_KEYS) {
        if (patch.settings[key] === undefined || isRetentionPeriod(key, patch.settings[key])) continue;
        const { min, max } = RETENTION_LIMITS[key];
        throw new MessagingError('retention_setting_invalid', `The period ${key} must be a whole number from ${min} to ${max}, so nothing was saved. Correct it and save again. Only a System Admin can change country settings.`, { setting: key, min, max });
      }
      const merged = { ...cur.settings, ...patch.settings };
      const reach = CountryReachSettingsSchema.safeParse(merged);
      const quietStart = reach.success ? reach.data.quietStart : CountryReachSettingsSchema.parse({}).quietStart;
      const quietEnd = reach.success ? reach.data.quietEnd : CountryReachSettingsSchema.parse({}).quietEnd;
      if ((patch.settings.quietStart !== undefined || patch.settings.quietEnd !== undefined) && quietStart === quietEnd) {
        throw new MessagingError('quiet_hours_invalid', 'The quiet hours start and end at the same time, so there would be no time to send in. Choose different times: an end earlier than the start means the quiet time runs overnight. Only a System Admin can change country settings.');
      }
      // the limits in force afterwards, defaults included: one end sent alone can meet the other
      if (patch.settings.workStart !== undefined || patch.settings.workEnd !== undefined) {
        const at = (k: 'workStart' | 'workEnd') => MisuseSettingsSchema.shape[k].catch(MisuseSettingsSchema.parse({})[k]).parse(merged[k]);
        if (at('workStart') === at('workEnd')) {
          throw new MessagingError('work_hours_invalid', 'The working hours start and end at the same time, so nothing was saved. Choose different times: an end earlier than the start means people work through the night. Only a System Admin can change country settings.');
        }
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

  async lock(ctx: RequestCtx, id: string, input: CountryLockInput): Promise<{ locked: true }> {
    const done = await withTx(ctx, async (tx) => {
      // Before the country's row, in the order a change of someone's access takes them: the other way round the two could deadlock.
      await lockAdminSet(tx);
      const r = await sql<{ locked_at: Date | null }>`select locked_at from countries where id = ${id} for update`.execute(tx);
      if (!r.rows[0]) throw new NotFoundException('country not found');
      if (r.rows[0].locked_at) throw new ConflictException('country is already locked');
      await sql`update countries set locked_at = now() where id = ${id}`.execute(tx);
      // End sessions of non-admins left with no unlocked country, except the web session of someone who may unlock one.
      // Same rule as SessionService.verdict.
      await sql`
        update sessions set ended_at = now()
        where ended_at is null and user_id in (select app.locked_out_user_ids())
          and (device_id is not null or cardinality(app.unlockable_country_ids(user_id)) = 0)`.execute(tx);
      await sql`select app.audit_business('country_lock', ${input.reason}, ${JSON.stringify({ countryId: id })}::jsonb)`.execute(tx);
      return { locked: true } as const;
    });
    this.sessions.recheckAll();
    return done;
  }

  /** One person with country_lock is enough, the one who locked it included (owner's decision, 2026-12-23). The audit entry says who and when. */
  async unlock(ctx: RequestCtx, id: string): Promise<{ unlocked: true }> {
    const done = await withTx(ctx, async (tx) => {
      const c = await sql<{ locked_at: Date | null }>`select locked_at from countries where id = ${id} for update`.execute(tx);
      if (!c.rows[0]) throw new NotFoundException('country not found');
      if (!c.rows[0].locked_at) throw new ConflictException('country is not locked');
      await sql`update countries set locked_at = null where id = ${id}`.execute(tx);
      await sql`select app.audit_business('country_unlock', null, ${JSON.stringify({ countryId: id })}::jsonb)`.execute(tx);
      return { unlocked: true } as const;
    });
    this.sessions.recheckAll();
    return done;
  }
}
