import { randomUUID } from 'node:crypto';
import { sql, type Kysely } from 'kysely';
import {
  STAFF_EMAIL_ZAKAT_CHANGES,
  assessAdult,
  assessChild,
  isChildPerson,
  resolveGuardian,
  type Answers,
  type Assessment,
  type Prices,
  type RelationRow,
  type Tri,
  type ZakatRecheckReason,
  type ZakatSettings,
} from '@bms/shared';

export interface RecheckDeps {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: Kysely<any>;
  /** Public URL of the web app, for the link in the staff email. */
  baseUrl: string;
  /** Hands a queued outbox row to the email.send queue. */
  enqueueEmail(outboxId: string): Promise<void>;
}

interface Candidate {
  person_id: string;
  country_id: string;
  household_id: string;
  role_in_household: string;
  age: number | null;
  family_type: string | null;
  notify_user_id: string | null;
  answers: Answers;
  determination_id: string;
  det_status: string;
  det_reason: string | null;
  relations: RelationRow[];
  father_sayyid: Tri | null;
  head_fallback_id: string | null;
}

interface SettingsRow extends ZakatSettings {
  id: string;
  priceSource: 'global' | 'local';
}
interface PricesRow {
  prices: Prices | null;
  rateIds: string[];
}

/**
 * Re-runs the zakat rules on the latest stored answers of every person with a determination in scope (countryId null = every
 * country), with the settings and rates now in force. Adults first, then children, so a child follows the guardian's NEW outcome.
 * A new assessment (kind recheck) and determination are written only when the outcome (status or reason) changes. Settings and rate
 * selection are the API's own rules (app.current_zakat_settings, app.zakat_prices); the engine and the guardian rules are packages/shared.
 * Always writes one `zakat_recheck` business audit row. Each changed household gets one notice for its case worker, and each case
 * worker one name-free email.
 */
