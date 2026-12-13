import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router-dom';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { HOUSEHOLD_STATUSES } from '@bms/shared';
import { api } from '../../api/client';
import { nameFor, type Page } from '../../api/hooks';
import { screenCountry } from '../../app/workspace-model';
import { useWorkspace } from '../../app/workspace';
import { EmptyState } from '../../ui/EmptyState';
import { Badge, householdTone } from '../../ui/Badge';
import { PageHeader } from '../../ui/PageHeader';
import { TableWrap } from '../../ui/TableWrap';
import { Notice } from '../../ui/Field';
import { DateText, Ltr } from '../../ui/Ltr';
import { formatDay, formatNumber, type Lang } from '../../i18n/format';
import { countriesWith, hasPermission, useMe } from '../auth/me';
import { errorKey } from './errors';
import { nameOf, type HouseholdRow } from './types';
import { ZakatStatus } from './zakat';
import './beneficiaries.css';

const ZAKAT_FILTERS = ['eligible', 'not_eligible_nisab', 'not_eligible_banu_hashim', 'not_eligible_non_muslim', 'needs_review'] as const;
interface ProgramRow { id: string; nameAr: string; nameEn: string }
const SOURCES = ['staff', 'import'] as const;
const FILTERS = ['q', 'status', 'zakat', 'source', 'programId'] as const;
export const SEARCH_DEBOUNCE_MS = 300;

export function Beneficiaries() {
  const { t } = useTranslation();
  const me = useMe().data;
  const at = screenCountry(useWorkspace().value, countriesWith(me, 'beneficiaries'));
  if (at.kind !== 'ok') {
    return (
      <section>
        <h1>{t('beneficiaries.title')}</h1>
        {at.kind === 'pick' ? <EmptyState>{t('shell.pickCountry')}</EmptyState> : <p role="alert">{t('common.forbidden')}</p>}
      </section>
    );
  }
  // Keyed by country: a workspace switch starts the list afresh, so nothing from one country is sent under another.
  return <BeneficiaryList key={at.country.countryId} country={at.country} />;
}

