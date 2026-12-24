import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { HomeMatchReason } from '@bms/shared';
import { api, ApiError } from '../../api/client';
import { apiErrorText } from '../../api/error-text';
import { useBeneficiaryPlace } from '../../app/BeneficiaryHeader';
import { screenCountry } from '../../app/workspace-model';
import { useWorkspace } from '../../app/workspace';
import { WorkspaceGate } from '../../app/WorkspaceGate';
import { Badge } from '../../ui/Badge';
import { EmptyState } from '../../ui/EmptyState';
import { Notice } from '../../ui/Field';
import { Ltr } from '../../ui/Ltr';
import { PageHeader } from '../../ui/PageHeader';
import { formatDay, formatNumber, type Lang } from '../../i18n/format';
import { canDecideHomes, countriesWith, useMe } from '../auth/me';
import './home-matches.css';

type Status = 'open' | 'visit' | 'linked' | 'dismissed';
type Action = 'link' | 'visit' | 'dismiss' | 'undo';
interface Family {
  id: string; refCode: string | null; headNameAr: string | null; headNameEn: string | null;
  address: { governorate?: string; area?: string; details?: string } | null; people: number; registeredAt: string;
  sharesWith: 'none' | 'related' | 'unrelated' | null; caseWorker: string | null;
}
export interface HomeMatch { id: string; strength: 'high' | 'medium'; reasons: HomeMatchReason[]; status: Status; assignedTo: string | null; mine: boolean; createdAt: string; decidedAt: string | null; families: [Family, Family] }
export interface HomeMatchesView { totals: { waiting: number; linkedThisMonth: number; familiesSharing: number }; items: HomeMatch[] }

/** The server's refusal as an i18n key: each says why and who can act. */
export function homeErrorKey(e: unknown): string {
  if (!(e instanceof ApiError)) return 'homeMatches.err.generic';
  const code = (e.body as { error?: unknown } | undefined)?.error;
  if (code === 'home_match_already_decided') return 'homeMatches.err.alreadyDecided';
  if (code === 'home_match_nothing_to_undo') return 'homeMatches.err.nothingToUndo';
  if (e.status === 404) return 'homeMatches.err.notFound';
  if (e.status === 403) return 'homeMatches.err.forbidden';
  return 'homeMatches.err.generic';
}

const titleKey = (m: HomeMatch) =>
  m.reasons.includes('unit_digits_swapped') || m.reasons.includes('unit_one_edit') ? 'homeMatches.cardTitle.similarUnit'
    : m.reasons.includes('name_similar') ? 'homeMatches.cardTitle.similarName' : 'homeMatches.cardTitle.same';

export function HomeMatches() {
  const { t } = useTranslation();
  const me = useMe().data;
  const at = screenCountry(useWorkspace().value, countriesWith(me, 'beneficiaries'));
  if (at.kind !== 'ok') return <WorkspaceGate className="hm-page" eyebrow={t('homeMatches.eyebrow')} title={t('homeMatches.title')} kind={at.kind} />;
  return <HomeMatchesList key={at.country.countryId} countryId={at.country.countryId} canDecide={canDecideHomes(at.country.permissions)} />;
}

