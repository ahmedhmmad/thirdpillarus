import { useInfiniteQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../../api/client';
import { useCountries, type Page } from '../../api/hooks';
import { formatDate, type Lang } from '../../i18n/format';
import { Notice } from '../../ui/Field';
import { Ltr } from '../../ui/Ltr';

interface Entry {
  id: string; at: string; tableName: string | null; rowId: string | null; action: string;
  before: Record<string, unknown> | null; after: Record<string, unknown> | null; changedFields: string[] | null;
  userId: string | null; kind: 'row' | 'business'; reason: string | null; context: Record<string, unknown> | null;
}

export function Audit() {
  const { t, i18n } = useTranslation();
  const lang = (i18n.language === 'ar' ? 'ar' : 'en') as Lang;
  const viewerTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const q = useInfiniteQuery({
    queryKey: ['audit'],
    initialPageParam: '',
    queryFn: ({ pageParam }) => api<Page<Entry>>(`/api/audit?limit=50${pageParam ? `&cursor=${encodeURIComponent(pageParam)}` : ''}`),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const countries = useCountries().data?.items ?? [];
  // The row's country (the country itself, a country_id column, or the business context) sets its time zone; UTC otherwise.
  const zoneOf = (r: Entry): string => {
    const id = r.tableName === 'countries' ? r.rowId : ((r.after?.country_id ?? r.before?.country_id ?? r.context?.countryId) as string | undefined);
    return countries.find((c) => c.id === id)?.timeZone ?? 'UTC';
  };
  const rows = q.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <section>
      <h1>{t('audit.title')}</h1>
      {q.isPending ? <p>{t('common.loading')}</p> : q.isError ? <Notice kind="error">{t('common.error')}</Notice> : rows.length === 0 ? <p>{t('common.none')}</p> : (
        <table className="table">
          <thead><tr><th>{t('audit.when')}</th><th>{t('audit.who')}</th><th>{t('audit.kind')}</th><th>{t('audit.what')}</th><th>{t('audit.reason')}</th><th>{t('audit.details')}</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td>{formatDate(new Date(r.at), zoneOf(r), viewerTz, lang)}</td>
                <td>{r.userId ? <Ltr>{r.userId.slice(0, 8)}</Ltr> : t('audit.system')}</td>
                <td>{t(r.kind === 'row' ? 'audit.row' : 'audit.business')}</td>
                <td><Ltr>{[r.tableName, r.action].filter(Boolean).join(' · ')}</Ltr></td>
                <td dir="auto">{r.reason ?? ''}</td>
                <td><Ltr>{r.changedFields?.length ? r.changedFields.join(', ') : r.context ? JSON.stringify(r.context) : ''}</Ltr></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {q.hasNextPage && <button type="button" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>{t('common.loadMore')}</button>}
    </section>
  );
}
