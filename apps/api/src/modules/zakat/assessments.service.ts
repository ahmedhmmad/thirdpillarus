import { Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import {
  MoneyParseError,
  assessAdult,
  assessChild,
  type Answers,
  type Assessment,
  type Prices,
  type Tri,
  type ZakatOutcome,
  type ZakatSettingsInput,
} from '@bms/shared';
import type { DB } from '../../platform/db';
import { withTx, type RequestCtx } from '../../platform/tx';
import { SettingsService, type SettingsRow } from './settings.service';
import { currentDeterminationOf } from './zakat.sql';

export type ChangeKind = 'intake' | 'change' | 'correction' | 'recheck' | 'import';

export interface DeterminationView {
  status: ZakatOutcome;
  reason: string | null;
  validFrom: string;
  validTo: string | null;
  /** True when valid_to has passed: status then reads needs_review with reason `expired`. */
  expired: boolean;
}
export interface AssessmentView {
  id: string;
  answers: Answers;
  outcome: ZakatOutcome;
  reasons: string[];
  closeToNisab: boolean;
  nisabUsdMinor: string | null;
  netWealthUsdMinor: string | null;
  settingsVersionId: string | null;
  rateIds: string[];
  kind: ChangeKind;
  detail: string | null;
  createdAt: string;
  createdBy: string | null;
}

interface PersonRow {
  id: string;
  country_id: string;
  household_id: string;
  role_in_household: string;
  age: number | null;
  family_type: string | null;
}
const isChildRow = (p: PersonRow) => (p.role_in_household === 'child' || p.role_in_household === 'other_child') && (p.age === null || p.age < 18);

interface Guardian {
  id: string;
  related: boolean;
  fatherSayyid: Tri | null;
}

export interface Outcome {
  assessment: Assessment;
  settings: SettingsRow | null;
  rateIds: string[];
}

type Result = Outcome & { assessmentId: string; determination: DeterminationView };

@Injectable()
export class AssessmentsService {
  constructor(@Inject(SettingsService) private readonly settings: SettingsService) {}

  /**
   * Assesses one person, stores the assessment, closes their open determination and opens the new one.
   * A child (child or other_child role, under 18) follows the guardian's current determination under the follow_guardian rule.
   * When an adult's determination changes, the children who follow them are re-assessed here too (kind `recheck`).
   */
  async assess(tx: Kysely<DB>, ctx: RequestCtx, personId: string, answers: Answers, kind: ChangeKind, detail?: string): Promise<Assessment> {
    return (await this.assessFull(tx, ctx, personId, answers, kind, detail)).assessment;
  }

  /** Staff endpoint: the person must belong to the request's country. */
  async record(ctx: RequestCtx, countryId: string, personId: string, answers: Answers, kind: ChangeKind, detail?: string) {
    return withTx(ctx, async (tx) => {
      const p = await sql`select 1 from persons where id = ${personId}::uuid and country_id = ${countryId}::uuid`.execute(tx);
      if (p.rows.length === 0) throw new NotFoundException('person not found');
      const r = await this.assessFull(tx, ctx, personId, answers, kind, detail);
      return { assessmentId: r.assessmentId, outcome: r.assessment.outcome, reasons: r.assessment.reasons, closeToNisab: r.assessment.closeToNisab, determination: r.determination };
    });
  }

  async history(ctx: RequestCtx, countryId: string, personId: string): Promise<{ current: DeterminationView | null; items: AssessmentView[] }> {
    return withTx(ctx, async (tx) => {
      const p = await sql`select 1 from persons where id = ${personId}::uuid and country_id = ${countryId}::uuid`.execute(tx);
      if (p.rows.length === 0) throw new NotFoundException('person not found');
      const rows = await sql<{
        id: string; answers: Answers; outcome: ZakatOutcome; reasons: string[]; close_to_nisab: boolean; nisab_usd_minor: string | null; net_wealth_usd_minor: string | null;
        settings_version_id: string | null; rate_ids: string[]; change_reason_kind: ChangeKind; change_detail: string | null; created_at: Date; created_by: string | null;
      }>`
        select id, answers, outcome, reasons, close_to_nisab, nisab_usd_minor::text, net_wealth_usd_minor::text, settings_version_id, rate_ids, change_reason_kind, change_detail,
               created_at, created_by
        from zakat_assessments where person_id = ${personId}::uuid and country_id = ${countryId}::uuid
        order by created_at desc, id desc limit 200`.execute(tx);
      return {
        current: await this.currentView(tx, personId),
        items: rows.rows.map((r) => ({
          id: r.id,
          answers: r.answers,
          outcome: r.outcome,
          reasons: r.reasons,
          closeToNisab: r.close_to_nisab,
          nisabUsdMinor: r.nisab_usd_minor,
          netWealthUsdMinor: r.net_wealth_usd_minor,
          settingsVersionId: r.settings_version_id,
          rateIds: r.rate_ids,
          kind: r.change_reason_kind,
          detail: r.change_detail,
          createdAt: r.created_at.toISOString(),
          createdBy: r.created_by,
        })),
      };
    });
  }

  /**
   * Counts the people whose current status would flip if `proposed` were the settings in force, from their stored answers.
   * Writes nothing. `ineligibleWithBalance` is 0 until balances exist (Phase 3).
   */
  async preview(ctx: RequestCtx, proposed: ZakatSettingsInput): Promise<{ becomeEligible: number; becomeIneligible: number; ineligibleWithBalance: number }> {
    return withTx(ctx, async (tx) => {
      const scope = proposed.countryId
        ? [proposed.countryId]
        : (
            await sql<{ id: string }>`
              select c.id from countries c
              where c.id = any (app.staff_country_ids())
                and not exists (select 1 from zakat_settings_versions v where v.country_id = c.id)`.execute(tx)
          ).rows.map((r) => r.id);
      const people = await sql<PersonRow & { answers: Answers; status: string | null }>`
        select p.id, p.country_id, p.household_id, p.role_in_household, hh.family_type,
               case when p.dob is null then null else date_part('year', age(current_date, p.dob))::int end as age,
               a.answers, cd.status
        from persons p
        join households hh on hh.id = p.household_id
        join lateral (select z.answers from zakat_assessments z where z.person_id = p.id order by z.created_at desc, z.id desc limit 1) a on true
        left join lateral (${currentDeterminationOf(sql`p.id`)}) cd on true
        where p.country_id = any (${scope}::uuid[]) and not p.deceased
        order by p.created_at, p.id`.execute(tx);

      const asSettings = (): SettingsRow => ({
        id: 'preview', countryId: proposed.countryId, goldNisabGrams: proposed.goldNisabGrams, silverNisabGrams: proposed.silverNisabGrams, thresholdMetal: proposed.thresholdMetal,
        priceSource: proposed.priceSource, banuHashimMayReceive: proposed.banuHashimMayReceive, reassessMonths: proposed.reassessMonths, childRule: proposed.childRule,
        reason: proposed.reason, reference: proposed.reference, effectiveFrom: new Date().toISOString(), createdAt: new Date().toISOString(),
      });
      const adultsNow = new Map<string, Assessment>();
      let becomeEligible = 0;
      let becomeIneligible = 0;
      const count = (before: string | null, after: ZakatOutcome) => {
        if (before !== 'eligible' && after === 'eligible') becomeEligible += 1;
        if (before === 'eligible' && after !== 'eligible') becomeIneligible += 1;
      };
      // Adults first: children follow the guardian's outcome under the proposed rules.
      for (const pass of ['adults', 'children'] as const) {
        for (const p of people.rows.filter((x) => isChildRow(x) === (pass === 'children'))) {
          const s = asSettings();
          const guardianOverride = pass === 'children' ? adultsNow : undefined;
          const out = await this.compute(tx, p, p.answers, s, guardianOverride);
          if (pass === 'adults') adultsNow.set(p.id, out.assessment);
          count(p.status, out.assessment.outcome);
        }
      }
      return { becomeEligible, becomeIneligible, ineligibleWithBalance: 0 };
    });
  }

  // ---- internals

  private async assessFull(tx: Kysely<DB>, ctx: RequestCtx, personId: string, answers: Answers, kind: ChangeKind, detail?: string): Promise<Result> {
    const person = await this.loadPerson(tx, personId, true);
    const settings = await this.settings.currentSettings(tx, person.country_id);
    const out = await this.compute(tx, person, answers, settings);
    const a = out.assessment;

    const before = await this.currentView(tx, personId);
    // Kept as text so microseconds survive: ordering by valid_from must be strict within one transaction.
    const t = (await sql<{ t: string }>`select clock_timestamp()::text as t`.execute(tx)).rows[0]!.t;
    const validTo = settings?.reassessMonths ? (await sql<{ v: string }>`select (${t}::timestamptz + make_interval(months => ${settings.reassessMonths}::int))::text as v`.execute(tx)).rows[0]!.v : null;

    const ins = await sql<{ id: string }>`
      insert into zakat_assessments (country_id, person_id, answers, settings_version_id, rate_ids, nisab_usd_minor, net_wealth_usd_minor, outcome, reasons, close_to_nisab,
                                     change_reason_kind, change_detail, created_at)
      values (${person.country_id}::uuid, ${personId}::uuid, ${JSON.stringify(answers)}::jsonb, ${settings?.id ?? null}::uuid, ${out.rateIds}::uuid[],
              ${a.nisabUsdMinor === null ? null : a.nisabUsdMinor.toString()}::bigint, ${a.netWealthUsdMinor === null ? null : a.netWealthUsdMinor.toString()}::bigint,
              ${a.outcome}, ${a.reasons}::text[], ${a.closeToNisab}, ${kind}, ${detail ?? null}, ${t}::timestamptz)
      returning id`.execute(tx);
    const assessmentId = ins.rows[0]!.id;

    await sql`
      update zakat_eligibility_determinations set valid_to = ${t}::timestamptz
      where person_id = ${personId}::uuid and (valid_to is null or valid_to > ${t}::timestamptz)`.execute(tx);
    const reason = a.reasons.join(',');
    await sql`
      insert into zakat_eligibility_determinations (country_id, person_id, status, reason, valid_from, valid_to, assessment_id, rate_ids, settings_version_id)
      values (${person.country_id}::uuid, ${personId}::uuid, ${a.outcome}, ${reason}, ${t}::timestamptz, ${validTo}::timestamptz, ${assessmentId}::uuid, ${out.rateIds}::uuid[],
              ${settings?.id ?? null}::uuid)`.execute(tx);

    if (a.outcome === 'needs_review') await this.createReviewItem(tx, ctx, person, assessmentId, a.reasons);

    // Children who follow this adult move with them (only when the adult's determination actually changed).
    if (!isChildRow(person) && (!before || before.status !== a.outcome || (before.reason ?? '') !== reason)) {
      await this.recheckChildren(tx, ctx, person);
    }
    return { ...out, assessmentId, determination: (await this.currentView(tx, personId))! };
  }

  /**
   * SEAM (Task 13): the `zakat_review` review item for a needs_review assessment is created here once the review_items
   * table exists (Task 13 wires it back in). Task 9 deliberately creates nothing.
   */
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- parameters are for the review-queue task that fills this seam
  private createReviewItem(_tx: Kysely<DB>, _ctx: RequestCtx, _person: PersonRow, _assessmentId: string, _reasons: string[]): Promise<void> {
    return Promise.resolve();
  }

  private async recheckChildren(tx: Kysely<DB>, ctx: RequestCtx, adult: PersonRow): Promise<void> {
    const kids = await sql<{ id: string }>`
      select id from persons
      where household_id = ${adult.household_id}::uuid and country_id = ${adult.country_id}::uuid and id <> ${adult.id}::uuid
        and role_in_household in ('child', 'other_child') and not deceased
      order by created_at, id`.execute(tx);
    for (const k of kids.rows) {
      const child = await this.loadPerson(tx, k.id, false);
      if (!isChildRow(child)) continue;
      const g = await this.resolveGuardian(tx, child);
      if (g?.id !== adult.id) continue;
      // Lock the child first, then read their newest answers inside the lock, so a concurrent correction is never overwritten.
      await this.loadPerson(tx, child.id, true);
      const prev = await this.latestAnswers(tx, child.id);
      if (!prev) continue; // never assessed: nothing to re-run yet
      await this.assessFull(tx, ctx, child.id, prev, 'recheck', `guardian:${adult.id}`);
    }
  }

  private async loadPerson(tx: Kysely<DB>, personId: string, lock: boolean): Promise<PersonRow> {
    const r = await sql<PersonRow>`
      select p.id, p.country_id, p.household_id, p.role_in_household, h.family_type,
             case when p.dob is null then null else date_part('year', age(current_date, p.dob))::int end as age
      from persons p join households h on h.id = p.household_id
      where p.id = ${personId}::uuid ${lock ? sql`for update of p` : sql``}`.execute(tx);
    if (!r.rows[0]) throw new NotFoundException('person not found');
    return r.rows[0];
  }

  private async latestAnswers(tx: Kysely<DB>, personId: string): Promise<Answers | null> {
    const r = await sql<{ answers: Answers }>`select answers from zakat_assessments where person_id = ${personId}::uuid order by created_at desc, id desc limit 1`.execute(tx);
    return r.rows[0]?.answers ?? null;
  }

  /** The parent the child lives with, else the guardian relation's person, else the unit's head as caretaker. */
  private async resolveGuardian(tx: Kysely<DB>, child: PersonRow): Promise<Guardian | null> {
    const rels = await sql<{ relation: string; related_person_id: string | null; details: { related?: boolean; sayyid?: Tri } | null; rp_household: string | null; rp_role: string | null; rp_deceased: boolean | null }>`
      select r.relation, r.related_person_id, r.details, rp.household_id as rp_household, rp.role_in_household as rp_role, rp.deceased as rp_deceased
      from person_relations r left join persons rp on rp.id = r.related_person_id
      where r.person_id = ${child.id}::uuid and r.country_id = ${child.country_id}::uuid
      order by r.created_at, r.id`.execute(tx);
    const livesWith = (r: (typeof rels.rows)[number]) => r.related_person_id !== null && r.rp_household === child.household_id && r.rp_deceased !== true;
    const parents = rels.rows.filter((r) => (r.relation === 'father' || r.relation === 'mother') && livesWith(r));
    const guardianRel = rels.rows.find((r) => r.relation === 'guardian' && livesWith(r));
    const fatherRel = rels.rows.find((r) => r.relation === 'father');

    let id: string | null = null;
    let related = child.family_type !== 'nonkin';
    const head = parents.find((r) => r.rp_role === 'head') ?? parents[0];
    if (head) {
      id = head.related_person_id;
      related = true;
    } else if (guardianRel) {
      id = guardianRel.related_person_id;
      if (typeof guardianRel.details?.related === 'boolean') related = guardianRel.details.related;
    } else {
      const h = await sql<{ id: string }>`
        select id from persons where household_id = ${child.household_id}::uuid and country_id = ${child.country_id}::uuid and role_in_household = 'head' and not deceased and id <> ${child.id}::uuid
        order by created_at, id limit 1`.execute(tx);
      id = h.rows[0]?.id ?? null;
    }
    if (!id) return null;

    // The father's Sayyid answer: his own latest answers when he is on file, else what the form recorded about him, else the child's own answer.
    let fatherSayyid: Tri | null = null;
    if (fatherRel?.related_person_id) fatherSayyid = (await this.latestAnswers(tx, fatherRel.related_person_id))?.sayyid ?? null;
    fatherSayyid ??= fatherRel?.details?.sayyid ?? null;
    return { id, related, fatherSayyid };
  }

  /** The guardian's standing as the engine reads it: expired reads needs_review. */
  private async guardianAssessment(tx: Kysely<DB>, guardianId: string): Promise<Assessment | null> {
    const r = await sql<{ outcome: ZakatOutcome; reasons: string[]; net: string | null; nisab: string | null; close: boolean; expired: boolean }>`
      select a.outcome, a.reasons, a.net_wealth_usd_minor::text as net, a.nisab_usd_minor::text as nisab, a.close_to_nisab as close, cd.expired
      from (${currentDeterminationOf(sql`${guardianId}::uuid`)}) cd join zakat_assessments a on a.id = cd.assessment_id`.execute(tx);
    const g = r.rows[0];
    if (!g) return null;
    if (g.expired) return { outcome: 'needs_review', reasons: ['expired'], netWealthUsdMinor: null, nisabUsdMinor: null, closeToNisab: false };
    return { outcome: g.outcome, reasons: g.reasons, netWealthUsdMinor: g.net === null ? null : BigInt(g.net), nisabUsdMinor: g.nisab === null ? null : BigInt(g.nisab), closeToNisab: g.close };
  }

  /** Runs the rules for one person with the given settings; writes nothing. `guardianNow` overrides stored guardian standings (the preview). */
  private async compute(tx: Kysely<DB>, p: PersonRow, answers: Answers, settings: SettingsRow | null, guardianNow?: Map<string, Assessment>): Promise<Outcome> {
    const priced = settings ? await this.prices(tx, settings, p.country_id, answers.wealth?.currency ?? null) : { prices: null, rateIds: [] };
    try {
      if (!isChildRow(p)) return { assessment: assessAdult(answers, settings, priced.prices), settings, rateIds: priced.rateIds };
      const g = await this.resolveGuardian(tx, p);
      const guardian = g ? (guardianNow?.get(g.id) ?? (await this.guardianAssessment(tx, g.id))) : null;
      const assessment = assessChild(answers, guardian, g?.fatherSayyid ?? answers.sayyid, g?.related ?? p.family_type !== 'nonkin', settings, priced.prices);
      return { assessment, settings, rateIds: priced.rateIds };
    } catch (e) {
      if (e instanceof MoneyParseError) throw e; // the global filter answers 422 validation_failed
      throw new UnprocessableEntityException({ error: 'invalid_answers', message: (e as Error).message });
    }
  }

  /**
   * Latest confirmed (not superseded) rates on or before today (UTC): XAU and XAG USD per gram, and the answers' currency
   * (1 for USD; null answers need none). Metal rates come strictly from the settings' price source (global = country_id null,
   * local = the country's own rows; no fallback). No usable threshold metal rate, or a missing currency rate, gives prices null (the engine then answers no_rate).
   */
  private async prices(tx: Kysely<DB>, s: SettingsRow, countryId: string, currency: string | null): Promise<{ prices: Prices | null; rateIds: string[] }> {
    const latest = async (code: string, local: boolean) => {
      const r = await sql<{ id: string; usd: string }>`
        select id, usd_per_unit::text as usd from rates
        where currency = ${code} and status = 'confirmed' and rate_date <= (now() at time zone 'utc')::date
          and ${local ? sql`country_id = ${countryId}::uuid` : sql`country_id is null`}
          and not exists (select 1 from rates x where x.supersedes_id = rates.id and x.status = 'confirmed')
        order by rate_date desc, created_at desc limit 1`.execute(tx);
      return r.rows[0] ?? null;
    };
    // Strictly the settings' price source: global = country_id null, local = this country's own rows. No fallback to the other.
    const local = s.priceSource === 'local';
    const gold = await latest('XAU', local);
    const silver = await latest('XAG', local);
    const threshold = s.thresholdMetal === 'gold' ? gold : silver;
    if (!threshold) return { prices: null, rateIds: [...(gold ? [gold.id] : []), ...(silver ? [silver.id] : [])] };
    const rateIds = [gold?.id, silver?.id].filter((x): x is string => Boolean(x));
    let usdPerUnit = '1';
    if (currency && currency !== 'USD') {
      const fx = await latest(currency, false);
      if (!fx) return { prices: null, rateIds };
      usdPerUnit = fx.usd;
      rateIds.push(fx.id);
    }
    // The metal that is not the threshold is never read by the engine; '0' stands in when it has no rate.
    return { prices: { goldUsdPerGram: gold?.usd ?? '0', silverUsdPerGram: silver?.usd ?? '0', usdPerUnit }, rateIds };
  }

  private async currentView(tx: Kysely<DB>, personId: string): Promise<DeterminationView | null> {
    const r = await sql<{ status: ZakatOutcome; reason: string | null; valid_from: Date; valid_to: Date | null; expired: boolean }>`
      select status, reason, valid_from, valid_to, expired from (${currentDeterminationOf(sql`${personId}::uuid`)}) c`.execute(tx);
    const d = r.rows[0];
    return d ? { status: d.status, reason: d.reason, validFrom: d.valid_from.toISOString(), validTo: d.valid_to ? d.valid_to.toISOString() : null, expired: d.expired } : null;
  }
}
