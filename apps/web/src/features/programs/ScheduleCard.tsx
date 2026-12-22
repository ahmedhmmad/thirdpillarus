import { useTranslation } from 'react-i18next';
import { FUND_RULES, PROGRAM_FREQUENCIES, distributionTitle, scheduleDates, type CurrencyCode, type FundRule, type ProgramFrequency } from '@bms/shared';
import { localeFor, type Lang } from '../../i18n/format';
import { Field } from '../../ui/Field';
import { monthName, programMoney } from './program-model';
import { amountOf, scheduleRule, type SettingsDraft } from './settings-model';

export interface LocationChoice { id: string; name: string; active: boolean }

const DAYS = Array.from({ length: 31 }, (_, i) => i + 1);
const MONTHS = Array.from({ length: 12 }, (_, i) => i + 1);
const LEADS = [3, 7, 14];

/** "5 Jan" (the title above it carries the year). */
const shortDay = (iso: string, lang: Lang): string =>
  new Intl.DateTimeFormat(lang === 'ar' ? localeFor(lang) : 'en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${iso}T12:00:00Z`)).replace('Sept', 'Sep');

const monthYear = (iso: string, lang: Lang): string => new Intl.DateTimeFormat(localeFor(lang), { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T12:00:00Z`));

/** Distribution schedule (EligibilityRules.dc.html). How often and how much belong to the program; the rest applies only while the schedule is on. */
export function ScheduleCard({ d, set, locations, localCurrency, name, today, createdMonths }: {
  d: SettingsDraft; set: (change: Partial<SettingsDraft>) => void; locations: LocationChoice[] | null; localCurrency: CurrencyCode; name: string;
  /** The first day a distribution can still be created for, and the months that already have theirs. */
  today: string; createdMonths: readonly string[];
}) {
  const { t, i18n } = useTranslation();
  const lang = (i18n.language === 'ar' ? 'ar' : 'en') as Lang;
  const once = d.frequency === 'one_time';
  const currencies = [...new Set<CurrencyCode>([localCurrency, 'USD', d.currency])];
  const choices = (locations ?? []).filter((l) => l.active || l.id === d.locationId);
  const amount = amountOf(d);
  const ready = amount && d.locationId && (!once || d.onDate) ? amount : null;
  const made = (iso: string) => createdMonths.includes(iso.slice(0, 7));
  const planned = ready ? scheduleDates(scheduleRule(d), today, 4 + createdMonths.length) : [];
  const dates = planned.filter((x) => !made(x)).slice(0, 4);
  const done = planned.filter(made);
  const time = d.startTime && d.endTime ? `⁦${d.startTime}–${d.endTime}⁩` : d.startTime || d.endTime;
  const late = Number(d.lateDays) || 0;
  return (
    <section className="card tg-card ps-schedule" aria-labelledby="ps-sched-h">
      <div className="tg-card-head">
        <h2 id="ps-sched-h">{t('programs.schedule.title')}</h2>
        <span className="tg-note">{t(d.scheduleOn ? 'programs.schedule.introOn' : 'programs.schedule.introOff')}</span>
      </div>
      <label className="pg-check"><input type="checkbox" checked={d.scheduleOn} onChange={(e) => set({ scheduleOn: e.target.checked })} /> <span>{t('programs.schedule.on')}</span></label>
      <div className="ps-grid3">
        <Field id="ps-freq" label={t('programs.schedule.repeats')}>{(id) => (
          <select id={id} value={d.frequency} onChange={(e) => set({ frequency: e.target.value as ProgramFrequency })}>
            {PROGRAM_FREQUENCIES.map((f) => <option key={f} value={f}>{t(`programs.frequencies.${f}`)}</option>)}
          </select>
        )}</Field>
        <div className="ps-cell">
          <Field id="ps-amount" label={t(d.aidUnit === 'person' ? 'programs.schedule.amountPerson' : 'programs.schedule.amountHousehold')}>{(id) => (
            <span className="ps-money">
              <input id={id} dir="ltr" inputMode="decimal" value={d.amount} onChange={(e) => set({ amount: e.target.value })} />
              <select aria-label={t('programs.schedule.currency')} value={d.currency} onChange={(e) => set({ currency: e.target.value as CurrencyCode })}>
                {currencies.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </span>
          )}</Field>
          <span className="ps-hint">{t('programs.schedule.amountNote')}</span>
        </div>
        {d.scheduleOn && (
          <>
            {!once && d.frequency !== 'monthly' && (
              <Field id="ps-first" label={t('programs.schedule.firstMonth')}>{(id) => (
                <select id={id} value={d.firstMonth} onChange={(e) => set({ firstMonth: Number(e.target.value) })}>{MONTHS.map((m) => <option key={m} value={m}>{monthName(m, lang)}</option>)}</select>
              )}</Field>
            )}
            {once ? (
              <Field id="ps-date" label={t('programs.schedule.date')} required>{(id, a) => <input id={id} {...a} type="date" dir="ltr" min={today} value={d.onDate} onChange={(e) => set({ onDate: e.target.value })} />}</Field>
            ) : (
              <div className="ps-cell">
                <Field id="ps-day" label={t('programs.schedule.day')}>{(id) => (
                  <select id={id} value={d.day} onChange={(e) => set({ day: Number(e.target.value) })}>{DAYS.map((n) => <option key={n} value={n}>{n}</option>)}</select>
                )}</Field>
                {d.day > 28 && <span className="ps-hint">{t('programs.schedule.dayNote')}</span>}
              </div>
            )}
            <Field id="ps-start" label={t('programs.schedule.startTime')}>{(id) => <input id={id} type="time" dir="ltr" value={d.startTime} onChange={(e) => set({ startTime: e.target.value })} />}</Field>
            <Field id="ps-end" label={t('programs.schedule.endTime')}>{(id) => <input id={id} type="time" dir="ltr" value={d.endTime} onChange={(e) => set({ endTime: e.target.value })} />}</Field>
            <div className="ps-cell">
              <Field id="ps-loc" label={t('programs.schedule.location')} required>{(id, a) => (
                <select id={id} {...a} value={d.locationId} onChange={(e) => set({ locationId: e.target.value })}>
                  <option value="">{t('programs.schedule.locationChoose')}</option>
                  {choices.map((l) => <option key={l.id} value={l.id}>{l.active ? l.name : t('programs.schedule.locationClosed', { name: l.name })}</option>)}
                </select>
              )}</Field>
              {locations !== null && !locations.some((l) => l.active) && <span className="ps-hint">{t('programs.schedule.noLocations')}</span>}
            </div>
            <Field id="ps-fund" label={t('programs.schedule.fund')}>{(id) => (
              <select id={id} value={d.fundRule} onChange={(e) => set({ fundRule: e.target.value as FundRule })}>{FUND_RULES.map((f) => <option key={f} value={f}>{t(`programs.schedule.funds.${f}`)}</option>)}</select>
            )}</Field>
            <Field id="ps-late" label={t('programs.schedule.late')}>{(id) => <input id={id} dir="ltr" inputMode="numeric" value={d.lateDays} onChange={(e) => set({ lateDays: e.target.value })} />}</Field>
            <div className="ps-cell">
              <Field id="ps-lead" label={t('programs.schedule.create')}>{(id) => (
                <select id={id} value={d.daysBefore} onChange={(e) => set({ daysBefore: Number(e.target.value) })}>
                  {[...new Set([...LEADS, d.daysBefore])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{t('programs.schedule.daysBefore', { n })}</option>)}
                </select>
              )}</Field>
              <span className="ps-hint">{t('programs.schedule.createNote')}</span>
            </div>
          </>
        )}
      </div>
      {d.scheduleOn && (
        <>
          <label className="pg-check"><input type="checkbox" checked={d.addFamilies} onChange={(e) => set({ addFamilies: e.target.checked })} /> <span>{t('programs.schedule.addFamilies')}</span></label>
          <div className="ps-next" role="group" aria-labelledby="ps-next-h">
            <h3 id="ps-next-h">{t('programs.schedule.next')}</h3>
            {!d.active && <p className="ps-inactive">{t('programs.schedule.inactive')}</p>}
            {done.length > 0 && <p>{t('programs.schedule.monthDone', { months: done.map((x) => monthYear(x, lang)).join(lang === 'ar' ? '، ' : ', ') })}</p>}
            {!ready ? <p>{t('programs.schedule.nextIncomplete')}</p> : dates.length === 0 ? done.length === 0 && <p>{t('programs.schedule.nextNone')}</p> : (
              <ul>
                {dates.map((iso) => (
                  <li key={iso}>
                    <strong dir="auto">{distributionTitle(name, iso, lang)}</strong>
                    <span>
                      {[
                        shortDay(iso, lang), time, t(d.aidUnit === 'person' ? 'programs.schedule.perChild' : 'programs.schedule.perFamily', { amount: programMoney({ amount: ready, currency: d.currency }, lang) }),
                        late > 0 ? t('programs.schedule.lateUntil', { n: late }) : '', t('programs.schedule.createdBefore', { n: d.daysBefore }),
                      ].filter(Boolean).join(' · ')}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </section>
  );
}
