import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import { useCountries, type Page } from '../../api/hooks';
import { formatDate, type Lang } from '../../i18n/format';
import { Badge } from '../../ui/Badge';
import { EmptyState } from '../../ui/EmptyState';
import { Notice } from '../../ui/Field';
import { Ltr } from '../../ui/Ltr';
import { nameOf } from '../beneficiaries/types';
import { DecidePanel } from './DuplicatePair';
import { decisionErrorText, groupReviewItems, type DistributionReviewItem, type DistributionReviewKind } from './review-model';

const KINDS: readonly DistributionReviewKind[] = ['duplicate', 'override', 'missing_sheet'];
const TONE = { duplicate: 'warn', override: 'info', missing_sheet: 'warn' } as const;

/**
 * The Distributions tab of Needs review (Country Manager): second collections to decide, families added at the table to
 * acknowledge, and distributions closed without a signed sheet. One list call (oldest first, 50 a page, every kind), shown in
 * three titled sections; a pair loads only when its Decide panel opens.
 */
export function DistributionItems({ countryId, perms, lang }: { countryId: string; perms: readonly string[]; lang: Lang }) {
  const { t } = useTranslation();
  const tz = useCountries().data?.items.find((c) => c.id === countryId)?.timeZone ?? 'UTC';
  const q = useInfiniteQuery({
    queryKey: ['distribution-review', countryId],
    initialPageParam: '',
    queryFn: ({ pageParam }) => api<Page<DistributionReviewItem>>(`/api/distribution-review${pageParam ? `?cursor=${encodeURIComponent(pageParam)}` : ''}`, { headers: { 'x-country-id': countryId } }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    retry: false,
  });
  const groups = groupReviewItems(q.data?.pages.flatMap((p) => p.items) ?? []);
  const more = Boolean(q.hasNextPage);
  return (
    <>
      <p className="rv-intro">{t('review.distributions.intro')}</p>
      {q.isError && <Notice kind="error">{t('review.distributions.loadFailed')} <button type="button" className="quiet" onClick={() => void q.refetch()}>{t('history.reload')}</button></Notice>}
      {q.isPending && !q.isError && <p>{t('common.loading')}</p>}
      {q.data && KINDS.map((k) => (
        <section key={k} className="rv-money" aria-labelledby={`rv-dist-${k}`} data-testid={`distribution-${k}`}>
          <h2 id={`rv-dist-${k}`} className="rv-section">{t(`review.distributions.sections.${k}`)}</h2>
          {groups[k].length === 0 && !more && <EmptyState>{t(`review.distributions.empty.${k}`)}</EmptyState>}
          {groups[k].map((i) => <ItemCard key={`${i.kind}-${i.id}`} item={i} countryId={countryId} seeFiles={perms.includes('records')} tz={tz} lang={lang} />)}
        </section>
      ))}
      {more && <button type="button" className="neutral rv-more" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>{t('common.loadMore')}</button>}
    </>
  );
}

function ItemCard({ item: i, countryId, seeFiles, tz, lang }: { item: DistributionReviewItem; countryId: string; seeFiles: boolean; tz: string; lang: Lang }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const ack = useMutation({
    mutationFn: () => api(`/api/distribution-review/overrides/${i.id}/ack`, { method: 'POST', headers: { 'x-country-id': countryId } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['distribution-review', countryId] }),
  });
  const when = formatDate(new Date(i.at), tz, tz, lang);
  const head = { nameAr: i.headNameAr, nameEn: i.headNameEn };
  const reasonText = i.reason ? t(`distributions.overrideReasons.${i.reason}`, { defaultValue: i.reason }) : '';
  const distLink = <Link className="rv-open" to={`/distributions/${i.distributionId}`}>{t(i.kind === 'missing_sheet' ? 'review.distributions.attachSheet' : 'review.distributions.openDistribution')}</Link>;
  return (
    <article className="card rv-item" data-testid="distribution-review-item" data-kind={i.kind}>
      <div className="rv-row">
        <div className="rv-main">
          <div className="rv-title">
            <Badge tone={TONE[i.kind]} compact>{t(`review.distributions.kinds.${i.kind}`)}</Badge>
            <h3 className="rv-name" dir="auto">{i.kind === 'missing_sheet' ? i.distributionTitle : nameOf(head, lang) || t('review.noHead')}</h3>
            <span className="rv-ref">
              {i.kind === 'missing_sheet' ? <Ltr>{i.distributionRef}</Ltr> : i.householdRef ? <Ltr>{i.householdRef}</Ltr> : <span>({t('review.noRef')})</span>}
            </span>
          </div>
          {i.kind !== 'missing_sheet' && <p className="rv-meta" dir="auto">{t('review.distributions.distribution')}: {i.distributionTitle} · <Ltr>{i.distributionRef}</Ltr></p>}
          <p className="rv-meta">{t(i.kind === 'duplicate' ? 'review.distributions.secondAt' : i.kind === 'override' ? 'review.distributions.addedAt' : 'review.distributions.closedAt', { date: when })}</p>
          {reasonText && <p className="rv-meta" dir="auto">{t('review.distributions.reasonGiven')}: {reasonText}</p>}
        </div>
        <div className="rv-actions">
          {i.kind === 'duplicate' && <button type="button" className="primary compact" aria-expanded={open} onClick={() => setOpen(!open)}>{t('review.distributions.decide')}</button>}
          {i.kind === 'override' && <button type="button" className="primary compact" disabled={ack.isPending} onClick={() => ack.mutate()}>{ack.isPending ? t('review.distributions.acknowledging') : t('review.distributions.acknowledge')}</button>}
          {i.kind !== 'duplicate' && distLink}
        </div>
      </div>
      {ack.isError && <Notice kind="error">{decisionErrorText(ack.error, t, tz, lang)}</Notice>}
      {open && i.kind === 'duplicate' && <DecidePanel collectionId={i.id} countryId={countryId} seeFiles={seeFiles} tz={tz} lang={lang} onClose={() => setOpen(false)} />}
    </article>
  );
}