function BeneficiaryList({ country }: { country: { countryId: string } }) {
  const { t, i18n } = useTranslation();
  const lang = (i18n.language === 'ar' ? 'ar' : 'en') as Lang;
  const me = useMe().data;
  const [sp, setSp] = useSearchParams();
  const filter = Object.fromEntries(FILTERS.map((k) => [k, sp.get(k) ?? ''])) as Record<(typeof FILTERS)[number], string>;

  const setParam = (k: string, v: string) =>
    setSp((prev) => {
      const next = new URLSearchParams(prev);
      if (v) next.set(k, v);
      else next.delete(k);
      return next;
    }, { replace: true });

  // The search box types freely; the URL (and so the request) follows after a short pause.
  const [text, setText] = useState(filter.q);
  useEffect(() => {
    if (text.trim() === filter.q) return;
    const id = setTimeout(() => setParam('q', text.trim()), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(id);
  }, [text]);

  const countryId = country.countryId;
  // Program names need the global `programs` permission; without it the list shows only a count.
  const canPrograms = hasPermission(me, 'programs');
  const programs = useQuery({ queryKey: ['programs'], queryFn: () => api<Page<ProgramRow>>('/api/programs?limit=200'), enabled: canPrograms, staleTime: 30 * 60_000, retry: false });
  const programList = programs.data?.items ?? [];
  const programNames = (r: HouseholdRow) => r.programs.map((p) => programList.find((x) => x.id === p.id)).filter((x): x is ProgramRow => Boolean(x)).map((x) => nameFor(x, lang));
  const list = useInfiniteQuery({
    queryKey: ['households', countryId, filter],
    initialPageParam: '',
    queryFn: ({ pageParam }) => {
      const p = new URLSearchParams();
      for (const k of FILTERS) if (filter[k]) p.set(k, filter[k]);
      if (pageParam) p.set('cursor', pageParam);
      return api<Page<HouseholdRow>>(`/api/households?${p}`, { headers: { 'x-country-id': countryId } });
    },
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    retry: false,
  });
  const rows = list.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <section className="bn-page">
      <PageHeader
        eyebrow={t('beneficiaries.eyebrow')}
        title={t('beneficiaries.title')}
        actions={hasPermission(me, 'intake') ? <Link className="bn-new" to="/intake">{t('nav.intake')}</Link> : undefined}
      />
      <form className="card bn-filters" role="search" onSubmit={(e) => e.preventDefault()}>
        <div className="field">
          <label className="label" htmlFor="bn-q">{t('beneficiaries.search')}</label>
          <input id="bn-q" type="search" dir="auto" value={text} onChange={(e) => setText(e.target.value)} />
        </div>
        <div className="field">
          <label className="label" htmlFor="bn-status">{t('beneficiaries.status')}</label>
          <select id="bn-status" value={filter.status} onChange={(e) => setParam('status', e.target.value)}>
            <option value="">{t('beneficiaries.any')}</option>
            {HOUSEHOLD_STATUSES.map((s) => <option key={s} value={s}>{t(`beneficiaries.statuses.${s}`)}</option>)}
          </select>
        </div>
        <div className="field">
          <label className="label" htmlFor="bn-zakat">{t('beneficiaries.zakat.label')}</label>
          <select id="bn-zakat" value={filter.zakat} onChange={(e) => setParam('zakat', e.target.value)}>
            <option value="">{t('beneficiaries.any')}</option>
            {ZAKAT_FILTERS.map((z) => <option key={z} value={z}>{t(`intake.zakat.outcome.${z}`)}</option>)}
          </select>
        </div>
        {canPrograms && programList.length > 0 && (
          <div className="field">
            <label className="label" htmlFor="bn-program">{t('beneficiaries.program')}</label>
            <select id="bn-program" value={filter.programId} onChange={(e) => setParam('programId', e.target.value)}>
              <option value="">{t('beneficiaries.any')}</option>
              {programList.map((p) => <option key={p.id} value={p.id}>{nameFor(p, lang)}</option>)}
            </select>
          </div>
        )}
        <div className="field">
          <label className="label" htmlFor="bn-source">{t('beneficiaries.source')}</label>
          <select id="bn-source" value={filter.source} onChange={(e) => setParam('source', e.target.value)}>
            <option value="">{t('beneficiaries.any')}</option>
            {SOURCES.map((s) => <option key={s} value={s}>{t(`beneficiaries.sources.${s}`)}</option>)}
          </select>
        </div>
      </form>

      {list.isError && <Notice kind="error">{t(errorKey(list.error))}</Notice>}
      {list.isPending && !list.isError && <p>{t('common.loading')}</p>}
      {list.data && rows.length === 0 && <EmptyState>{t('beneficiaries.empty')}</EmptyState>}
      {rows.length > 0 && (
        <div className="card bn-list">
        <TableWrap>
        <table className="table bn-table">
          <thead>
            <tr>
              <th>{t('beneficiaries.col.ref')}</th>
              <th>{t('beneficiaries.col.head')}</th>
              <th>{t('beneficiaries.col.familyType')}</th>
              <th>{t('beneficiaries.col.dependents')}</th>
              <th>{t('beneficiaries.col.programs')}</th>
              <th className="num">{t('beneficiaries.col.approved')}</th>
              <th>{t('beneficiaries.col.zakat')}</th>
              <th>{t('beneficiaries.col.status')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="bn-ref">{r.refCode ? <Ltr>{r.refCode}</Ltr> : t('beneficiaries.noRef')}</td>
                <td dir="auto"><Link className="bn-name" to={`/beneficiaries/${r.id}?country=${country.countryId}`}>{nameOf(r.head, lang) || t('beneficiaries.noHead')}</Link></td>
                <td>{r.familyType ? t(`intake.familyType.${r.familyType}`, { defaultValue: t('beneficiaries.other') }) : ''}</td>
                <td className="num">{formatNumber(r.dependents, lang)}</td>
                <td data-testid="programs-cell">{canPrograms && programs.data ? <ProgramChips names={programNames(r)} /> : formatNumber(r.programs.length, lang)}</td>
                <td className="num bn-approved">{r.approvedAt ? <DateText>{formatDay(r.approvedAt, lang)}</DateText> : '—'}</td>
                <td><ZakatStatus status={r.zakat} /></td>
                <td><Badge tone={householdTone(r.status)}>{t(`beneficiaries.statuses.${r.status}`, { defaultValue: t('beneficiaries.other') })}</Badge></td>
              </tr>
            ))}
          </tbody>
        </table>
        </TableWrap>
        </div>
      )}
      {list.hasNextPage && (
        <button type="button" className="neutral bn-more" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>{t('common.loadMore')}</button>
      )}
    </section>
  );
}

function ProgramChips({ names }: { names: string[] }) {
  if (names.length === 0) return <>-</>;
  return <span className="bn-programs">{names.map((n) => <span key={n} className="chip" dir="auto">{n}</span>)}</span>;
}
