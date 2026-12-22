import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState, type ChangeEvent } from 'react';
import { isCountryLocked, errorText } from '../../api/locked';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../../api/client';
import { apiErrorText } from '../../api/error-text';
import { nameFor, useCountries, type Page } from '../../api/hooks';
import { useWorkspace } from '../../app/workspace';
import { WorkspaceGate } from '../../app/WorkspaceGate';
import { screenCountry } from '../../app/workspace-model';
import { formatDay, formatNumber, type Lang } from '../../i18n/format';
import { Badge, type Tone } from '../../ui/Badge';
import { EmptyState } from '../../ui/EmptyState';
import { Notice } from '../../ui/Field';
import { Chevron, IconPlus } from '../../ui/icons';
import { DateText, Ltr } from '../../ui/Ltr';
import { PageHeader } from '../../ui/PageHeader';
import { TableWrap } from '../../ui/TableWrap';
import { useMe } from '../auth/me';
import { listStatus, type ListStatus } from './distribution-model';
import './distributions.css';

export interface DistributionListRow {
  id: string; refCode: string; title: string; status: string; live: boolean; date: string; programNameAr: string; programNameEn: string;
  locationName: string; unit: string; recipientsTotal: number; recipientsCollected: number; closedWithoutSheet: boolean;
}

const FILTERS = ['all', 'live', 'scheduled', 'pending', 'closed', 'cancelled', 'without_sheet'] as const;
type Filter = (typeof FILTERS)[number];
/** `without_sheet` is not a status: closed distributions that have no signed sheet (the dashboard's attention link, `?filter=without_sheet`). */
const matches = (f: Filter, r: DistributionListRow) => (f === 'all' ? true : f === 'without_sheet' ? r.closedWithoutSheet : listStatus(r) === f);
const TONE: Record<ListStatus, Tone> = { live: 'solid', scheduled: 'info', pending: 'warn', closed: 'neutral', cancelled: 'muted' };
const SHEET_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
const MAX_SHEET_BYTES = 10 * 1024 * 1024;

/** A file the page refuses before asking the server. */
class SheetProblem extends Error {
  constructor(readonly key: string) { super(key); }
}

/** Distributions (DistributionsList.dc.html): status pills with counts, search, then one row per distribution. */
export function DistributionsList() {
  const { t } = useTranslation();
  const me = useMe().data;
  const allowed = (me?.countries ?? []).filter((c) => c.permissions.includes('distributions') || c.permissions.includes('distributions_view'));
  const at = screenCountry(useWorkspace().value, allowed);
  if (at.kind !== 'ok') return <WorkspaceGate className="page dl-page" title={t('distributions.list.title')} kind={at.kind} />;
  // View only (System Admin): no new, attach or print controls; Locations is a permission of its own.
  const readOnly = !at.country.permissions.includes('distributions');
  return <ListScreen key={at.country.countryId} countryId={at.country.countryId} readOnly={readOnly} locations={!readOnly || at.country.permissions.includes('locations')} />;
}

