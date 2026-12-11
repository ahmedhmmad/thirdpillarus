import { Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import {
  MoneyParseError,
  assessAdult,
  assessChild,
  isChildPerson,
  resolveGuardian,
  type Guardian,
  type RelationRow,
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
import { closeSupersededZakatReview, openReviewItem } from '../families/review-items';
import { currentDeterminationOf } from './zakat.sql';

/** valid_to of a reviewer's eligible decision when the settings have no reassessment interval. */
const REVIEW_DEFAULT_MONTHS = 12;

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
const isChildRow = (p: PersonRow) => isChildPerson(p.role_in_household, p.age);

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

    if (a.outcome === 'needs_review') await this.createReviewItem(tx, person, assessmentId);
    else await closeSupersededZakatReview(tx, personId, assessmentId);

    // Children who follow this adult move with them (only when the adult's determination actually changed).
    if (!isChildRow(person) && (!before || before.status !== a.outcome || (before.reason ?? '') !== reason)) {
      await this.recheckChildren(tx, ctx, person);
    }
    return { ...out, assessmentId, determination: (await this.currentView(tx, personId))! };
  }

  /** Opens the `zakat_review` item for a needs_review assessment, or reuses the person's open one (review_items: one open per person). */
  private async createReviewItem(tx: Kysely<DB>, person: PersonRow, assessmentId: string): Promise<void> {
    await openReviewItem(tx, 'zakat_review', { countryId: person.country_id, householdId: person.household_id, personId: person.id, assessmentId });
  }

  /**
   * A Sharia reviewer's decision: a staff reassessment. Writes an assessment (kind change, the person's latest answers, the reviewer's
   * outcome and reason), closes the open determination and opens the new one, whose valid_to follows the settings in force exactly as
   * an ordinary assessment's does. Followers of an adult move with them. Returns the assessment id and the new determination.
   */
  async decideReview(tx: Kysely<DB>, ctx: RequestCtx, personId: string, outcome: Exclude<ZakatOutcome, 'needs_review'>, reason: string): Promise<{ assessmentId: string; determination: DeterminationView }> {
    const person = await this.loadPerson(tx, personId, true);
    const answers = await this.latestAnswers(tx, personId);
    if (!answers) throw new UnprocessableEntityException({ error: 'no_assessment', message: 'The person has no assessment to review' });
    const settings = await this.settings.currentSettings(tx, person.country_id);
    // Review Focus 2: with no settings version in force nobody is shown eligible, a reviewer's decision included.
    if (outcome === 'eligible' && !settings) throw new UnprocessableEntityException({ error: 'no_settings', message: 'No zakat settings are in force for this country' });
    const before = await this.currentView(tx, personId);
    const t = (await sql<{ t: string }>`select clock_timestamp()::text as t`.execute(tx)).rows[0]!.t;
    // An eligible decision always ends: the settings' reassess months, or ONE YEAR (REVIEW_DEFAULT_MONTHS) when they are ad hoc, so it
    // can never outlive the settings and the expiry sends the person back to review. Not-eligible follows the settings as an assessment does.
    const months = settings?.reassessMonths ?? (outcome === 'eligible' ? REVIEW_DEFAULT_MONTHS : null);
    const validTo = months ? (await sql<{ v: string }>`select (${t}::timestamptz + make_interval(months => ${months}::int))::text as v`.execute(tx)).rows[0]!.v : null;
    const reasons = ['sharia_review'];
    const ins = await sql<{ id: string }>`
      insert into zakat_assessments (country_id, person_id, answers, settings_version_id, rate_ids, outcome, reasons, close_to_nisab, change_reason_kind, change_detail, created_at)
      values (${person.country_id}::uuid, ${personId}::uuid, ${JSON.stringify(answers)}::jsonb, ${settings?.id ?? null}::uuid, '{}'::uuid[], ${outcome}, ${reasons}::text[], false, 'change', ${reason}, ${t}::timestamptz)
      returning id`.execute(tx);
    const assessmentId = ins.rows[0]!.id;
    await sql`
      update zakat_eligibility_determinations set valid_to = ${t}::timestamptz
      where person_id = ${personId}::uuid and (valid_to is null or valid_to > ${t}::timestamptz)`.execute(tx);
    await sql`
      insert into zakat_eligibility_determinations (country_id, person_id, status, reason, valid_from, valid_to, assessment_id, rate_ids, settings_version_id)
      values (${person.country_id}::uuid, ${personId}::uuid, ${outcome}, ${reasons.join(',')}, ${t}::timestamptz, ${validTo}::timestamptz, ${assessmentId}::uuid, '{}'::uuid[], ${settings?.id ?? null}::uuid)`.execute(tx);
    if (!isChildRow(person) && (!before || before.status !== outcome || (before.reason ?? '') !== reasons.join(','))) await this.recheckChildren(tx, ctx, person);
    return { assessmentId, determination: (await this.currentView(tx, personId))! };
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

  /** Loads the child's relations and hands them to the shared guardian rules (the worker's recheck uses the same ones). */
  private async resolveGuardian(tx: Kysely<DB>, child: PersonRow): Promise<Guardian | null> {
    const rels = await sql<{ relation: RelationRow['relation']; related_person_id: string | null; details: RelationRow['details']; rp_household: string | null; rp_role: string | null; rp_deceased: boolean | null }>`
      select r.relation, r.related_person_id, r.details, rp.household_id as rp_household, rp.role_in_household as rp_role, rp.deceased as rp_deceased
      from person_relations r left join persons rp on rp.id = r.related_person_id
      where r.person_id = ${child.id}::uuid and r.country_id = ${child.country_id}::uuid
      order by r.created_at, r.id`.execute(tx);
    const relations: RelationRow[] = rels.rows.map((r) => ({
      relation: r.relation, relatedPersonId: r.related_person_id, details: r.details, relatedHouseholdId: r.rp_household, relatedRole: r.rp_role, relatedDeceased: r.rp_deceased,
    }));
    const h = await sql<{ id: string }>`
      select id from persons where household_id = ${child.household_id}::uuid and country_id = ${child.country_id}::uuid and role_in_household = 'head' and not deceased and id <> ${child.id}::uuid
      order by created_at, id limit 1`.execute(tx);
    const fatherRel = relations.find((r) => r.relation === 'father');
    const fatherSayyid = fatherRel?.relatedPersonId ? ((await this.latestAnswers(tx, fatherRel.relatedPersonId))?.sayyid ?? null) : null;
    return resolveGuardian({ id: child.id, householdId: child.household_id, familyType: child.family_type }, relations, h.rows[0]?.id ?? null, fatherSayyid);
  }

  /** The guardian's standing as the engine reads it (app.zakat_standing_scoped; the worker's recheck reads the same rule through app.zakat_standing): expired reads needs_review. */
  private async guardianAssessment(tx: Kysely<DB>, guardianId: string): Promise<Assessment | null> {
    const r = await sql<{ outcome: ZakatOutcome; reasons: string[]; net: string | null; nisab: string | null; close: boolean }>`
      select outcome, reasons, net, nisab, close from app.zakat_standing_scoped(${guardianId}::uuid)`.execute(tx);
    const g = r.rows[0];
    if (!g) return null;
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
   * Prices from app.zakat_prices, the one copy of the rate rules (the worker's recheck calls it too): latest confirmed, not superseded rates
   * on or before today (UTC), metals STRICTLY from the settings' price source with no fallback, the answers' currency from the global rates.
   * No usable threshold metal rate, or a missing currency rate, gives prices null (the engine then answers no_rate).
   */
  private async prices(tx: Kysely<DB>, s: SettingsRow, countryId: string, currency: string | null): Promise<{ prices: Prices | null; rateIds: string[] }> {
    const r = await sql<{ ok: boolean; gold_usd: string | null; silver_usd: string | null; usd_per_unit: string | null; rate_ids: string[] }>`
      select * from app.zakat_prices(${countryId}::uuid, ${s.priceSource}, ${s.thresholdMetal}, ${currency})`.execute(tx);
    const x = r.rows[0]!;
    if (!x.ok) return { prices: null, rateIds: x.rate_ids };
    return { prices: { goldUsdPerGram: x.gold_usd!, silverUsdPerGram: x.silver_usd!, usdPerUnit: x.usd_per_unit! }, rateIds: x.rate_ids };
  }

  private async currentView(tx: Kysely<DB>, personId: string): Promise<DeterminationView | null> {
    const r = await sql<{ status: ZakatOutcome; reason: string | null; valid_from: Date; valid_to: Date | null; expired: boolean }>`
      select status, reason, valid_from, valid_to, expired from (${currentDeterminationOf(sql`${personId}::uuid`)}) c`.execute(tx);
    const d = r.rows[0];
    return d ? { status: d.status, reason: d.reason, validFrom: d.valid_from.toISOString(), validTo: d.valid_to ? d.valid_to.toISOString() : null, expired: d.expired } : null;
  }
}
