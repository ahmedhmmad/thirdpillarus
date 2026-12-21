import { DashboardResponseSchema, InsightsDashboardSchema, ReachDashboardSchema, RecentSchema, type DashboardResponse, type InsightsDashboard, type Period, type ReachDashboard, type Recent } from '@bms/shared';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import { api, ApiError } from '../../api/client';
import { apiErrorText } from '../../api/error-text';
import { isCountryLocked } from '../../api/locked';
import { nameFor, useCountries } from '../../api/hooks';
import { localeFor, type Lang } from '../../i18n/format';
import { Notice } from '../../ui/Field';
import { PageHeader } from '../../ui/PageHeader';
import { PillGroup } from '../../ui/PillGroup';
import { countriesWith, useMe } from '../auth/me';
import { Applications } from './Applications';
import { AssistanceByProgram } from './AssistanceByProgram';
import { Attention } from './Attention';
import { asOfText, holders, periodProblem, rangeInfo, readPeriod, STANDARD_PERIODS, writePeriod, type DraftPeriod } from './dashboard-model';
import { ExportDialog } from './ExportDialog';
import { ByTag, OutsideAid } from './InsightsBlocks';
import { KeyFigures } from './KeyFigures';
import { PartnersTable } from './PartnersTable';
import { PeopleServed } from './PeopleServed';
import { ReachTiles } from './ReachTiles';
import { PendingApplications, RecentEvents } from './RecentEvents';
import './dashboard.css';

/** The one period of the page, kept in the URL query (`?period=month` or `?from=&to=`) so a reload keeps it. */
export function usePeriod(): { period: DraftPeriod; setPeriod: (p: DraftPeriod) => void } {
  const [sp, setSp] = useSearchParams();
  const [draft, setDraft] = useState(false);
  const fromUrl = readPeriod(sp);
  const period: DraftPeriod = fromUrl.kind === 'custom' ? fromUrl : draft ? { kind: 'custom', from: '', to: '' } : fromUrl;
  const setPeriod = (p: DraftPeriod) => {
    if (p.kind === 'custom' && !(p.from && p.to)) {
      // A custom range still being typed: the dates leave the URL until both are set, so nothing is fetched half-chosen.
      setDraft(true);
      const next = new URLSearchParams(sp);
      next.delete('from'); next.delete('to');
      setSp(next, { replace: true });
      return;
    }
    setDraft(false);
    setSp(writePeriod(sp, p as Period), { replace: true });
  };
  return { period, setPeriod };
}

interface Scope { id: string; name: string }