function ListScreen({ countryId, readOnly, locations }: { countryId: string; readOnly: boolean; locations: boolean }) {
  const { t, i18n } = useTranslation();
  const lang = (i18n.language === 'ar' ? 'ar' : 'en') as Lang;
  const qc = useQueryClient();
  const country = useCountries().data?.items.find((c) => c.id === countryId);
  const headers = { 'x-country-id': countryId };
  const [sp] = useSearchParams();
  const [filter, setFilter] = useState<Filter>(() => FILTERS.find((f) => f === sp.get('filter')) ?? 'all');
  const [text, setText] = useState('');

  const list = useInfiniteQuery({
    queryKey: ['distributions', countryId],
    queryFn: ({ pageParam }) => api<Page<DistributionListRow>>(`/api/distributions?${new URLSearchParams({ limit: '200', ...(pageParam ? { cursor: pageParam } : {}) })}`, { headers }),
    initialPageParam: '',
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const all = useMemo(() => list.data?.pages.flatMap((p) => p.items) ?? [], [list.data]);
  const q = text.trim().toLowerCase();
  const rows = all.filter((r) => matches(filter, r)
    && (!q || `${r.title} ${r.programNameEn} ${r.programNameAr} ${r.locationName} ${r.refCode}`.toLowerCase().includes(q)));
  const count = (f: Filter) => all.filter((r) => matches(f, r)).length;

  // Attach signed sheet: presigned upload, confirm, then attach to the distribution (the Phase 2 path).
  const [attached, setAttached] = useState<Record<string, true>>({});
  const [problem, setProblem] = useState<{ id: string; text: string } | null>(null);
  const attach = useMutation({
    mutationFn: async ({ id, file }: { id: string; file: File }) => {
      if (!SHEET_TYPES.includes(file.type)) throw new SheetProblem('distributions.list.err.fileType');
      if (file.size > MAX_SHEET_BYTES) throw new SheetProblem('distributions.list.err.fileSize');
      const r = await api<{ documentId: string; uploadUrl: string }>(`/api/distributions/${id}/signed-sheets/upload`, { headers, json: { contentType: file.type, size: file.size } });
      let put: Response;
      try {
        put = await fetch(r.uploadUrl, { method: 'PUT', headers: { 'Content-Type': file.type }, body: file, credentials: 'omit' });
      } catch {
        throw new SheetProblem('distributions.list.err.uploadFailed');
      }
      if (!put.ok) throw new SheetProblem('distributions.list.err.uploadFailed');
      await api(`/api/documents/${encodeURIComponent(r.documentId)}/confirm`, { headers, json: {} });
      await api(`/api/distributions/${id}/signed-sheets`, { headers, json: { documentId: r.documentId } });
      return id;
    },
    onSuccess: async (id) => { setProblem(null); setAttached((a) => ({ ...a, [id]: true })); await qc.invalidateQueries({ queryKey: ['distributions', countryId] }); },
    onError: (e, v) => { const text = e instanceof SheetProblem ? t(e.key) : errorText(e, t); setProblem(text ? { id: v.id, text } : null); },
  });
  const pick = (id: string) => (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) attach.mutate({ id, file });
  };

  return (
    <section className="page dl-page">
      <PageHeader
        eyebrow={t('distributions.list.eyebrow', { country: country ? nameFor(country, i18n.language) : '' })}
        title={t('distributions.list.title')}
        subtitle={t('distributions.list.intro')}
        actions={!locations ? undefined : (
          <>
            <Link to="/locations" className="dl-btn-outline">{t('distributions.list.locations')}</Link>
            {!readOnly && <Link to="/distributions/new" className="dl-btn-primary"><IconPlus />{t('distributions.list.new')}</Link>}
          </>
        )}
      />
      <div className="dl-tools">
        <div role="group" aria-label={t('distributions.list.statusLabel')} className="dl-pills">
          {FILTERS.filter((f) => f !== 'without_sheet' || filter === f).map((f) => (
            <button key={f} type="button" className="pill" aria-pressed={filter === f} onClick={() => setFilter(f)}>
              {t(`distributions.list.filter.${f}`)} · {formatNumber(count(f), lang)}
            </button>
          ))}
        </div>
        <input type="search" className="dl-search" aria-label={t('distributions.list.searchLabel')} placeholder={t('distributions.list.searchPlaceholder')} value={text} onChange={(e) => setText(e.target.value)} />
      </div>
      {list.isPending ? <p>{t('common.loading')}</p> : list.isError ? (isCountryLocked(list.error) ? null : <Notice kind="error">{apiErrorText(list.error, t)}</Notice>) : rows.length === 0 ? (
        <EmptyState>{t(all.length > 0 ? 'distributions.list.noMatch' : readOnly ? 'distributions.list.noneViewOnly' : 'distributions.list.none')}</EmptyState>
      ) : (
        <div className="card dl-card">
          <TableWrap label={t('distributions.list.title')}>
            <table className="table dl-table">
              <thead>
                <tr>
                  <th scope="col">{t('distributions.list.col.distribution')}</th>
                  <th scope="col">{t('distributions.list.col.date')}</th>
                  <th scope="col">{t('distributions.list.col.location')}</th>
                  <th scope="col">{t('distributions.list.col.progress')}</th>
                  <th scope="col">{t('distributions.list.col.status')}</th>
                  <th scope="col">{t('distributions.list.col.signed')}</th>
                  <th scope="col"><span className="dl-sr">{t('distributions.list.col.open')}</span></th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const status = listStatus(r);
                  const pct = r.recipientsTotal > 0 ? Math.min(100, Math.round((r.recipientsCollected / r.recipientsTotal) * 100)) : 0;
                  const signed = r.status === 'closed' && !r.closedWithoutSheet;
                  const missing = r.status === 'closed' && r.closedWithoutSheet && !attached[r.id];
                  const busy = attach.isPending && attach.variables?.id === r.id;
                  return (
                    <tr key={r.id} className="dl-row">
                      <td>
                        <Link to={`/distributions/${r.id}`} className="dl-name" dir="auto">{r.title}</Link>
                        <div className="dl-sub"><span dir="auto">{nameFor({ nameAr: r.programNameAr, nameEn: r.programNameEn }, lang)}</span> · <Ltr>{r.refCode}</Ltr></div>
                      </td>
                      <td className="dl-nowrap"><DateText>{formatDay(r.date, lang)}</DateText></td>
                      <td dir="auto">{r.locationName}</td>
                      <td className="dl-progress">
                        <div className="progress" role="presentation" style={{ '--pct': `${pct}%` } as React.CSSProperties}><span /></div>
                        <div className="dl-sub">{t(r.unit === 'person' ? 'distributions.list.progressPeople' : 'distributions.list.progressHouseholds', { collected: formatNumber(r.recipientsCollected, lang), total: r.recipientsTotal })}</div>
                      </td>
                      <td><Badge tone={TONE[status]}>{t(`distributions.list.status.${status}`)}</Badge></td>
                      <td className="dl-sheet">
                        {status === 'cancelled' ? <span className="dl-sub">—</span> : signed || attached[r.id] ? (
                          <>
                            <Badge tone="success">{'✓ '}{t('distributions.list.complete')}</Badge>
                            <div className="dl-sub">{t(attached[r.id] ? 'distributions.list.attachedNow' : 'distributions.list.sheetOnFile')}</div>
                          </>
                        ) : readOnly ? <span className="dl-sub">{t('distributions.list.noSheetYet')}</span> : (
                          <>
                            <div className="dl-sheet-actions">
                              <label className={`dl-attach${missing ? ' alert' : ''}`}>
                                {t(busy ? 'distributions.list.attaching' : 'distributions.list.attach')}
                                <input type="file" accept="image/*,application/pdf" aria-label={`${t('distributions.list.attach')} · ${r.title}`} disabled={busy} onChange={pick(r.id)} />
                              </label>
                              <Link to={`/distributions/${r.id}/print`} className="dl-btn-outline compact">{t('distributions.list.print')}</Link>
                            </div>
                            <div className={`dl-sub${missing ? ' dl-missing' : ''}`}>{t(missing ? 'distributions.list.missing' : status === 'live' ? 'distributions.list.noteLive' : 'distributions.list.notePrint')}</div>
                            {problem?.id === r.id && <p role="alert" className="field-error">{problem.text}</p>}
                          </>
                        )}
                      </td>
                      <td className="dl-open"><Link to={`/distributions/${r.id}`} className="dl-btn-primary compact">{t('distributions.list.open')}<Chevron /></Link></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TableWrap>
        </div>
      )}
      {list.hasNextPage && <button type="button" className="neutral" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>{t('common.loadMore')}</button>}
    </section>
  );
}
