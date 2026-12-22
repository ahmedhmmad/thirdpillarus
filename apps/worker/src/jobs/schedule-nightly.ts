import { sql, type Kysely } from 'kysely';
import { distributionTitle, scheduleDue, type ProgramFrequency } from '@bms/shared';

export const SCHEDULE_NIGHTLY_QUEUE = 'distributions.schedule-nightly';

interface Row {
  id: string; today: string; frequency: ProgramFrequency; first_month: number; day: number; on_date: string | null;
  start_month: number | null; end_month: number | null; days_before: number; program_name: string; title_lang: string;
}

/**
 * Creates the distributions that program schedules make due (0093): always Pending, so no message is ever queued here. The dates come
 * from the same function as the settings page's "Next distributions"; the database creates each one once per month and tells staff.
 * One schedule that fails is logged and the others still run; the run then fails, so the queue's retry and alert see it.
 */
export async function runScheduleNightly(
  db: Kysely<any>, // eslint-disable-line @typescript-eslint/no-explicit-any
  log: (line: Record<string, unknown>) => void,
  now: Date = new Date(),
): Promise<{ schedules: number; created: number; blocked: number }> {
  const rows = (await sql<Row>`select * from app.schedules_active(${now}::timestamptz)`.execute(db)).rows;
  const counts = { schedules: rows.length, created: 0, blocked: 0 };
  let failed = 0;
  for (const s of rows) {
    const rule = { frequency: s.frequency, firstMonth: s.first_month, day: s.day, onDate: s.on_date, startMonth: s.start_month, endMonth: s.end_month, daysBefore: s.days_before };
    for (const date of scheduleDue(rule, s.today)) {
      try {
        const r = (await sql<{ r: string }>`select app.schedule_run(${s.id}::uuid, ${date}::date, ${distributionTitle(s.program_name, date, s.title_lang)}) as r`.execute(db)).rows[0]!.r;
        if (r === 'created') counts.created += 1;
        if (r === 'blocked') counts.blocked += 1;
      } catch (e) {
        failed += 1;
        log({ level: 'error', event: 'distributions.schedule_failed', scheduleId: s.id, date, code: (e as { code?: string }).code ?? 'unknown' });
      }
    }
  }
  log({ event: 'distributions.schedule_nightly', ...counts, failed });
  if (failed > 0) throw new Error(`${failed} scheduled distribution(s) could not be created`);
  return counts;
}
