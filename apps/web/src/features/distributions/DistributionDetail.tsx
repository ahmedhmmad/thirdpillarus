import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router-dom';
import { Money } from '@bms/shared';
import { api } from '../../api/client';
import { apiErrorText, refusalText } from '../../api/error-text';
import { isCountryLocked } from '../../api/locked';
import { nameFor, useCountries, type Page } from '../../api/hooks';
import { useWorkspace } from '../../app/workspace';
import { WorkspaceGate } from '../../app/WorkspaceGate';
import { screenCountry } from '../../app/workspace-model';
import { formatDay, formatMoney, formatNumber, type Lang } from '../../i18n/format';
import { EmptyState } from '../../ui/EmptyState';
import { Notice } from '../../ui/Field';
import { DateText, Ltr } from '../../ui/Ltr';
import { useMe } from '../auth/me';
import { AddRecipients } from './AddRecipients';
import { CloseBar } from './CloseBar';
import { EmergencyEdit } from './EmergencyEdit';
import { canRequestReversal, ltr, exceptionCounts, isOpen, kpiExceptions, perUnit, tally, valueGiven, type DistView, type FundingSummaryData, type RecipientData, type SheetData } from './detail-model';
import { FundingTable } from './FundingTable';
import { RecipientRow } from './RecipientRow';
import { SignedSheets } from './SignedSheets';
import { StaffPanel } from './StaffPanel';
import { StationsPanel } from './StationsPanel';
import './distributions.css';

const TABS = ['all', 'collected', 'late', 'waiting', 'denied'] as const;
type Tab = (typeof TABS)[number];

/** The country's calendar day (YYYY-MM-DD) for "after the main day". */
const todayIn = (tz: string): string => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date());

/** Distribution detail (Distributions.dc.html): hero with four tiles, partner funding, recipients, signed list and close bar. */
export function DistributionDetail() {
  const { t } = useTranslation();
  const { id = '' } = useParams();
  const me = useMe().data;
  const allowed = (me?.countries ?? []).filter((c) => c.permissions.includes('distributions') || c.permissions.includes('distributions_view'));
  const at = screenCountry(useWorkspace().value, allowed);
  if (at.kind !== 'ok') return <WorkspaceGate className="page dl-page" title={t('distributions.detail.title')} kind={at.kind} />;
  return <Screen key={`${at.country.countryId}:${id}`} id={id} countryId={at.country.countryId} permissions={at.country.permissions} />;
}

