import { ConflictException, Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import type { DB } from '../../platform/db';
import { Money, normalizePhone, type AidKind, type Condition, type CurrencyCode, type FundRule, type LabelColour, type ProgramCategory, type ProgramStatus, type ProgramCountrySettings, type ProgramCountrySettingsInput, type ProgramCountrySettingsView, type ProgramFrequency, type RecipientUnit, type CreateProgramInput, type Page, type PageQuery, type PatchProgramInput, type ProgramActiveCounts, type ProgramMember, type ProgramMemberStatus, type ProgramMembersQuery, type ProgramMembersView } from '@bms/shared';
import { refuseLockedExport } from '../../platform/country-ids';
import { csvCell, csvDocument } from '../../platform/csv';
import { pgCode } from '../../platform/errors';
import { decodeCursor, toPage } from '../../platform/pagination';
import { permissionDenied } from '../../platform/permission';
import { withTx, type RequestCtx } from '../../platform/tx';
import { TagsService } from './tags.service';
import { CountryError } from './countries.errors';

/** `oneOff`: one-time aid, listed in Log assistance's One-off mode and exempt from the enrollment check (plan call 4). */
export interface ProgramRow { id: string; code: string; nameAr: string; nameEn: string; active: boolean; oneOff: boolean; chooseChildren: boolean; extraCashDetails: boolean;
  category: ProgramCategory | null; labelColour: LabelColour; aidUnit: RecipientUnit; aidKind: AidKind;
  /** `active` is status = active. */
  status: ProgramStatus; chooseAnyMember: boolean;
  /** What families see instead of the program's name; null: its own name. */
  publicNameAr: string | null; publicNameEn: string | null;
  countryIds?: string[];
  /** How it runs in each of `countryIds`. */
  settings?: ProgramCountrySettings[];
}
interface Raw {
  id: string; code: string; name_ar: string; name_en: string; active: boolean; one_off: boolean; choose_children: boolean; extra_cash_details: boolean;
  category: ProgramCategory | null; label_colour: LabelColour; aid_unit: RecipientUnit; aid_kind: AidKind;
  status: ProgramStatus; choose_any_member: boolean; public_name_ar: string | null; public_name_en: string | null;
}
const COLS = sql`id, code, name_ar, name_en, active, one_off, choose_children, extra_cash_details, category, label_colour, aid_unit, aid_kind,
  status, choose_any_member, public_name_ar, public_name_en`;
const toProgram = (r: Raw): ProgramRow => ({ id: r.id, code: r.code, nameAr: r.name_ar, nameEn: r.name_en, active: r.active, oneOff: r.one_off, chooseChildren: r.choose_children, extraCashDetails: r.extra_cash_details,
  category: r.category, labelColour: r.label_colour, aidUnit: r.aid_unit, aidKind: r.aid_kind,
  status: r.status, chooseAnyMember: r.choose_any_member, publicNameAr: r.public_name_ar, publicNameEn: r.public_name_en,
});

interface SettingsRaw { program_id: string; country_id: string; frequency: ProgramFrequency; amount_minor: string | null; currency: CurrencyCode | null; slots: number | null; start_month: number | null; end_month: number | null;
  options: string[]; fund_rule: FundRule; pay_local: boolean; pay_currency: CurrencyCode; choices: Array<string | null>; rate_date: string | null }
/** `select ... from program_countries pc`, with what a distribution would pay today: the amounts, converted when they are paid in local money. */
const SETTINGS = sql`select pc.program_id, pc.country_id, pc.frequency, pc.amount_minor::text, trim(pc.currency) as currency, pc.slots, pc.start_month, pc.end_month,
    coalesce(pc.amount_options, '{}')::text[] as options, pc.fund_rule, pc.pay_local,
    trim(case when v.convert then sc.currency else coalesce(pc.currency, sc.currency) end) as pay_currency,
    array(select (case when v.convert then app.local_amount(x.usd, sc.currency::text, r.usd_per_unit) else x.usd end)::text from unnest(b.list) with ordinality x(usd, n) order by x.n) as choices,
    to_char(r.rate_date, 'YYYY-MM-DD') as rate_date
  from program_countries pc
  join countries sc on sc.id = pc.country_id
  cross join lateral (select pc.pay_local and sc.currency <> 'USD' as convert) v
  cross join lateral (select case
      when pc.amount_options is not null then case when pc.amount_minor is null or pc.amount_minor = any (pc.amount_options) then pc.amount_options else pc.amount_minor || pc.amount_options end
      when pc.amount_minor is null then '{}'::bigint[]
      when pc.frequency = 'monthly_or_quarterly' then array[pc.amount_minor, pc.amount_minor * 3]
      else array[pc.amount_minor] end as list) b
  left join lateral app.confirmed_rate(sc.currency::text, (now() at time zone sc.time_zone)::date) r on v.convert and cardinality(b.list) > 0`;
const toSettings = (r: SettingsRaw): ProgramCountrySettings => ({
  countryId: r.country_id, frequency: r.frequency, slots: r.slots, startMonth: r.start_month, endMonth: r.end_month,
  amount: r.amount_minor === null || r.currency === null ? null : { amount: Money.fromMinor(BigInt(r.amount_minor), r.currency).toString(), currency: r.currency },
  amountOptions: r.currency === null ? [] : r.options.map((o) => ({ amount: Money.fromMinor(BigInt(o), r.currency!).toString(), currency: r.currency! })),
  fundRule: r.fund_rule, payLocal: r.pay_local,
  pay: {
    currency: r.pay_currency, rateDate: r.rate_date, rateMissing: r.choices.some((c) => c === null),
    choices: r.choices.flatMap((c) => (c === null ? [] : [Money.fromMinor(BigInt(c), r.pay_currency).toString()])),
  },
});

const programNotFound = (programId: string) => new NotFoundException({
  error: 'program_not_found', programId,
  message: 'This program does not exist. Reload the program list; it may have been removed.',
});

export type MembersLang = 'en' | 'ar';
const CSV_HEADERS: Record<MembersLang, string[]> = {
  en: ['Name', 'Family ID', 'Covers', 'Status', 'Enrolled', 'Last aid', 'Case worker'],
  ar: ['الاسم', 'رقم العائلة', 'عدد الأفراد', 'الحالة', 'تاريخ التسجيل', 'آخر مساعدة', 'مسؤول الحالة'],
};
const CSV_STATUS: Record<MembersLang, Record<ProgramMemberStatus, string>> = {
  en: { active: 'Active', waiting_list: 'Pending', completed: 'Completed', ended: 'Cancelled' },
  ar: { active: 'نشط', waiting_list: 'قيد الانتظار', completed: 'مكتمل', ended: 'ملغى' },
};

const settingsInvalid = (message: string, path: string[]) =>
  new UnprocessableEntityException({ error: 'validation_failed', message, issues: [{ code: 'custom', path, message }] });

@Injectable()
export class ProgramsService {
  constructor(@Inject(TagsService) private readonly tags: TagsService) {}

  /** In the order they were made: for the Egypt programs, the specification's order (0123). */
  list(ctx: RequestCtx, q: PageQuery & { cursor?: string }): Promise<Page<ProgramRow>> {
    const after = decodeCursor(q.cursor);
    // Without `programs` the reader is read-only (approve_applications, assistance_log or ledger_record_spend):
    // only the active programs offered in those countries.
    const all = (ctx.programsCountryIds?.length ?? 0) > 0;
    const scope = ctx.programReadCountryIds ?? [];
    return withTx(ctx, async (tx) => {
      const rows = (await sql<Raw>`select ${COLS} from programs p
        where (${after}::uuid is null or (p.created_at, p.id) > (select c.created_at, c.id from programs c where c.id = ${after}::uuid))
          and (${all}::boolean or (p.active and exists (select 1 from program_countries pc where pc.program_id = p.id and pc.country_id = any (${scope}::uuid[]))))
        order by p.created_at, p.id limit ${q.limit + 1}`.execute(tx)).rows;
      const page = toPage(rows.map(toProgram), q);
      if (page.items.length) {
        const links = await sql<SettingsRaw>`
          ${SETTINGS}
          where pc.program_id = any(${page.items.map((p) => p.id)}::uuid[]) and (${all}::boolean or pc.country_id = any (${scope}::uuid[])) order by pc.country_id`.execute(tx);
        for (const p of page.items) {
          p.settings = links.rows.filter((l) => l.program_id === p.id).map(toSettings);
          p.countryIds = p.settings.map((x) => x.countryId);
        }
      }
      return page;
    });
  }

  async create(ctx: RequestCtx, input: CreateProgramInput): Promise<ProgramRow> {
    this.requireProgramsIn(ctx, input.countryIds);
    try {
      return await withTx(ctx, async (tx) => {
        // its own colour: the one the fewest programs use
        const p = toProgram((await sql<Raw>`insert into programs (code, name_ar, name_en, status, one_off, created_by, label_colour)
          values (${input.code}, ${input.nameAr}, ${input.nameEn}, ${input.status ?? (input.active ? 'active' : 'draft')}, ${input.oneOff}, ${ctx.userId},
            (select c.k from unnest(array['plum', 'teal', 'blue', 'rose', 'green', 'navy', 'amber', 'slate']) with ordinality as c(k, n)
              order by (select count(*) from programs x where x.label_colour = c.k), c.n limit 1))
          returning ${COLS}`.execute(tx)).rows[0]!);
        for (const c of new Set(input.countryIds)) await this.attachIn(tx, ctx, p.id, c);
        return p;
      });
    } catch (e) {
      if (pgCode(e) === '23505') {
        throw new ConflictException({
          error: 'program_code_exists', code: input.code,
          message: `A program with the code "${input.code}" already exists. Choose a different code for the new program.`,
        });
      }
      throw e;
    }
  }

  /** What every country shares; a field left out is kept (the row audit trigger records the change). */
  patch(ctx: RequestCtx, programId: string, input: PatchProgramInput): Promise<ProgramRow> {
    return withTx(ctx, async (tx) => {
      const names = input.publicNameEn !== undefined;
      const r = await sql<Raw>`update programs set one_off = coalesce(${input.oneOff ?? null}::boolean, one_off),
        choose_children = coalesce(${input.chooseChildren ?? null}::boolean, choose_children),
        extra_cash_details = coalesce(${input.extraCashDetails ?? null}::boolean, extra_cash_details),
        name_ar = coalesce(${input.nameAr ?? null}, name_ar), name_en = coalesce(${input.nameEn ?? null}, name_en),
        status = coalesce(${input.status ?? null}, status), active = coalesce(${input.status ? null : input.active ?? null}::boolean, active),
        choose_any_member = coalesce(${input.chooseChildren ?? null}::boolean, choose_children) and coalesce(${input.chooseAnyMember ?? null}::boolean, choose_any_member),
        public_name_ar = case when ${names}::boolean then ${input.publicNameAr ?? null}::text else public_name_ar end,
        public_name_en = case when ${names}::boolean then ${input.publicNameEn ?? null}::text else public_name_en end, category = coalesce(${input.category ?? null}, category),
        label_colour = coalesce(${input.labelColour ?? null}, label_colour), aid_unit = coalesce(${input.aidUnit ?? null}, aid_unit),
        aid_kind = coalesce(${input.aidKind ?? null}, aid_kind)
        where id = ${programId}::uuid returning ${COLS}`.execute(tx);
      if (!r.rows[0]) throw programNotFound(programId);
      // the frequency per country says the same (0092 keeps one_off in step the other way), so it needs the permission in every country
      if (input.oneOff !== undefined) {
        this.requireProgramsIn(ctx, (await sql<{ id: string }>`select id from countries`.execute(tx)).rows.map((c) => c.id));
        await sql`update program_countries set frequency = ${input.oneOff ? 'one_time' : 'monthly'}
          where program_id = ${programId}::uuid and (frequency = 'one_time') <> ${input.oneOff}::boolean`.execute(tx);
      }
      return toProgram(r.rows[0]);
    });
  }

  /** One program in one country: frequency, amount, places, months and the distribution schedule. */
  countrySettings(ctx: RequestCtx, programId: string, countryId: string): Promise<ProgramCountrySettingsView> {
    return withTx(ctx, (tx) => this.settingsIn(tx, programId, countryId));
  }

  private async settingsIn(tx: Kysely<DB>, programId: string, countryId: string): Promise<ProgramCountrySettingsView> {
    const r = (await sql<SettingsRaw>`${SETTINGS} where pc.program_id = ${programId}::uuid and pc.country_id = ${countryId}::uuid`.execute(tx)).rows[0];
    if (!r) {
      throw new NotFoundException({
        error: 'program_not_offered', message: 'This program is not offered in this country, so it has no settings there. A System Admin can offer it from Program settings.',
      });
    }
    const s = (await sql<{
      active: boolean; first_month: number; day: number; on_date: string | null; start_time: string | null; end_time: string | null; location_id: string; location_name: string;
      location_active: boolean; fund_rule: FundRule; late_days: number; days_before: number; add_families: boolean; quarterly: boolean; created_months: string[];
    }>`select s.active, s.first_month, s.day, to_char(s.on_date, 'YYYY-MM-DD') as on_date, to_char(s.start_time, 'HH24:MI') as start_time, to_char(s.end_time, 'HH24:MI') as end_time,
          s.location_id, l.name as location_name, l.active as location_active, s.fund_rule, s.late_days, s.days_before, s.add_families, s.quarterly,
          array(select to_char(q.period, 'YYYY-MM') from distribution_schedule_runs q where q.schedule_id = s.id and q.distribution_id is not null and q.period >= date_trunc('month', now() - interval '1 day')::date order by q.period) as created_months
        from distribution_schedules s join locations l on l.id = s.location_id
        where s.program_id = ${programId}::uuid and s.country_id = ${countryId}::uuid`.execute(tx)).rows[0];
    return {
      ...toSettings(r),
      schedule: s ? {
        active: s.active, firstMonth: s.first_month, day: s.day, onDate: s.on_date, startTime: s.start_time, endTime: s.end_time, locationId: s.location_id,
        locationName: s.location_name, locationActive: s.location_active, fundRule: s.fund_rule, lateDays: s.late_days, daysBefore: s.days_before, addFamilies: s.add_families, quarterly: s.quarterly, createdMonths: s.created_months,
      } : null,
    };
  }

  /** Saves them together. `schedule: null` switches an existing schedule off (what it already created stays). `lang` names its distributions. */
  putCountrySettings(ctx: RequestCtx, programId: string, countryId: string, input: ProgramCountrySettingsInput, lang: MembersLang): Promise<ProgramCountrySettingsView> {
    return withTx(ctx, async (tx) => {
      const minor = input.amount ? Money.parse(input.amount.amount, input.amount.currency).minor : null;
      if (minor !== null && minor <= 0n) throw settingsInvalid('The amount must be greater than zero, or empty when it is set per distribution.', ['amount']);
      const cur = await this.settingsIn(tx, programId, countryId); // 404 when not offered there
      const given = input.amountOptions ?? cur.amountOptions;
      const options = [...new Set(given.map((o) => Money.parse(o.amount, o.currency).minor))].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      if (options.some((o) => o <= 0n)) throw settingsInvalid('Every preset amount must be greater than zero.', ['amountOptions']);
      const currency = input.amount?.currency ?? given[0]?.currency ?? null;
      if (given.some((o) => o.currency !== currency)) throw settingsInvalid('The amount and the preset amounts must use the same currency.', ['amountOptions']);
      const payLocal = input.payLocal ?? cur.payLocal;
      if (payLocal && currency !== null && currency !== 'USD') {
        throw settingsInvalid('Amounts paid in the local currency at the exchange rate are set in US dollars. Choose USD, or switch off "Pay in the local currency".', ['payLocal']);
      }
      // the program's fund and its schedule's are one setting
      const fundRule = input.fundRule ?? input.schedule?.fundRule ?? cur.fundRule;
      await sql`update program_countries set frequency = ${input.frequency}, amount_minor = ${minor === null ? null : minor.toString()}::bigint, currency = ${currency},
          amount_options = ${options.length ? options.map(String) : null}::bigint[], fund_rule = ${fundRule}, pay_local = ${payLocal},
          slots = ${input.slots}, start_month = ${input.startMonth}, end_month = ${input.endMonth}
        where program_id = ${programId}::uuid and country_id = ${countryId}::uuid`.execute(tx);
      const s = input.schedule;
      if (!s) {
        await sql`update distribution_schedules set active = false, updated_at = now() where program_id = ${programId}::uuid and country_id = ${countryId}::uuid and active`.execute(tx);
      } else {
        const loc = (await sql<{ active: boolean }>`select active from locations where id = ${s.locationId}::uuid and country_id = ${countryId}::uuid`.execute(tx)).rows[0];
        if (!loc) throw new NotFoundException({ error: 'location_not_found', message: 'This location does not exist in this country. Reload the list; it may belong to another country.' });
        if (s.active && !loc.active) {
          throw settingsInvalid('This location is closed, so the schedule cannot use it. Pick an open location, or reopen it on the Locations page first.', ['schedule', 'locationId']);
        }
        await sql`insert into distribution_schedules (program_id, country_id, active, first_month, day, on_date, start_time, end_time, location_id, fund_rule, late_days, days_before, add_families, quarterly, title_lang)
          values (${programId}::uuid, ${countryId}::uuid, ${s.active}, ${s.firstMonth}, ${s.day}, ${s.onDate}::date, ${s.startTime}::time, ${s.endTime}::time, ${s.locationId}::uuid, ${fundRule}, ${s.lateDays}, ${s.daysBefore}, ${s.addFamilies}, ${s.quarterly}, ${lang})
          on conflict (program_id, country_id) do update set active = excluded.active, first_month = excluded.first_month, day = excluded.day, on_date = excluded.on_date,
            start_time = excluded.start_time, end_time = excluded.end_time, location_id = excluded.location_id, fund_rule = excluded.fund_rule, late_days = excluded.late_days,
            days_before = excluded.days_before, add_families = excluded.add_families, quarterly = excluded.quarterly, title_lang = excluded.title_lang, updated_at = now()`.execute(tx);
      }
      return this.settingsIn(tx, programId, countryId);
    });
  }

  /**
   * "Duplicate program": the same settings, rules, partners and countries under a new name, never its enrollments. Only the countries
   * where the caller holds `programs`: offering a program needs the permission there. The copy starts
   * inactive with its schedules off, so nothing uses it before a System Admin has named it and switched it on.
   */
  duplicate(ctx: RequestCtx, programId: string): Promise<ProgramRow> {
    return withTx(ctx, async (tx) => {
      const src = (await sql<{ code: string }>`select code from programs where id = ${programId}::uuid for update`.execute(tx)).rows[0];
      if (!src) throw programNotFound(programId);
      const base = src.code.slice(0, 32);
      const taken = new Set((await sql<{ code: string }>`select code from programs where left(code, ${base.length}) = ${base}`.execute(tx)).rows.map((r) => r.code));
      let code = `${base}_copy`;
      for (let n = 2; taken.has(code); n += 1) code = `${base}_copy${n}`;
      const p = toProgram((await sql<Raw>`insert into programs (code, name_ar, name_en, active, one_off, choose_children, extra_cash_details, category, label_colour, aid_unit, aid_kind, choose_any_member, public_name_ar, public_name_en, created_by)
        select ${code}, left(name_ar, 190) || ' (نسخة)', left(name_en, 190) || ' (copy)', false,
          -- one-off only while every country it is offered in runs it one time (0092), and the copy may have fewer countries
          coalesce((select bool_and(c.frequency = 'one_time') from program_countries c where c.program_id = programs.id and c.country_id = any (${ctx.programsCountryIds ?? []}::uuid[])), one_off),
          choose_children, extra_cash_details, category, label_colour, aid_unit, aid_kind, choose_any_member, public_name_ar, public_name_en, ${ctx.userId}::uuid
        from programs where id = ${programId}::uuid returning ${COLS}`.execute(tx)).rows[0]!);
      await sql`insert into program_countries (program_id, country_id, frequency, amount_minor, currency, slots, start_month, end_month, amount_options, fund_rule, pay_local, created_by)
        select ${p.id}::uuid, country_id, frequency, amount_minor, currency, slots, start_month, end_month, amount_options, fund_rule, pay_local, ${ctx.userId}::uuid from program_countries
        where program_id = ${programId}::uuid and country_id = any (${ctx.programsCountryIds ?? []}::uuid[])`.execute(tx);
      await sql`insert into program_partners (program_id, partner_id) select ${p.id}::uuid, partner_id from program_partners where program_id = ${programId}::uuid`.execute(tx);
      await sql`insert into distribution_schedules (program_id, country_id, active, first_month, day, on_date, start_time, end_time, location_id, fund_rule, late_days, days_before, add_families, quarterly, title_lang)
        select ${p.id}::uuid, country_id, false, first_month, day, on_date, start_time, end_time, location_id, fund_rule, late_days, days_before, add_families, quarterly, title_lang
        from distribution_schedules where program_id = ${programId}::uuid and country_id = any (${ctx.programsCountryIds ?? []}::uuid[])`.execute(tx);
      const rules = (await sql<{ rules: Condition[] }>`select rules from program_rules where program_id = ${programId}::uuid`.execute(tx)).rows[0]?.rules ?? [];
      // a rule about this program itself ("not enrolled in it") is about the copy now
      if (rules.length) await this.tags.saveProgramRules(tx, ctx, p.id, rules.map((c) => (c.value === programId ? { ...c, value: p.id } : c)));
      return p;
    });
  }

  attachCountry(ctx: RequestCtx, programId: string, countryId: string): Promise<{ ok: true }> {
    this.requireProgramsIn(ctx, [countryId]);
    return withTx(ctx, (tx) => this.attachIn(tx, ctx, programId, countryId));
  }

  /**
   * Stops offering a program in a country. Refused while something of it is going on there: families in it or waiting, a distribution that is
   * not closed, or a schedule that is on. What was given stays, and so do the enrollments that ended.
   */
  detachCountry(ctx: RequestCtx, programId: string, countryId: string): Promise<{ ok: true }> {
    this.requireProgramsIn(ctx, [countryId]);
    return withTx(ctx, async (tx) => {
      const p = (await sql<{ name_en: string }>`select p.name_en from program_countries pc join programs p on p.id = pc.program_id
        where pc.program_id = ${programId}::uuid and pc.country_id = ${countryId}::uuid for update of pc`.execute(tx)).rows[0];
      if (!p) return { ok: true } as const;
      const use = (await sql<{ families: number; distributions: number; scheduled: boolean }>`select
          (select count(distinct household_id)::int from enrollments where program_id = ${programId}::uuid and country_id = ${countryId}::uuid and status in ('active', 'waiting_list')) as families,
          (select count(*)::int from distributions where program_id = ${programId}::uuid and country_id = ${countryId}::uuid and status in ('pending', 'scheduled')) as distributions,
          exists (select 1 from distribution_schedules where program_id = ${programId}::uuid and country_id = ${countryId}::uuid and active) as scheduled`.execute(tx)).rows[0]!;
      if (use.families > 0 || use.distributions > 0) {
        throw new CountryError('program_in_use', `${p.name_en} cannot be taken out of this country yet: ${use.families} families are in it or waiting, and ${use.distributions} distributions are not closed. End those enrollments, and close or cancel those distributions, then try again.`,
          { programName: p.name_en, families: use.families, distributions: use.distributions });
      }
      if (use.scheduled) {
        throw new CountryError('program_schedule_on', `${p.name_en} still makes distributions in this country by itself. Turn its schedule off in the program settings, then try again.`, { programName: p.name_en });
      }
      await sql`select app.drop_program_country(${programId}::uuid, ${countryId}::uuid)`.execute(tx);
      await sql`delete from program_countries where program_id = ${programId}::uuid and country_id = ${countryId}::uuid`.execute(tx);
      return { ok: true } as const;
    });
  }

  /** Programs are shared, but offering one in a country needs the permission there (it can now be given in one country only). */
  private requireProgramsIn(ctx: RequestCtx, countryIds: string[]): void {
    if (countryIds.some((c) => !(ctx.programsCountryIds ?? []).includes(c))) throw permissionDenied('programs', true);
  }

  private async attachIn(tx: Kysely<DB>, ctx: RequestCtx, programId: string, countryId: string): Promise<{ ok: true }> {
    if (!(await sql`select 1 from programs where id = ${programId}`.execute(tx)).rows.length) throw new NotFoundException('program not found');
    if (!(await sql`select 1 from countries where id = ${countryId}`.execute(tx)).rows.length) throw new NotFoundException('country not found');
    await sql`insert into program_countries (program_id, country_id, created_by) values (${programId}, ${countryId}, ${ctx.userId})
      on conflict (program_id, country_id) do nothing`.execute(tx);
    return { ok: true };
  }

  /**
   * The households enrolled in a program in one country (one row each: their current enrollment, else the latest), by name.
   * Row security limits the rows to the caller's countries. `lastAidOn` is the latest recorded aid under this program.
   */
  members(ctx: RequestCtx, programId: string, countryId: string, filter: ProgramMembersQuery, lang: MembersLang): Promise<ProgramMembersView> {
    return withTx(ctx, (tx) => this.membersIn(tx, programId, countryId, filter, lang));
  }

  /**
   * Places taken in the country, per program: families with an active enrollment. A program that gives aid to each child counts children
   * instead: the one the enrollment names, or those chosen at Program fit (one, while nobody has chosen). A chosen child frees the place
   * on turning 18, unless the program is for any member of the family.
   */
  activeCounts(ctx: RequestCtx, countryId: string): Promise<ProgramActiveCounts> {
    return withTx(ctx, async (tx) => {
      const r = await sql<{ program_id: string; n: number }>`
        select x.program_id, sum(x.n)::int as n from (
          select e.program_id, case when p.aid_unit = 'household' then 1 else greatest(
              case when p.choose_children and exists (select 1 from program_fit_decisions d where d.household_id = e.household_id and d.program_id = e.program_id and cardinality(d.child_person_ids) > 0) then 0 else 1 end, (
              select count(*) from persons q where q.household_id = e.household_id and not q.deceased and (
                q.id = any (array_agg(e.person_id))
                or bool_or(e.person_id is null) and case when p.choose_children
                     then exists (select 1 from program_fit_decisions d where d.household_id = e.household_id and d.program_id = e.program_id and q.id = any (d.child_person_ids))
                       and (p.choose_any_member or q.dob is null or q.dob > (now() - interval '18 years')::date)
                     else q.role_in_household in ('child', 'other_child') and (q.dob is null or q.dob > (now() - interval '18 years')::date) end))) end as n
            from enrollments e join programs p on p.id = e.program_id
           where e.country_id = ${countryId}::uuid and e.status = 'active' group by e.program_id, e.household_id, p.aid_unit, p.choose_children, p.choose_any_member) x
        group by x.program_id`.execute(tx);
      return { counts: Object.fromEntries(r.rows.map((x) => [x.program_id, x.n])) };
    });
  }

  private async membersIn(tx: Kysely<DB>, programId: string, countryId: string, { status, q }: ProgramMembersQuery, lang: MembersLang): Promise<ProgramMembersView> {
    {
      const p = (await sql<Raw>`select ${COLS} from programs where id = ${programId}::uuid`.execute(tx)).rows[0];
      if (!p) throw programNotFound(programId);
      const counts = (await sql<ProgramMembersView['counts']>`
        select count(distinct household_id)::int as "all",
               count(distinct household_id) filter (where status = 'active')::int as active,
               count(distinct household_id) filter (where status = 'waiting_list')::int as waiting_list,
               count(distinct household_id) filter (where status = 'completed')::int as completed,
               count(distinct household_id) filter (where status = 'ended')::int as ended
          from enrollments where program_id = ${programId}::uuid and country_id = ${countryId}::uuid`.execute(tx)).rows[0]!;
      const phoneCode = q ? (await sql<{ phone_code: string }>`select phone_code from countries where id = ${countryId}::uuid`.execute(tx)).rows[0]?.phone_code : undefined;
      const phone = q ? normalizePhone(q, phoneCode) : null;
      const match = q
        ? sql`(position(lower(${q}::text) in lower(coalesce(hd.name_ar, ''))) > 0 or position(lower(${q}::text) in lower(coalesce(hd.name_en, ''))) > 0
               or position(upper(${q}::text) in coalesce(h.ref_code, '')) > 0
               or exists (select 1 from persons cp join person_contacts c on c.person_id = cp.id join phone_numbers n on n.id = c.phone_number_id
                           where cp.household_id = h.id and n.e164 = ${phone}::text))`
        : sql`true`;
      const rows = (await sql<{
        household_id: string; ref_code: string | null; name_ar: string | null; name_en: string | null; covers: number; status: ProgramMemberStatus;
        enrolled_on: string; last_aid_on: string | null; case_worker_ar: string | null; case_worker_en: string | null;
      }>`select x.household_id, h.ref_code, hd.name_ar, hd.name_en, x.status, x.enrolled_on,
              (select count(*)::int from persons m where m.household_id = h.id and not m.deceased) as covers,
              (select to_char(max(a.event_date), 'YYYY-MM-DD') from assistance_events a
                where a.household_id = h.id and a.program_id = ${programId}::uuid and a.status = 'recorded' and a.reverses_event_id is null) as last_aid_on,
              u.name_ar as case_worker_ar, u.name_en as case_worker_en
         from (select distinct on (e.household_id) e.household_id, e.status, to_char(e.started_on, 'YYYY-MM-DD') as enrolled_on
                 from enrollments e
                where e.program_id = ${programId}::uuid and e.country_id = ${countryId}::uuid and (${status ?? null}::text is null or e.status = ${status ?? null}::text)
                order by e.household_id, (e.status in ('active', 'waiting_list')) desc, e.started_on desc, e.created_at desc, e.id) x
         join households h on h.id = x.household_id
         left join lateral (select p.name_ar, p.name_en from persons p where p.household_id = h.id and p.role_in_household = 'head'
                             order by p.created_at, p.id limit 1) hd on true
         left join users u on u.id = h.case_worker_id
        where ${match}
        order by coalesce(hd.name_ar, hd.name_en) collate "ar-x-icu", h.id`.execute(tx)).rows;
      const pick = (ar: string | null, en: string | null) => (lang === 'ar' ? ar ?? en : en ?? ar);
      return {
        program: { id: p.id, nameEn: p.name_en, nameAr: p.name_ar, activeCount: counts.active },
        counts,
        rows: rows.map((r): ProgramMember => ({
          householdId: r.household_id, familyId: r.ref_code, name: pick(r.name_ar, r.name_en) ?? '', covers: r.covers, status: r.status,
          enrolledOn: r.enrolled_on, lastAidOn: r.last_aid_on, caseWorker: pick(r.case_worker_ar, r.case_worker_en),
        })),
      };
    }
  }

  /** The members as CSV (BOM, CRLF; headers in `lang`). No phone and no ID numbers. Audited. Names and case workers are untrusted text. */
  async membersCsv(ctx: RequestCtx, programId: string, countryId: string, filter: ProgramMembersQuery, lang: MembersLang): Promise<{ body: string; code: string }> {
    // One transaction: the audited row count is the count of the rows sent.
    const { view, code: prog } = await withTx(ctx, async (tx) => {
      await refuseLockedExport(tx, [countryId], lang);
      const view = await this.membersIn(tx, programId, countryId, filter, lang);
      const code = (await sql<{ code: string }>`select code from programs where id = ${programId}::uuid`.execute(tx)).rows[0]!.code;
      // never the search text: it can be a name or a phone
      await sql`select app.audit_business('program_members_exported', null, ${JSON.stringify({ programId, countryId, status: filter.status ?? null, ...(filter.q ? { q: true } : {}), rows: view.rows.length })}::jsonb)`.execute(tx);
      return { view, code };
    });
    const lines = [CSV_HEADERS[lang].map((x) => csvCell(x)).join(',')];
    for (const r of view.rows) {
      lines.push([
        csvCell(r.name, true), csvCell(r.familyId ?? '', true), String(r.covers), CSV_STATUS[lang][r.status], r.enrolledOn, r.lastAidOn ?? '', csvCell(r.caseWorker ?? '', true),
      ].join(','));
    }
    return { body: csvDocument(lines), code: prog };
  }
}
