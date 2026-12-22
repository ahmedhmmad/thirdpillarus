import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query';
import type { ProgramBacklog as Backlog } from '@bms/shared';
import { api } from '../../api/client';
import { apiErrorText } from '../../api/error-text';
import { nameFor, useCountries } from '../../api/hooks';
import { BeneficiaryGate, BeneficiaryHeader } from '../../app/BeneficiaryHeader';
import { useWorkspace } from '../../app/workspace';
import { Badge } from '../../ui/Badge';
import { EmptyState } from '../../ui/EmptyState';
import { Notice } from '../../ui/Field';
import { Ltr } from '../../ui/Ltr';
import { formatNumber, type Lang } from '../../i18n/format';
import { countriesWith, useMe } from '../auth/me';
import { permissionMissing } from '../auth/RequirePermission';
import { nameOf } from '../beneficiaries/types';
import { fitPath, matchName } from './review-model';
import './review.css';

type Country = { countryId: string; permissions: string[] };

/** Approved families that match a program they are not in, one country at a time. Under "All countries" the pills choose which one (`in`), as in By program. */
export function ProgramBacklog() {
  const { t, i18n } = useTranslation();
  const me = useMe().data;
  const ws = useWorkspace().value;
  const countries = useCountries().data?.items;
  const [sp, setSp] = useSearchParams();
  const allowed = countriesWith(me, 'beneficiaries').filter((c) => ws === 'all' || c.countryId === ws);
  const country = allowed.find((c) => c.countryId === sp.get('in')) ?? allowed[0];
  if (!country) return <BeneficiaryGate className="rv-page" title={t('programBacklog.title')} kind="forbidden" forbidden={permissionMissing(t, 'beneficiaries')} />;
  return (
    <section className="rv-page">
      <BeneficiaryHeader title={t('programBacklog.title')} subtitle={t('programBacklog.subtitle')}>
        {allowed.length > 1 && (
          <div role="group" aria-label={t('byProgram.countries')} className="rv-kinds">
            {allowed.map((c) => {
              const row = countries?.find((x) => x.id === c.countryId);
              return <button key={c.countryId} type="button" className="pill" aria-pressed={c.countryId === country.countryId} onClick={() => setSp({ in: c.countryId }, { replace: true })}>{row ? nameFor(row, i18n.language) : c.code}</button>;
            })}
          </div>
        )}
      </BeneficiaryHeader>
      <ProgramBacklogList key={country.countryId} country={country} />
    </section>
  );
}

export function ProgramBacklogList({ country }: { country: Country }) {
  const { t, i18n } = useTranslation();
  const lang = (i18n.language === 'ar' ? 'ar' : 'en') as Lang;
  const { countryId, permissions: perms } = country;
  const [program, setProgram] = useState('');
  const list = useInfiniteQuery({
    queryKey: ['program-backlog', countryId, program],
    initialPageParam: '',
    queryFn: ({ pageParam }) => {
      const p = new URLSearchParams({ ...(program ? { program } : {}), ...(pageParam ? { cursor: pageParam } : {}) }).toString();
      return api<Backlog>(`/api/program-backlog${p ? `?${p}` : ''}`, { headers: { 'x-country-id': countryId } });
    },
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    placeholderData: keepPreviousData, // choosing a program keeps the pills in place
    retry: false,
  });
  if (list.isError) return <Notice kind="error">{apiErrorText(list.error, t)}</Notice>;
  if (!list.data) return <p>{t('common.loading')}</p>;
  const [first] = list.data.pages;
  const items = list.data.pages.flatMap((p) => p.items);
  const canOpen = perms.includes('intake') || perms.includes('records');
  const pill = (id: string, label: string, n: number) => <button key={id} type="button" className="pill" aria-pressed={program === id} onClick={() => setProgram(id)}>{label} · {formatNumber(n, lang)}</button>;
  return (
    <>
      {first!.programs.length > 0 && (
        <div className="rv-kinds" role="group" aria-label={t('programBacklog.filter')}>
          {pill('', t('programBacklog.all'), first!.families)}
          {first!.programs.map((p) => pill(p.id, nameFor(p, lang), p.families))}
        </div>
      )}
      <p className="rv-help">{t('programBacklog.medical')}</p>
      {items.length === 0 ? <EmptyState>{t('programBacklog.empty')}</EmptyState> : (
        <div className="card rv-list" aria-busy={list.isPlaceholderData}>
          {items.map((f) => {
            const name = nameOf(f.head, lang) || t('review.noHead');
            return (
              <article key={f.householdId} className="rv-item" data-testid="backlog-family">
                <div className="rv-row">
                  <div className="rv-main">
                    <div className="rv-title">
                      <h2 className="rv-name" dir="auto">{name}</h2>
                      <span className="rv-ref">{f.refCode ? <Ltr>{f.refCode}</Ltr> : `(${t('review.noRef')})`}</span>
                      <span className="rv-meta">{t('review.people', { n: f.people })}</span>
                    </div>
                    <ul className="rv-matches">
                      {f.programs.map((p) => <li key={p.id}><Badge tone={p.inReview ? 'info' : 'neutral'} compact>{matchName(p, t, lang)}</Badge></li>)}
                    </ul>
                  </div>
                  {canOpen && (
                    <div className="rv-actions">
                      <Link className="rv-open rv-open-main" aria-label={`${t('programBacklog.fit')}: ${name}`} to={fitPath(f.householdId, countryId)}>{t('programBacklog.fit')}</Link>
                    </div>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
      {list.hasNextPage && <button type="button" className="neutral rv-more" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>{t('common.loadMore')}</button>}
    </>
  );
}