function Screen({ id, countryId, permissions }: { id: string; countryId: string; permissions: string[] }) {
  const { t, i18n } = useTranslation();
  const lang = (i18n.language === 'ar' ? 'ar' : 'en') as Lang;
  const qc = useQueryClient();
  const headers = { 'x-country-id': countryId };
  const country = useCountries().data?.items.find((c) => c.id === countryId);
  const tz = country?.timeZone ?? 'UTC';
  const base = ['dist', countryId, id] as const;
  const refresh = () => { void qc.invalidateQueries({ queryKey: base }); void qc.invalidateQueries({ queryKey: ['distributions', countryId] }); };

  const view = useQuery({ queryKey: [...base, 'view'], queryFn: () => api<DistView>(`/api/distributions/${id}`, { headers }), retry: false });
  const recipients = useInfiniteQuery({
    queryKey: [...base, 'recipients'],
    queryFn: ({ pageParam }) => api<Page<RecipientData>>(`/api/distributions/${id}/recipients?${new URLSearchParams({ limit: '200', ...(pageParam ? { cursor: pageParam } : {}) })}`, { headers }),
    initialPageParam: '', getNextPageParam: (last) => last.nextCursor ?? undefined, enabled: view.isSuccess,
  });
  const funding = useQuery({ queryKey: [...base, 'funding'], queryFn: () => api<FundingSummaryData>(`/api/distributions/${id}/funding-summary`, { headers }), enabled: view.isSuccess });
  const sheetsQ = useQuery({ queryKey: [...base, 'sheets'], queryFn: () => api<SheetData[]>(`/api/distributions/${id}/signed-sheets`, { headers }), enabled: view.isSuccess });

  const [tab, setTab] = useState<Tab>('all');
  const [text, setText] = useState('');
  const [adding, setAdding] = useState(false);
  const [emergency, setEmergency] = useState(false);
  const emergencyOpener = useRef<HTMLButtonElement>(null);
  const rows = useMemo(() => recipients.data?.pages.flatMap((p) => p.items) ?? [], [recipients.data]);
  const sheets = (sheetsQ.data ?? []).filter((s) => s.removedAt === null);

  if (view.isPending) return <section className="page dl-page"><p>{t('common.loading')}</p></section>;
  if (view.isError) return <section className="page dl-page"><Link to="/distributions" className="dl-link">{t('distributions.detail.back')}</Link>{!isCountryLocked(view.error) && <Notice kind="error">{apiErrorText(view.error, t)}</Notice>}</section>;
  const d = view.data;
  const open = isOpen(d);
  const canReopen = permissions.includes('approve_overrides');
  const money = (m: Money) => formatMoney(m, lang);
  const per = perUnit(d.items, d.currency);
  const given = d.givenValue ? Money.parse(d.givenValue.amount, d.givenValue.currency) : valueGiven(d.items, d.currency, d.recipientsCollected);
  const ex = kpiExceptions(exceptionCounts(rows, d.duplicateCount));
  const counts = tally(rows);
  const lateCount = rows.filter((r) => r.collection?.late).length;
  const afterMainDay = todayIn(tz) > d.date;
  // View only (distributions_view): the same screen with no create, edit, mark, print or close controls.
  const readOnly = !permissions.includes('distributions');
  const perms = {
    collecting: d.status === 'scheduled' && !readOnly, afterMainDay,
    canReverse: canRequestReversal(permissions), readOnly, seeFiles: permissions.includes('records'),
  };
  // On the day itself: a Country Manager, or a System Admin (view only otherwise), can still change the place or the dates, with a reason.
  const canEmergency = d.live && canReopen;
  const emergencyButton = canEmergency
    && <button ref={emergencyOpener} type="button" className="dd-edit" aria-expanded={emergency} onClick={() => setEmergency((e) => !e)}>{t('distributions.detail.emergency.open')}</button>;
  const editable = d.status === 'pending' || (d.status === 'scheduled' && !d.live);
  const q = text.trim().toLowerCase();
  const shown = rows.filter((r) => r.status !== 'removed' && (q === '' || `${r.name} ${r.householdRef ?? ''}`.toLowerCase().includes(q))
    && (tab === 'all' || (tab === 'late' ? r.collection?.late === true : tab === 'waiting' ? r.status === 'waiting' || r.status === 'absent' : r.status === tab)));
  const itemsText = d.items.map((i) => t(`distributions.kinds.${i.kind}`)).join(' + ');
  const time = d.startTime && d.endTime ? `${d.startTime}–${d.endTime}` : '';
  const eyebrow = `${t(`distributions.detail.eyebrow.${d.live ? 'live' : d.status}`)} · ${d.refCode}`;
  const lockNote = editable ? t('distributions.detail.lock.editable', { status: t(`distributions.list.status.${d.status}`) })
    : t(d.live ? 'distributions.detail.lock.live' : d.status === 'cancelled' ? 'distributions.detail.lock.cancelled' : 'distributions.detail.lock.closed');
  const heldFootnote = d.fundingSource === 'held_trust';

  return (
    <section className="page dl-page dd-page">
      <Link to="/distributions" className="dl-link">{t('distributions.detail.back')}</Link>
      <div className="dl-layout">
        <div className="dl-main dd-main">
          <section className="dd-hero" aria-labelledby="dd-title">
            <div className="dd-hero-head">
              <div className="dd-hero-text">
                <span className="dd-eyebrow">{eyebrow}</span>
                <h1 id="dd-title" dir="auto">{d.title}</h1>
                <span className="dd-line">
                  <span dir="auto">{nameFor({ nameAr: d.programNameAr, nameEn: d.programNameEn }, lang)}</span>
                  {country ? <> · <span dir="auto">{nameFor(country, lang)}</span></> : null}
                  {' · '}<DateText>{formatDay(d.date, lang)}</DateText>{time && <>{' '}<Ltr>{time}</Ltr></>}
                  {' · '}<span dir="auto">{d.locationName}</span>
                </span>
              </div>
              {readOnly ? <div className="dd-hero-side"><span className="dd-lock">{t('distributions.detail.viewOnly')}</span>{emergencyButton}</div> : <div className="dd-hero-side">
                {editable
                  ? <Link to={`/distributions/${d.id}/edit`} className="dd-edit">{t('distributions.detail.edit')}</Link>
                  : <span className="dd-edit off" aria-disabled="true" role="link">{t('distributions.detail.edit')}</span>}
                <span className="dd-lock">{lockNote}</span>
                {emergencyButton}
                {d.status === 'scheduled' && <Link to={`/distributions/${d.id}/scan`} className="dd-edit">{t('distributions.detail.scan')}</Link>}
                {open && <Link to={`/distributions/${d.id}/tokens/print`} className="dd-edit">{t('distributions.detail.cards')}</Link>}
              </div>}
            </div>
            <div className="dd-kpis">
              <div className="dd-kpi"><span className="dd-kpi-label">{t('distributions.detail.kpi.collected')}</span><span className="dd-kpi-value"><Ltr>{formatNumber(d.recipientsCollected, lang)} / {formatNumber(d.recipientsTotal, lang)}</Ltr></span></div>
              <div className="dd-kpi">
                <span className="dd-kpi-label">{t(d.unit === 'person' ? 'distributions.detail.kpi.perPerson' : 'distributions.detail.kpi.perHousehold')}</span>
                <span className="dd-kpi-value">{itemsText}</span>
                <span className="dd-kpi-sub">{t('distributions.detail.kpi.valued', { value: ltr(money(per)) })}{d.ownAmounts && ` · ${t('distributions.detail.kpi.own')}`}</span>
              </div>
              <div className="dd-kpi"><span className="dd-kpi-label">{t('distributions.detail.kpi.value')}</span><span className="dd-kpi-value"><Ltr>{money(given)}</Ltr></span></div>
              <div className="dd-kpi">
                <span className="dd-kpi-label">{t('distributions.detail.kpi.exceptions')}</span>
                <span className="dd-kpi-value"><Ltr>{formatNumber(ex.total, lang)}</Ltr></span>
                {ex.parts.length > 0 && <span className="dd-kpi-sub">{ex.parts.map((p) => t(`distributions.detail.kpi.part.${p.key}`, { count: p.count, n: formatNumber(p.count, lang) })).join(' · ')}</span>}
              </div>
            </div>
          </section>

          {canEmergency && emergency && <EmergencyEdit dist={d} countryId={countryId} canAddLocation={permissions.includes('locations')} onSaved={refresh} onClose={() => { setEmergency(false); emergencyOpener.current?.focus(); }} />}

          {funding.data && <FundingTable dist={d} summary={funding.data} countryId={countryId} lang={lang} onSaved={refresh} readOnly={readOnly} />}
          {funding.isError && !isCountryLocked(funding.error) && <Notice kind="error">{apiErrorText(funding.error, t)}</Notice>}

          <StationsPanel dist={d} rows={rows} countryId={countryId} lang={lang} onChanged={refresh} readOnly={readOnly} />

          <StaffPanel dist={d} countryId={countryId} onChanged={refresh} readOnly={readOnly} />

          <section className="card dd-card dd-recipients" aria-labelledby="dd-h-recipients">
            <div className="dd-card-head">
              <span className="dd-card-title">
                <h2 id="dd-h-recipients">{t('distributions.detail.recipients.title')}</h2>
                <span className="dl-hint">{t('distributions.detail.recipients.intro')}</span>
                <span className="dl-hint">{d.lateUntil ? t('distributions.detail.recipients.window', { date: formatDay(d.date, lang), until: formatDay(d.lateUntil, lang) }) : t('distributions.detail.recipients.windowDay', { date: formatDay(d.date, lang) })}</span>
              </span>
              {open && !readOnly && <button type="button" className="primary compact" aria-expanded={adding} onClick={() => setAdding((a) => !a)}>{t('distributions.detail.recipients.add')}</button>}
            </div>
            {d.status === 'closed' && <p className="dl-hint">{refusalText('distribution_closed', { needsPermission: 'approve_overrides' }, t)}</p>}
            {d.status === 'pending' && <p className="dl-hint">{refusalText('not_scheduled', {}, t)}</p>}
            {adding && open && !readOnly && <AddRecipients dist={d} countryId={countryId} lang={i18n.language} onAdded={refresh} onClose={() => setAdding(false)} />}
            <div className="dd-tabs" role="group" aria-label={t('distributions.detail.recipients.tabs')}>
              {TABS.map((k) => {
                const n = k === 'all' ? counts.collected + counts.waiting + counts.absent + counts.denied : k === 'late' ? lateCount : k === 'waiting' ? counts.waiting + counts.absent : counts[k];
                return <button key={k} type="button" className="pill" aria-pressed={tab === k} onClick={() => setTab(k)}>{t(`distributions.detail.recipients.tab.${k}`)} · {formatNumber(n, lang)}</button>;
              })}
            </div>
            <input type="search" className="dl-search" aria-label={t('distributions.detail.recipients.search')} placeholder={t('distributions.detail.recipients.searchPlaceholder')} value={text} onChange={(e) => setText(e.target.value)} />
            {recipients.isPending ? <p>{t('common.loading')}</p> : recipients.isError ? (isCountryLocked(recipients.error) ? null : <Notice kind="error">{apiErrorText(recipients.error, t)}</Notice>) : shown.length === 0 ? (
              <EmptyState>{t(rows.length === 0 ? 'distributions.detail.recipients.none' : 'distributions.detail.recipients.noMatch')}</EmptyState>
            ) : (
              <div className="dd-recipient-list" role="list" aria-label={t('distributions.detail.recipients.title')}>
                {shown.map((r) => <RecipientRow key={r.id} row={r} dist={d} countryId={countryId} lang={lang} tz={tz} perms={perms} onChanged={refresh} />)}
              </div>
            )}
            {recipients.hasNextPage && <button type="button" className="neutral" disabled={recipients.isFetchingNextPage} onClick={() => void recipients.fetchNextPage()}>{t('common.loadMore')}</button>}
            {heldFootnote && <p className="dl-hint">{t('distributions.detail.recipients.held')}</p>}
          </section>

          <section className="card dd-card dd-sheets" aria-labelledby="dd-h-sheets">
            <SignedSheets dist={d} sheets={sheets} countryId={countryId} lang={lang} tz={tz} onChanged={refresh} readOnly={readOnly} />
            {sheetsQ.isError && !isCountryLocked(sheetsQ.error) && <Notice kind="error">{apiErrorText(sheetsQ.error, t)}</Notice>}
            {!readOnly && <CloseBar dist={d} pendingRateCount={d.pendingRateCount} sheetCount={sheets.length} countryId={countryId} canReopen={canReopen} onChanged={refresh} />}
          </section>
        </div>
      </div>
    </section>
  );
}
