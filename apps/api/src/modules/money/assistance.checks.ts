import { sql, type Kysely } from 'kysely';
import {
  Money, type AssistanceMethod, type AssistanceType, type CurrencyCode, type Fund, type FundingSource, type WakalahScope,
} from '@bms/shared';
import type { DB } from '../../platform/db';

/** The 422 codes of the hard checks, in the order they are reported. */
export type HardCheck =
  | 'future_date' | 'person_household' | 'program_country' | 'not_enrolled' | 'not_eligible' | 'no_wakalah' | 'wakalah_scope' | 'proof_document';
/** The zakat status the form shows: eligibility first, then (held trust) the wakalah. */
export type ZakatCheck = 'ok' | 'not_eligible' | 'no_wakalah' | 'wakalah_scope';

export interface CheckInput {
  countryId: string;
  personId: string;
  /** Absent on the check endpoint (the form asks before a collector is picked). */
  collectedByPersonId?: string;
  programId: string;
  type: AssistanceType;
  /** Absent on the check endpoint: any method of the type then counts for the wakalah scope. */
  method?: AssistanceMethod;
  fund?: Fund;
  fundingSource?: FundingSource;
  eventDate: string;
  proofDocumentId?: string;
}

/** A recorded, non-reversed event of the same person, program and type within 30 days either side. */
export interface PreviousEvent {
  id: string;
  eventDate: string;
  /** Decimal string in the event currency. */
  amount: string;
  currency: CurrencyCode;
  programId: string;
  type: AssistanceType;
}

/** Everything the checks need, loaded in one round of queries by loadCheckData. */
export interface CheckData {
  /** The person's household, null when the person is not in the caller's country. */
  householdId: string | null;
  /** The collector's household, null when not found in the country. */
  collectorHouseholdId: string | null;
  /** null when the program does not exist. */
  program: { oneOff: boolean; inCountry: boolean } | null;
  /** An active enrollment of the household (or of the person) in the program. */
  enrolled: boolean;
  /** The person's `eligible` determination covering the event date at 00:00 in the country's time zone. */
  eligibilityId: string | null;
  /** The person's wakalahs active on the event date (ruling R12), oldest first. */
  wakalahs: Array<{ id: string; scopes: WakalahScope[] }>;
  /** wakalah_scope_uses rows for the event type. */
  scopeUses: Array<{ scope: WakalahScope; method: AssistanceMethod }>;
  previous: PreviousEvent | null;
  /** The proof document is an `assistance` document of the person's household (true when none is given). */
  proofDocumentOk: boolean;
}

export interface CheckResult {
  /** false: the person is not in the caller's country (404). */
  found: boolean;
  householdId: string | null;
  blocking: HardCheck[];
  zakat: ZakatCheck;
  eligibilityId: string | null;
  /** The active wakalah covering the type and method, with the scope that covers it (held trust only). */
  wakalah: { id: string; scope: WakalahScope } | null;
  duplicate: PreviousEvent | null;
}

/** The rules, pure over the loaded data. `today` is today in the country's time zone (YYYY-MM-DD). */
export function evaluateChecks(input: CheckInput, d: CheckData, today: string): CheckResult {
  const blocking: HardCheck[] = [];
  if (input.eventDate > today) blocking.push('future_date');
  if (input.collectedByPersonId !== undefined && (d.collectorHouseholdId === null || d.collectorHouseholdId !== d.householdId)) {
    blocking.push('person_household');
  }
  if (!d.program?.inCountry) blocking.push('program_country');
  else if (!d.program.oneOff && !d.enrolled) blocking.push('not_enrolled');

  let wakalah: CheckResult['wakalah'] = null;
  let zakat: ZakatCheck = 'ok';
  if (!d.eligibilityId) {
    zakat = 'not_eligible';
  } else if (input.fundingSource === 'held_trust') {
    const covers = (s: WakalahScope) => d.scopeUses.some((u) => u.scope === s && (input.method === undefined || u.method === input.method));
    for (const w of d.wakalahs) {
      const scope = w.scopes.find(covers);
      if (scope) {
        wakalah = { id: w.id, scope };
        break;
      }
    }
    if (!wakalah) zakat = d.wakalahs.length ? 'wakalah_scope' : 'no_wakalah';
  }
  if (input.fund === 'zakat' && zakat !== 'ok') blocking.push(zakat);
  if (input.proofDocumentId !== undefined && !d.proofDocumentOk) blocking.push('proof_document');

  return {
    found: d.householdId !== null, householdId: d.householdId, blocking, zakat, eligibilityId: d.eligibilityId, wakalah, duplicate: d.previous,
  };
}