/** The figures of the chosen countries and period, and what they show. Reused by the rest of the dashboard (Task 6). */
export function DashboardView({ data, period, busy, onPick, recent, canManagePartners, reach, insights, canOpenHomeMatches }: {
  data: DashboardResponse; period: DraftPeriod; busy?: boolean; onPick: (p: Period) => void; recent?: Recent; canManagePartners?: boolean; reach?: ReachDashboard; insights?: InsightsDashboard; canOpenHomeMatches?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const lang = (i18n.language === 'ar' ? 'ar' : 'en') as Lang;
  const range = rangeInfo(data, lang);
  // With different ranges per country the scope label names the period; the table below gives each country's dates.
  const periodText = range.same ? range.text : t(`dashboard.periods.${period.kind}`);
  // The country scope comes from the response itself, so figures kept on screen while another choice loads keep their own label.
  const countriesText = data.countries.length === 1 ? data.countries[0]!.name : t('dashboard.allCountries');
  const f = data.combined.figures;
  return (
    <div className={busy ? 'dash-figures is-busy' : 'dash-figures'} aria-busy={busy ? true : undefined}>
      <p className="dash-asof">{t('dashboard.asOf', { time: asOfText(data.combined.asOf, lang) })}</p>
      {data.stale && <p className="dash-stale" role="status">{t('dashboard.stale', { time: asOfText(data.combined.asOf, lang) })}</p>}
      {!range.same && (
        <table className="table dash-ranges" aria-label={t('dashboard.rangeTable')}>
          <tbody>
            {range.perCountry.map((c) => (
              <tr key={c.name}><th scope="row">{c.name}</th><td>{c.range}</td></tr>
            ))}
          </tbody>
        </table>
      )}
      <KeyFigures figures={f} lang={lang} periodText={periodText} countriesText={countriesText} />
      {reach && <ReachTiles reach={reach} lang={lang} />}
      <Applications figures={f} lang={lang} period={period} periodText={periodText} countriesText={countriesText} onPick={onPick} />
      <PartnersTable partners={f.allTime.partners} lang={lang} canManage={Boolean(canManagePartners)} />
      <PeopleServed reach={f.period.reach} lang={lang} periodText={periodText} />
      {insights && <ByTag rows={insights.combined.byTag} lang={lang} />}
      <AssistanceByProgram figures={f} countries={data.countries} lang={lang} periodText={periodText} countriesText={countriesText} />
      {insights && <OutsideAid aid={insights.combined.outsideAid} lang={lang} />}
      <div className="dash-split">
        {recent?.events && <RecentEvents events={recent.events} lang={lang} />}
        <Attention attention={f.current.attention} lang={lang} sameHome={insights?.combined.possibleSameHome.open} canOpenHomeMatches={canOpenHomeMatches} />
      </div>
      {recent?.pendingApplications && <PendingApplications rows={recent.pendingApplications} total={f.current.applicationsPending} lang={lang} />}
    </div>
  );
}

const CUSTOM = 'custom';

/** Dashboard (Main.dc.html): the header with the period and country choices, then the figures. The Export PDF button opens the export panel. */
export function Dashboard() {
  const { t, i18n } = useTranslation();
  const lang = (i18n.language === 'ar' ? 'ar' : 'en') as Lang;
  const me = useMe().data;
  const countryNames = useCountries().data?.items;
  const allowed = countriesWith(me, 'dashboard');
  const { period, setPeriod } = usePeriod();
  const qc = useQueryClient();
  const [choice, setChoice] = useState<'all' | string>('all');
  const [exporting, setExporting] = useState(false);
  const exportButton = useRef<HTMLButtonElement>(null);
  const [custom, setCustom] = useState({ from: period.kind === 'custom' ? period.from : '', to: period.kind === 'custom' ? period.to : '' });

  // One localized name per country, from the shared countries list: the server's name follows the browser's language header, not the app's.
  const nameOf = (id: string, fallback: string) => {
    const row = countryNames?.find((c) => c.id === id);
    return row ? nameFor(row, i18n.language) : fallback;
  };
  const scopes: Scope[] = allowed.map((c) => ({ id: c.countryId, name: nameOf(c.countryId, c.code) }));
  const picked = choice !== 'all' && scopes.some((s) => s.id === choice) ? scopes.filter((s) => s.id === choice) : scopes;
  const ids = picked.map((s) => s.id);

  const problem = periodProblem(period);
  const unfinished = period.kind === 'custom' && !(period.from && period.to);
  const ready = ids.length > 0 && !problem && !unfinished;
  const periodKey = period.kind === 'custom' ? `custom:${period.from}:${period.to}` : period.kind;
  const query = useQuery({
    queryKey: ['dashboard', ids, periodKey],
    enabled: ready,
    // While a new period is being chosen or loaded the last figures stay on screen (with their own dates), so the pills stay put.
    placeholderData: keepPreviousData,
    retry: false,
    queryFn: async () => {
      const qs = new URLSearchParams();
      for (const id of ids) qs.append('countryIds', id);
      qs.set('period', period.kind);
      if (period.kind === 'custom') { qs.set('from', period.from); qs.set('to', period.to); }
      // The route guard checks the header country: it is one the user holds `dashboard` in (the service checks every id).
      const raw = await api<unknown>(`/api/dashboard?${qs}`, { headers: { 'x-country-id': ids[0]! } });
      const parsed = DashboardResponseSchema.safeParse(raw);
      if (!parsed.success) throw new Error('dashboard response shape');
      return parsed.data;
    },
  });

  const shown = useMemo(
    () => (query.data ? { ...query.data, countries: query.data.countries.map((c) => ({ ...c, name: nameOf(c.countryId, c.name) })) } : undefined),
    [query.data, countryNames, i18n.language],
  );

  // Names of people are permission-gated: only the chosen countries where `records` (events) or `approve_applications` (pending) is held are asked about,
  // and the header names one of them (the first dashboard country may not hold either).
  const eventIds = holders(ids, new Set(countriesWith(me, 'records').map((c) => c.countryId)));
  const appIds = holders(ids, new Set(countriesWith(me, 'approve_applications').map((c) => c.countryId)));
  const recentIds = ids.filter((id) => eventIds.includes(id) || appIds.includes(id));
  const recentQuery = useQuery({
    queryKey: ['dashboard-recent', recentIds, lang],
    enabled: ready && recentIds.length > 0,
    placeholderData: keepPreviousData,
    retry: false,
    queryFn: async () => {
      const qs = new URLSearchParams();
      for (const id of recentIds) qs.append('countryIds', id);
      const raw = await api<unknown>(`/api/dashboard/recent?${qs}`, { headers: { 'x-country-id': recentIds[0]! } });
      const parsed = RecentSchema.safeParse(raw);
      if (!parsed.success) throw new Error('recent response shape');
      return parsed.data;
    },
  });
  // This month's messaging and public-apply tiles. They are extra: when they cannot be read nothing is shown (the rest of the page stands).
  const reachQuery = useQuery({
    queryKey: ['dashboard-reach', ids],
    enabled: ready,
    retry: false,
    queryFn: async () => {
      const qs = new URLSearchParams();
      for (const id of ids) qs.append('countryIds', id);
      const raw = await api<unknown>(`/api/dashboard/messaging?${qs}`, { headers: { 'x-country-id': ids[0]! } });
      const parsed = ReachDashboardSchema.safeParse(raw);
      if (!parsed.success) throw new Error('reach response shape');
      return parsed.data;
    },
  });
  // The 5b blocks (By tag, Outside aid reported, Possible same home): extra like the tiles above, so a failed read shows nothing.
  const insightsQuery = useQuery({
    queryKey: ['dashboard-insights', ids],
    enabled: ready,
    retry: false,
    queryFn: async () => {
      const qs = new URLSearchParams();
      for (const id of ids) qs.append('countryIds', id);
      const raw = await api<unknown>(`/api/dashboard/insights?${qs}`, { headers: { 'x-country-id': ids[0]! } });
      const parsed = InsightsDashboardSchema.safeParse(raw);
      if (!parsed.success) throw new Error('insights response shape');
      return parsed.data;
    },
  });
  const recentError = recentQuery.isError ? (recentQuery.error instanceof ApiError ? apiErrorText(recentQuery.error, t) : t('dashboard.recentFailed')) : null;
  // Export needs the `export` permission in the countries listed. The panel offers the chosen countries that hold it.
  const exportIds = new Set(countriesWith(me, 'export').map((c) => c.countryId));
  const exportOptions = scopes.filter((s) => exportIds.has(s.id));
  const exportPeriod: Period | null = period.kind === 'custom' ? (period.from && period.to && !problem ? period : null) : period;
  const closeExport = () => { setExporting(false); setTimeout(() => exportButton.current?.focus(), 0); };
  const canManagePartners = ids.some((id) => countriesWith(me, 'partners').some((c) => c.countryId === id));
  const canOpenHomeMatches = countriesWith(me, 'beneficiaries').length > 0;

  const eyebrow = t('dashboard.overview', { month: new Intl.DateTimeFormat(localeFor(lang), { month: 'long', year: 'numeric', numberingSystem: 'latn' }).format(new Date()) });
  const pick = (p: Period) => { setCustom({ from: '', to: '' }); setPeriod(p); };
  const editCustom = (next: { from: string; to: string }) => { setCustom(next); setPeriod({ kind: 'custom', ...next }); };

  return (
    <section className="page dash-page">
      <PageHeader
        eyebrow={eyebrow}
        title={t('dashboard.title')}
        actions={(
          <>
            {scopes.length === 1 && (
              <div className="field dash-field">
                <span className="label">{t('dashboard.country')}</span>
                <span className="dash-country-name">{scopes[0]!.name}</span>
              </div>
            )}
            <div className="field dash-field">
              <label className="label" htmlFor="dash-period">{t('dashboard.period')}</label>
              <select id="dash-period" value={period.kind === 'custom' ? CUSTOM : period.kind} onChange={(e) => (e.target.value === CUSTOM ? editCustom(custom) : pick({ kind: e.target.value as (typeof STANDARD_PERIODS)[number] }))}>
                {STANDARD_PERIODS.map((k) => <option key={k} value={k}>{t(`dashboard.periods.${k}`)}</option>)}
                <option value={CUSTOM}>{t('dashboard.periods.custom')}</option>
              </select>
            </div>
            {exportOptions.length > 0 && (
              <button type="button" className="primary dash-export" ref={exportButton} aria-expanded={exporting} onClick={() => setExporting(true)}>
                <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3v12M7 10l5 5 5-5M5 21h14" /></svg>
                {t('exports.button')}
              </button>
            )}
          </>
        )}
      />
      {scopes.length > 1 && (
        <nav aria-label={t('dashboard.country')} className="dash-countries">
          <PillGroup
            name="dash-country" legend={t('dashboard.country')} hideLegend value={choice} onChange={setChoice}
            options={[['all', t('dashboard.allCountries')], ...scopes.map((s) => [s.id, s.name] as const)]}
          />
        </nav>
      )}
      {period.kind === 'custom' && (
        <div className="dash-custom">
          <div className="field dash-field">
            <label className="label" htmlFor="dash-from">{t('dashboard.from')}</label>
            <input id="dash-from" type="date" value={custom.from} onChange={(e) => editCustom({ ...custom, from: e.target.value })} />
          </div>
          <div className="field dash-field">
            <label className="label" htmlFor="dash-to">{t('dashboard.to')}</label>
            <input id="dash-to" type="date" value={custom.to} onChange={(e) => editCustom({ ...custom, to: e.target.value })} />
          </div>
        </div>
      )}
      {exporting && exportOptions.length > 0 && (
        <ExportDialog
          options={exportOptions}
          initialIds={exportOptions.filter((o) => ids.includes(o.id)).map((o) => o.id)}
          initialPeriod={exportPeriod ?? { kind: 'month' }}
          page={{ countryIds: ids, period: exportPeriod ?? { kind: 'month' }, versions: (query.isPlaceholderData ? [] : query.data?.countries ?? []).map((c) => ({ countryId: c.countryId, version: c.snapshotVersion })) }}
          lang={lang}
          rangeText={shown && !query.isPlaceholderData ? (rangeInfo(shown, lang).same ? rangeInfo(shown, lang).text : undefined) : undefined}
          onClose={closeExport}
          onStale={() => void qc.invalidateQueries({ queryKey: ['dashboard'] })}
        />
      )}
      {problem && <Notice kind="error">{t(`errors.${problem.code}`, problem.params)}</Notice>}
      {ready && query.isPending && <p aria-busy="true">{t('common.loading')}</p>}
      {query.isError && !isCountryLocked(query.error) && <Notice kind="error">{query.error instanceof ApiError ? apiErrorText(query.error, t) : t('dashboard.loadFailed')}</Notice>}
      {recentError && !problem && !isCountryLocked(recentQuery.error) && <Notice kind="error">{recentError}</Notice>}
      {shown && !problem && <DashboardView data={shown} period={period} busy={query.isPlaceholderData} onPick={pick} recent={recentQuery.data} canManagePartners={canManagePartners} reach={reachQuery.data} insights={insightsQuery.data} canOpenHomeMatches={canOpenHomeMatches} />}
    </section>
  );
}