export async function recheck(deps: RecheckDeps, input: { countryId: string | null; reason: ZakatRecheckReason }): Promise<{ checked: number; changed: number }> {
  const { db } = deps;
  const people = (await sql<Candidate>`select * from app.recheck_candidates(${input.countryId}::uuid)`.execute(db)).rows;

  const settingsCache = new Map<string, SettingsRow | null>();
  const settingsOf = async (countryId: string): Promise<SettingsRow | null> => {
    if (!settingsCache.has(countryId)) {
      const r = (
        await sql<{ id: string; gold_nisab_grams: string; silver_nisab_grams: string; threshold_metal: 'gold' | 'silver'; price_source: 'global' | 'local'; banu_hashim_may_receive: boolean; child_rule: 'follow_guardian' | 'own_wealth_only' }>`
          select id, gold_nisab_grams::text, silver_nisab_grams::text, threshold_metal, price_source, banu_hashim_may_receive, child_rule
          from app.current_zakat_settings(${countryId}::uuid)`.execute(db)
      ).rows[0];
      settingsCache.set(
        countryId,
        r
          ? { id: r.id, goldNisabGrams: r.gold_nisab_grams, silverNisabGrams: r.silver_nisab_grams, thresholdMetal: r.threshold_metal, priceSource: r.price_source, banuHashimMayReceive: r.banu_hashim_may_receive, childRule: r.child_rule }
          : null,
      );
    }
    return settingsCache.get(countryId)!;
  };
  const pricesCache = new Map<string, PricesRow>();
  const pricesOf = async (countryId: string, s: SettingsRow, currency: string | null): Promise<PricesRow> => {
    const key = `${countryId}|${currency ?? ''}`;
    let v = pricesCache.get(key);
    if (!v) {
      const x = (
        await sql<{ ok: boolean; gold_usd: string | null; silver_usd: string | null; usd_per_unit: string | null; rate_ids: string[] }>`
          select * from app.zakat_prices(${countryId}::uuid, ${s.priceSource}, ${s.thresholdMetal}, ${currency})`.execute(db)
      ).rows[0]!;
      v = x.ok ? { prices: { goldUsdPerGram: x.gold_usd!, silverUsdPerGram: x.silver_usd!, usdPerUnit: x.usd_per_unit! }, rateIds: x.rate_ids } : { prices: null, rateIds: x.rate_ids };
      pricesCache.set(key, v);
    }
    return v;
  };

  const isChild = (p: Candidate) => isChildPerson(p.role_in_household, p.age);
  const outcomes = new Map<string, { assessment: Assessment; settings: SettingsRow | null; rateIds: string[] }>();
  const compute = async (p: Candidate) => {
    const settings = await settingsOf(p.country_id);
    const priced = settings ? await pricesOf(p.country_id, settings, p.answers.wealth?.currency ?? null) : { prices: null, rateIds: [] };
    let assessment: Assessment;
    try {
      if (!isChild(p)) {
        assessment = assessAdult(p.answers, settings, priced.prices);
      } else {
        const g = resolveGuardian({ id: p.person_id, householdId: p.household_id, familyType: p.family_type }, p.relations, p.head_fallback_id, p.father_sayyid);
        const guardian = g ? (outcomes.get(g.id)?.assessment ?? null) : null;
        assessment = assessChild(p.answers, guardian, g?.fatherSayyid ?? p.answers.sayyid, g?.related ?? p.family_type !== 'nonkin', settings, priced.prices);
      }
    } catch {
      // Stored answers the engine cannot read: never a verdict, a person for review.
      assessment = { outcome: 'needs_review', reasons: ['invalid_answers'], netWealthUsdMinor: null, nisabUsdMinor: null, closeToNisab: false };
    }
    outcomes.set(p.person_id, { assessment, settings, rateIds: priced.rateIds });
  };
  for (const p of people.filter((x) => !isChild(x))) await compute(p);
  for (const p of people.filter((x) => isChild(x))) await compute(p);

  const runId = randomUUID();
  let changed = 0;
  const notify = new Set<string>();
  for (const p of people) {
    const o = outcomes.get(p.person_id)!;
    const a = o.assessment;
    if (a.outcome === p.det_status && a.reasons.join(',') === (p.det_reason ?? '')) continue;
    const written = (
      await sql<{ w: boolean }>`
        select app.write_recheck(${p.person_id}::uuid, ${p.determination_id}::uuid, ${o.settings?.id ?? null}::uuid, ${o.rateIds}::uuid[],
          ${a.nisabUsdMinor === null ? null : a.nisabUsdMinor.toString()}, ${a.netWealthUsdMinor === null ? null : a.netWealthUsdMinor.toString()},
          ${a.outcome}, ${a.reasons}::text[], ${a.closeToNisab}, ${input.reason}, ${runId}::uuid, ${p.notify_user_id}::uuid) as w`.execute(db)
    ).rows[0]!.w;
    if (!written) continue; // an edit landed since the read; the newer answer stands
    changed += 1;
    if (p.notify_user_id) notify.add(p.notify_user_id);
  }

  await sql`select app.audit_business('zakat_recheck', ${input.reason}, ${JSON.stringify({ countryId: input.countryId, checked: people.length, changed })}::jsonb)`.execute(db);

  // One name-free email per case worker per run. The key makes a retry of the same run a no-op.
  for (const userId of notify) {
    const id = (
      await sql<{ id: string | null }>`
        select app.queue_zakat_changes_email(${userId}::uuid, ${JSON.stringify({ link: `${deps.baseUrl}/beneficiaries` })}::jsonb, ${`${STAFF_EMAIL_ZAKAT_CHANGES}:${runId}:${userId}`}) as id`.execute(db)
    ).rows[0]!.id;
    if (id) await deps.enqueueEmail(id);
  }
  return { checked: people.length, changed };
}

/**
 * SEAM (Task 13): marks the households of expired determinations into `zakat_review` review items, once each. review_items
 * arrives in Task 13, so this is a deliberate no-op until then.
 */
export async function markExpiredForReview(_deps: Pick<RecheckDeps, 'db'>): Promise<number> { // eslint-disable-line @typescript-eslint/no-unused-vars
  return 0;
}