interface Row {
  household_id: string | null;
  collector_household_id: string | null;
  program_exists: boolean;
  one_off: boolean | null;
  in_country: boolean;
  enrolled: boolean;
  eligibility_id: string | null;
  wakalahs: Array<{ id: string; scopes: WakalahScope[] }>;
  scope_uses: Array<{ scope: WakalahScope; method: AssistanceMethod }>;
  previous: { id: string; event_date: string; amount_minor: string; currency: CurrencyCode; program_id: string; type: AssistanceType } | null;
  proof_ok: boolean;
}

/** Loads CheckData in one query (RLS-scoped to the session; every lookup is also bound to input.countryId). */
export async function loadCheckData(tx: Kysely<DB>, input: CheckInput): Promise<CheckData> {
  const { countryId, personId, programId, type, eventDate } = input;
  const r = await sql<Row>`
    with p as (select household_id from persons where id = ${personId}::uuid and country_id = ${countryId}::uuid),
    c as (select time_zone from countries where id = ${countryId}::uuid)
    select
      (select household_id from p) as household_id,
      (select household_id from persons where id = ${input.collectedByPersonId ?? null}::uuid and country_id = ${countryId}::uuid) as collector_household_id,
      exists (select 1 from programs where id = ${programId}::uuid) as program_exists,
      (select one_off from programs where id = ${programId}::uuid) as one_off,
      exists (select 1 from program_countries where program_id = ${programId}::uuid and country_id = ${countryId}::uuid) as in_country,
      exists (
        select 1 from enrollments
        where country_id = ${countryId}::uuid and household_id = (select household_id from p) and program_id = ${programId}::uuid
          and status = 'active' and (person_id is null or person_id = ${personId}::uuid)) as enrolled,
      (select z.id from zakat_eligibility_determinations z, c
        where z.person_id = ${personId}::uuid and z.country_id = ${countryId}::uuid and z.status = 'eligible'
          and z.valid_from <= (${eventDate}::date)::timestamp at time zone c.time_zone
          and (z.valid_to is null or z.valid_to > (${eventDate}::date)::timestamp at time zone c.time_zone)
        order by z.valid_from desc limit 1) as eligibility_id,
      coalesce((select json_agg(json_build_object('id', w.id, 'scopes', w.scopes) order by w.valid_from, w.created_at)
        from wakalah_authorizations w, c
        where w.person_id = ${personId}::uuid and w.country_id = ${countryId}::uuid
          and w.valid_from <= ${eventDate}::date and (w.valid_until is null or w.valid_until >= ${eventDate}::date)
          and (w.revoked_at is null or (w.revoked_at at time zone c.time_zone)::date > ${eventDate}::date)), '[]'::json) as wakalahs,
      coalesce((select json_agg(json_build_object('scope', u.scope, 'method', u.method)) from wakalah_scope_uses u where u.event_type = ${type}),
        '[]'::json) as scope_uses,
      (select json_build_object('id', e.id, 'event_date', to_char(e.event_date, 'YYYY-MM-DD'), 'amount_minor', e.amount_minor::text,
                                'currency', trim(e.currency), 'program_id', e.program_id, 'type', e.type)
        from assistance_events e
        where e.country_id = ${countryId}::uuid and e.person_id = ${personId}::uuid and e.program_id = ${programId}::uuid and e.type = ${type}
          and e.event_date between ${eventDate}::date - 30 and ${eventDate}::date + 30
          and e.status = 'recorded' and e.reverses_event_id is null
          and not exists (select 1 from assistance_events x where x.reverses_event_id = e.id)
        order by abs(e.event_date - ${eventDate}::date), e.created_at desc limit 1) as previous,
      exists (
        select 1 from documents d
        where d.id = ${input.proofDocumentId ?? null}::uuid and d.country_id = ${countryId}::uuid
          and d.household_id = (select household_id from p) and d.area = 'assistance') as proof_ok`.execute(tx);
  const row = r.rows[0]!;
  const prev = row.previous;
  return {
    householdId: row.household_id,
    collectorHouseholdId: row.collector_household_id,
    program: row.program_exists ? { oneOff: Boolean(row.one_off), inCountry: row.in_country } : null,
    enrolled: row.enrolled,
    eligibilityId: row.eligibility_id,
    wakalahs: row.wakalahs,
    scopeUses: row.scope_uses,
    previous: prev && {
      id: prev.id, eventDate: prev.event_date, amount: Money.fromMinor(BigInt(prev.amount_minor), prev.currency).toString(),
      currency: prev.currency, programId: prev.program_id, type: prev.type,
    },
    proofDocumentOk: input.proofDocumentId === undefined || row.proof_ok,
  };
}

/** The checks of one event over data loaded in one query. */
export async function checkEvent(tx: Kysely<DB>, input: CheckInput, today: string): Promise<CheckResult> {
  return evaluateChecks(input, await loadCheckData(tx, input), today);
}
