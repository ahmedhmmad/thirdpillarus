import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { startTestDb, type TestDb } from '@bms/test-db';

/**
 * Performance check (Phase 4a, Task 11). Skipped unless BMS_PERF=1: it seeds 50,000 events, 5,000 households and 3 countries.
 * Limits: report_figures_internal for `year` under 2 s per country; one full refresh of all countries under 10 s.
 */
const run = process.env.BMS_PERF === '1' ? describe : describe.skip;

run('reporting performance (50,000 events, 5,000 households, 3 countries)', () => {
  let db: TestDb;
  const U = '00000000-0000-0000-0000-0000000000f1';
  const a = async (text: string, params: unknown[] = []) => {
    const c = new pg.Client({ connectionString: db.url });
    await c.connect();
    try {
      await c.query(`select set_config('app.user_id', $1, false)`, [U]);
      return (await c.query(text, params)).rows;
    } finally {
      await c.end();
    }
  };
  const times: Record<string, number> = {};

  beforeAll(async () => {
    db = await startTestDb();
    await db.migrate();
    await a(`insert into users (id, email, name_en) values ($1, 'perf@example.org', 'Perf Staff')`, [U]);
    const countries = await a(`select id from countries order by code limit 3`);
    expect(countries).toHaveLength(3);
    for (const [i, c] of countries.entries()) {
      // ~1,667 households each (5,000 in all), one head each, ~16,667 events each (50,000 in all) spread over the current year
      await a(`insert into programs (code, name_ar, name_en) select 'PERF-' || $1::text || '-' || g, 'ب', 'Program ' || g from generate_series(1, 30) g`, [String(i)]);
      await a(`insert into program_countries (program_id, country_id) select id, $1::uuid from programs where code like 'PERF-' || $2::text || '-%'`, [c.id, String(i)]);
      await a(`insert into households (country_id, status, intake_source, preferred_language, ref_code)
               select $1::uuid, 'active', 'staff', 'ar', 'PERF-' || $2::text || '-' || g from generate_series(1, 1667) g`, [c.id, String(i)]);
      await a(`insert into persons (country_id, household_id, role_in_household, name_en, dob, gender)
               select $1::uuid, h.id, 'head', 'Perf ' || h.ref_code, date '1985-01-01', case when random() < 0.5 then 'female' else 'male' end
               from households h where h.country_id = $1::uuid`, [c.id]);
      await a(
        `insert into assistance_events (country_id, household_id, person_id, collected_by_person_id, program_id, type, method, amount_minor, currency, fund, funding_source,
           event_date, usd_per_unit, usd_amount_minor)
         select $1::uuid, p.household_id, p.id, p.id, pr.id, 'food_parcel', 'cash', 1000 + (g % 50) * 100, 'USD', 'sadaqah', 'pool',
                (date_trunc('year', now()) + (((p.rn * 7 + g * 31) % 340) || ' days')::interval)::date, 1, 1000 + (g % 50) * 100
         from (select id, household_id, row_number() over () as rn from persons where country_id = $1::uuid) p
         join generate_series(1, 10) g on true
         join (select id, row_number() over (order by code) as rn from programs where code like 'PERF-' || $2::text || '-%') pr on pr.rn = 1 + (p.rn + g) % 30
         where (date_trunc('year', now()) + (((p.rn * 7 + g * 31) % 340) || ' days')::interval)::date <= (now() at time zone 'UTC')::date`,
        [c.id, String(i)]);
    }
    await a(`analyze`);
  }, 600_000);
  afterAll(async () => {
    await db?.stop();
  });

  it('seeded about 50,000 events and 5,000 households', async () => {
    const n = (await a(`select (select count(*) from assistance_events)::int as e, (select count(*) from households)::int as h`))[0]!;
    console.log(`BMS_PERF seeded: ${JSON.stringify(n)}`);
    expect(n.h).toBe(5001); // 3 x 1,667
    expect(n.e).toBeGreaterThan(10_000);
  });

  it('report_figures_internal for year takes under 2 s per country', async () => {
    const countries = await a(`select id, code from countries order by code limit 3`);
    for (const c of countries) {
      const t0 = Date.now();
      await a(`select app.report_figures_internal($1::uuid, date_trunc('year', now())::date, (now() at time zone 'UTC')::date)`, [c.id]);
      const ms = Date.now() - t0;
      times[`figures_year_${c.code}`] = ms;
      expect(ms).toBeLessThan(2000);
    }
  });

  it('one full refresh of every country takes under 10 s', async () => {
    const t0 = Date.now();
    await a(`select app.report_refresh_begin()`);
    for (const c of await a(`select id, time_zone from countries`)) {
      await a(`select app.report_refresh($1::uuid, (now() at time zone $2::text)::date)`, [c.id, c.time_zone]);
    }
    await a(`select app.report_refresh_end(null)`);
    times.full_refresh = Date.now() - t0;
    console.log(`BMS_PERF times (ms): ${JSON.stringify(times)}`);
    expect(times.full_refresh).toBeLessThan(10_000);
  });
});
