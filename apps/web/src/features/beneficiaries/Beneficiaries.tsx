import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router-dom';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { HOUSEHOLD_STATUSES } from '@bms/shared';
import { api } from '../../api/client';
import { nameFor, useCountries, type Page } from '../../api/hooks';
import { Notice } from '../../ui/Field';
import { Ltr } from '../../ui/Ltr';
import { formatNumber, type Lang } from '../../i18n/format';
import { countriesWith, hasPermission, useMe } from '../auth/me';
import { errorKey } from './errors';
import { nameOf, type HouseholdRow } from './types';
import { ZakatStatus } from './zakat';

const ZAKAT_FILTERS = ['eligible', 'not_eligible_nisab', 'not_eligible_banu_hashim', 'not_eligible_non_muslim', 'needs_review'] as const;
interface ProgramRow { id: string; nameAr: string; nameEn: string }
const SOURCES = ['staff', 'import'] as const;
const FILTERS = ['q', 'status', 'zakat', 'source', 'programId'] as const;
export const SEARCH_DEBOUNCE_MS = 300;

export function Beneficiaries() {
  const { t, i18n } = useTranslation();
  const lang = (i18n.language === 'ar' ? 'ar' : 'en') as Lang;
  const me = useMe().data;
  const countries = useCountries().data?.items;
  const allowed = countriesWith(me, 'beneficiaries');
  const [sp, setSp] = useSearchParams();
  const country = allowed.find((c) => c.countryId === sp.get('country')) ?? allowed[0];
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

  const countryId = country?.countryId;
  // Program names need the global `programs` permission; without it the list shows only a count.
  const canPrograms = hasPermission(me, 'programs');
  const programs = useQuery({ queryKey: ['programs'], queryFn: () => api<Page<ProgramRow>>('/api/programs?limit=200'), enabled: canPrograms, staleTime: 30 * 60_000, retry: false });
  const programList = programs.data?.items ?? [];
  const programNames = (r: HouseholdRow) => r.programs.map((p) => programList.find((x) => x.id === p.id)).filter((x): x is ProgramRow => Boolean(x)).map((x) => nameFor(x, lang)).join(', ');
  const list = useInfiniteQuery({
    queryKey: ['households', countryId, filter],
    enabled: Boolean(countryId),
    initialPageParam: '',
    queryFn: ({ pageParam }) => {
      const p = new URLSearchParams();
      for (const k of FILTERS) if (filter[k]) p.set(k, filter[k]);
      if (pageParam) p.set('cursor', pageParam);
      return api<Page<HouseholdRow>>(`/api/households?${p}`, { headers: { 'x-country-id': countryId! } });
    },
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    retry: false,
  });
  const rows = list.data?.pages.flatMap((p) => p.items) ?? [];

  if (!country) {
    return (
      <section>
        <h1>{t('beneficiaries.title')}</h1>
        <p role="alert">{t('common.forbidden')}</p>
      </section>
    );
  }
  return (
    <section>
      <h1>{t('beneficiaries.title')}</h1>
      {hasPermission(me, 'intake') && <p><Link to="/intake">{t('nav.intake')}</Link></p>}
      <form className="grid" role="search" onSubmit={(e) => e.preventDefault()}>
        {allowed.length > 1 && (
          <div className="field">
            <label className="label" htmlFor="bn-country">{t('common.country')}</label>
            <select id="bn-country" value={country.countryId} onChange={(e) => setParam('country', e.target.value)}>
              {allowed.map((c) => {
                const row = countries?.find((x) => x.id === c.countryId);
                return <option key={c.countryId} value={c.countryId}>{row ? nameFor(row, lang) : c.code}</option>;
              })}
            </select>
          </div>
        )}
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
      {list.data && rows.length === 0 && <p>{t('beneficiaries.empty')}</p>}
      {rows.length > 0 && (
        <table className="table">
          <thead>
            <tr>
              <th>{t('beneficiaries.col.ref')}</th>
              <th>{t('beneficiaries.col.head')}</th>
              <th>{t('beneficiaries.col.familyType')}</th>
              <th>{t('beneficiaries.col.dependents')}</th>
              <th>{t('beneficiaries.col.programs')}</th>
              <th>{t('beneficiaries.col.zakat')}</th>
              <th>{t('beneficiaries.col.status')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td>{r.refCode ? <Ltr>{r.refCode}</Ltr> : t('beneficiaries.noRef')}</td>
                <td dir="auto"><Link to={`/beneficiaries/${r.id}?country=${country.countryId}`}>{nameOf(r.head, lang) || t('beneficiaries.noHead')}</Link></td>
                <td>{r.familyType ? t(`intake.familyType.${r.familyType}`, { defaultValue: t('beneficiaries.other') }) : ''}</td>
                <td>{formatNumber(r.dependents, lang)}</td>
                <td data-testid="programs-cell">{canPrograms && programs.data ? programNames(r) || '-' : formatNumber(r.programs.length, lang)}</td>
                <td><ZakatStatus status={r.zakat} /></td>
                <td>{t(`beneficiaries.statuses.${r.status}`, { defaultValue: t('beneficiaries.other') })}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {list.hasNextPage && (
        <button type="button" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>{t('common.loadMore')}</button>
      )}
    </section>
  );
}