/** `canDecide`: whoever may only read sees the pairs and their results, without the buttons. */
export function HomeMatchesList({ countryId, canDecide }: { countryId: string; canDecide: boolean }) {
  const { t, i18n } = useTranslation();
  const lang = (i18n.language === 'ar' ? 'ar' : 'en') as Lang;
  const qc = useQueryClient();
  const headers = { 'x-country-id': countryId };
  const key = ['home-matches', countryId];
  const view = useQuery({ queryKey: key, queryFn: () => api<HomeMatchesView>('/api/home-matches', { headers }), retry: false });
  const act = useMutation({
    mutationFn: ({ id, action }: { id: string; action: Action }) => api<HomeMatch>(`/api/home-matches/${id}/${action}`, { method: 'POST', headers, json: {} }),
    // The pairs are also rows, and a count, of Needs review.
    onSettled: () => Promise.all([qc.invalidateQueries({ queryKey: key }), qc.invalidateQueries({ queryKey: ['review'] })]),
  });
  const n = (v: number) => formatNumber(v, lang);
  const totals = view.data?.totals;

  return (
    <section className="hm-page">
      <PageHeader eyebrow={useBeneficiaryPlace('homeMatches.eyebrowIn', 'homeMatches.eyebrow')} title={t('homeMatches.title')} subtitle={t('homeMatches.lede')}
        actions={<Link to="/review">{t('homeMatches.back')}</Link>} />
      <p className="hm-privacy">{t('homeMatches.privacy')}</p>
      {totals && (
        <section aria-label={t('homeMatches.totals')} className="hm-kpis">
          {([['waiting', totals.waiting], ['linkedThisMonth', totals.linkedThisMonth], ['familiesSharing', totals.familiesSharing]] as const).map(([k, v]) => (
            <div key={k} className="card hm-kpi"><span className="hm-kpi-label">{t(`homeMatches.kpi.${k}`)}</span><span className="hm-kpi-value">{n(v)}</span></div>
          ))}
        </section>
      )}
      {view.isError && <Notice kind="error">{t(homeErrorKey(view.error))}</Notice>}
      {act.isError && <Notice kind="error">{act.error instanceof ApiError && act.error.status === 403 ? apiErrorText(act.error, t) : t(homeErrorKey(act.error))}</Notice>}
      {view.isPending && !view.isError && <p>{t('common.loading')}</p>}
      {view.data && view.data.items.length === 0 && <EmptyState>{t('homeMatches.empty')}</EmptyState>}
      <div className="hm-list">
        {view.data?.items.map((m) => {
          const busy = act.isPending && act.variables?.id === m.id;
          const run = (action: Action) => act.mutate({ id: m.id, action });
          const decided = m.status !== 'open';
          return (
            <article key={m.id} className={`card hm-card${decided ? ' hm-done' : ''}`} aria-labelledby={`hm-${m.id}`}>
              <header className="hm-card-head">
                <h2 id={`hm-${m.id}`} className="hm-card-title">{t(titleKey(m))}</h2>
                <Badge tone={m.strength === 'high' ? 'solid' : 'warn'}>{t(`homeMatches.strength.${m.strength}`)}</Badge>
              </header>
              <div className="hm-fams">
                {m.families.map((f) => {
                  const name = (lang === 'ar' ? f.headNameAr ?? f.headNameEn : f.headNameEn ?? f.headNameAr) ?? t('homeMatches.noName');
                  const addr = [f.address?.details, f.address?.area].filter(Boolean).join(' · ');
                  return (
                    <div key={f.id} className="hm-fam">
                      <p className="hm-fam-name"><Link to={`/beneficiaries/${f.id}?country=${countryId}`} dir="auto">{name}</Link>{f.refCode && <> <span className="hm-ref"><Ltr>{f.refCode}</Ltr></span></>}</p>
                      <p className="hm-addr" dir="auto">{addr}</p>
                      <p className="hm-meta">
                        {t('homeMatches.people', { count: f.people, n: n(f.people) })} · {t('homeMatches.registered', { date: formatDay(f.registeredAt, lang) })}
                        {' · '}{t(`homeMatches.shares.${f.sharesWith ?? 'unknown'}`)}
                        {f.caseWorker && <> · {t('homeMatches.caseWorker', { name: f.caseWorker })}</>}
                      </p>
                    </div>
                  );
                })}
              </div>
              <ul className="hm-reasons">{m.reasons.map((r) => <li key={r}>{t(`homeMatches.reason.${r}`)}</li>)}</ul>
              {m.status === 'open' ? canDecide && (
                <div className="hm-actions">
                  <button type="button" className="primary" disabled={busy} onClick={() => run('link')}>{t('homeMatches.action.link')}</button>
                  <button type="button" disabled={busy} onClick={() => run('visit')}>{t('homeMatches.action.visit')}</button>
                  <button type="button" className="neutral" disabled={busy} onClick={() => run('dismiss')}>{t('homeMatches.action.dismiss')}</button>
                </div>
              ) : (
                <div className="hm-actions">
                  <span className={`hm-result hm-result-${m.status}`} role="status">
                    {m.status === 'visit' ? t('homeMatches.result.visit', { name: m.assignedTo ?? t('homeMatches.nobody') }) : t(`homeMatches.result.${m.status}`)}
                  </span>
                  {canDecide && m.status === 'visit' && <>
                    <button type="button" className="primary" disabled={busy} onClick={() => run('link')}>{t('homeMatches.action.link')}</button>
                    <button type="button" className="neutral" disabled={busy} onClick={() => run('dismiss')}>{t('homeMatches.action.dismiss')}</button>
                  </>}
                  {canDecide && <button type="button" className="quiet" disabled={busy} onClick={() => run('undo')}>{t('homeMatches.action.undo')}</button>}
                </div>
              )}
            </article>
          );
        })}
      </div>
    </section>
  );
}
