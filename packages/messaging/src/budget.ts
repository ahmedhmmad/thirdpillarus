import { sql, type Kysely } from 'kysely';

// Any Kysely schema: the budget runs raw SQL on the API's transaction or the worker's connection.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyDb = Kysely<any>;

/** First day (UTC) of the month `at` falls in, as `YYYY-MM-DD`: the key of messaging_budget_months. */
export const budgetMonth = (at: Date): string => `${at.getUTCFullYear()}-${String(at.getUTCMonth() + 1).padStart(2, '0')}-01`;

export interface BudgetOptions {
  /** The instant that picks the month; the worker passes the row's claim time so a reservation and its settlement use the same month. */
  at?: Date;
  /** One line per event; carries ids and amounts only. */
  log?: (line: Record<string, unknown>) => void;
}

const DEFAULT_WARN_PERCENT = 80;

/** A scope is one country or (null) the global limit. Returns the monthly limit in micro-dollars, or null for "no limit". */
async function limitOf(tx: AnyDb, countryId: string | null): Promise<{ limit: number | null; warnPercent: number }> {
  if (countryId === null) {
    const r = (await sql<{ v: string | null }>`select global_budget_micros::text as v from messaging_config where id = 1`.execute(tx)).rows[0];
    return { limit: r?.v == null ? null : Number(r.v), warnPercent: DEFAULT_WARN_PERCENT };
  }
  const r = (await sql<{ usd: string | null; warn: string | null }>`
    select settings->>'monthlyBudgetUsd' as usd, settings->>'warnPercent' as warn from countries where id = ${countryId}::uuid`.execute(tx)).rows[0];
  const usd = r?.usd == null ? null : Number(r.usd);
  const warn = r?.warn == null ? DEFAULT_WARN_PERCENT : Number(r.warn);
  return { limit: usd === null || Number.isNaN(usd) ? null : Math.round(usd * 1_000_000), warnPercent: Number.isNaN(warn) ? DEFAULT_WARN_PERCENT : warn };
}

/** Reserves `micros` on one scope's month row. One conditional UPDATE: concurrent reservations cannot overshoot the limit. */
async function reserveScope(tx: AnyDb, countryId: string | null, month: string, micros: number): Promise<{ ok: boolean; id: string | null; limit: number | null; warnPercent: number }> {
  const { limit, warnPercent } = await limitOf(tx, countryId);
  // The limit is the setting as it stands now, not the column: the worker may reserve but not change limits (the column records the
  // limit the month started with). The month row is created on first use.
  await sql`
    insert into messaging_budget_months (country_id, month, limit_micros) values (${countryId}::uuid, ${month}::date, ${limit})
    on conflict (country_id, month) do nothing`.execute(tx);
  const r = await sql<{ id: string }>`
    update messaging_budget_months set reserved_micros = reserved_micros + ${micros}
    where country_id is not distinct from ${countryId}::uuid and month = ${month}::date
      and (${limit}::bigint is null or reserved_micros + spent_micros + ${micros} <= ${limit}::bigint)
    returning id`.execute(tx);
  return { ok: r.rows.length === 1, id: r.rows[0]?.id ?? null, limit, warnPercent };
}

/**
 * Reserves the estimated price of one message on the country's month and on the global month (design 5.3). True only when both
 * fit; when the global limit refuses, the country's reservation is given back. Reaching the country's warning percentage (default
 * 80) writes one audit entry and one log line per scope and month.
 */
export async function reserve(tx: AnyDb, countryId: string, micros: number, opts: BudgetOptions = {}): Promise<boolean> {
  const month = budgetMonth(opts.at ?? new Date());
  const country = await reserveScope(tx, countryId, month, micros);
  if (!country.ok) return false;
  const global = await reserveScope(tx, null, month, micros);
  if (!global.ok) {
    await sql`update messaging_budget_months set reserved_micros = greatest(0, reserved_micros - ${micros}) where id = ${country.id}::uuid`.execute(tx);
    return false;
  }
  for (const s of [country, global]) await warnOnce(tx, s.id!, s.limit, s.warnPercent, opts.log);
  return true;
}

/** The first time a month's (reserved + spent) reaches `warnPercent` of its limit: one audit entry and one `messaging_budget_warning` log line. */
async function warnOnce(tx: AnyDb, id: string, limit: number | null, warnPercent: number, log?: BudgetOptions['log']): Promise<void> {
  if (limit === null || limit <= 0) return;
  const r = await sql<{ country_id: string | null; month: string; used: string }>`
    update messaging_budget_months set warned_at = now()
    where id = ${id}::uuid and warned_at is null and (reserved_micros + spent_micros) * 100 >= ${limit}::bigint * ${warnPercent}
    returning country_id, month::text, (reserved_micros + spent_micros)::text as used`.execute(tx);
  const w = r.rows[0];
  if (!w) return;
  const detail = { countryId: w.country_id, month: w.month, warnPercent, limitMicros: limit, usedMicros: Number(w.used) };
  await sql`select app.audit_business('messaging_budget_warning', null, ${JSON.stringify(detail)}::jsonb)`.execute(tx);
  log?.({ metric: 'messaging_budget_warning', ...detail });
}

/**
 * Ends one message's reservation, once (guarded by `reconciled_at`): the estimate leaves `reserved` and the actual cost joins
 * `spent`. `null` means nothing was charged (the message never reached Twilio): the reservation is only given back.
 * Returns false when the message has no reservation or was settled before.
 */
export async function settle(tx: AnyDb, outboxId: string, actualMicros: number | null, opts: BudgetOptions = {}): Promise<boolean> {
  const row = (await sql<{ est: string; country_id: string; claimed_at: Date | null }>`
    update outbox_messages set reconciled_at = now(), cost_micros = ${actualMicros}
    where id = ${outboxId}::uuid and reconciled_at is null and est_cost_micros is not null
    returning est_cost_micros::text as est, country_id, claimed_at`.execute(tx)).rows[0];
  if (!row) return false;
  const month = budgetMonth(opts.at ?? row.claimed_at ?? new Date());
  const est = Number(row.est);
  const spent = actualMicros ?? 0;
  await sql`
    update messaging_budget_months set reserved_micros = greatest(0, reserved_micros - ${est}), spent_micros = spent_micros + ${spent}
    where month = ${month}::date and (country_id = ${row.country_id}::uuid or country_id is null)`.execute(tx);
  return true;
}
