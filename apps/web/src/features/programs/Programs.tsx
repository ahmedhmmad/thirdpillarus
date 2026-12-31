import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router-dom';
import type { AllProgramRules } from '@bms/shared';
import { api } from '../../api/client';
import { nameFor, useCountries, useList } from '../../api/hooks';
import { useWorkspace } from '../../app/workspace';
import { WorkspaceGate } from '../../app/WorkspaceGate';
import { formatNumber, type Lang } from '../../i18n/format';
import { Badge } from '../../ui/Badge';
import { EmptyState } from '../../ui/EmptyState';
import { Notice } from '../../ui/Field';
import { PageHeader } from '../../ui/PageHeader';
import { TableWrap } from '../../ui/TableWrap';
import { hasPermission, useMe } from '../auth/me';
import { permissionMissing } from '../auth/RequirePermission';
import { amountText, ruleChips, ruleNames, runsText, settingsIn, statusOf, type ProgramRow } from './program-model';
import './programs.css';

const STATUS_TONE = { active: 'solid', draft: 'warn', archived: 'muted' } as const;

export const settingsPath = (countryId: string, programId?: string): string => `/program-settings?in=${countryId}${programId ? `&program=${programId}` : ''}`;

/** Programs (Programs.dc.html): the catalogue of one country. Where the person holds only programs_view, the same table without Settings. */
export function Programs() {
  const { t, i18n } = useTranslation();
  const lang = (i18n.language === 'ar' ? 'ar' : 'en') as Lang;
  const me = useMe().data;
  const ws = useWorkspace().value;
  const [sp, setSp] = useSearchParams();
  const mine = (me?.countries ?? []).filter((c) => c.permissions.includes('programs') || c.permissions.includes('programs_view'));
  const allowed = ws === 'all' ? mine : mine.filter((c) => c.countryId === ws);
  const country = allowed.find((c) => c.countryId === sp.get('in')) ?? allowed[0];
  const countryId = country?.countryId ?? '';
  const readOnly = !country?.permissions.includes('programs'); // it can be given in one country only
  const countries = useCountries().data?.items;
  const nameOfCountry = (id: string, code: string) => { const row = countries?.find((c) => c.id === id); return row ? nameFor(row, lang) : code; };
  const countryName = country ? nameOfCountry(country.countryId, country.code) : '';

  const programs = useList<ProgramRow>('programs', '/api/programs');
  const rules = useQuery({ queryKey: ['program-rules'], queryFn: () => api<AllProgramRules>('/api/programs/rules'), retry: false });
  const all = programs.data?.items ?? [];
  const inCountry = (id: string) => all.filter((p) => p.countryIds?.includes(id));
  const rows = inCountry(countryId);
  const names = ruleNames(t, lang, rules.data?.tagNames ?? {}, all);

  if (me && !country) return <WorkspaceGate className="page" title={t('programs.title')} kind="forbidden" forbidden={permissionMissing(t, 'programs_view')} />;
  return (
    <section className="page">
      <PageHeader eyebrow={readOnly ? undefined : t('nav.admin')} title={t('programs.title')} actions={readOnly ? undefined : (
        <>
          {hasPermission(me, 'tags') && <Link className="btn-link" to="/tags">{t('nav.tags')}</Link>}
          {hasPermission(me, 'audit') && <Link className="btn-link" to="/audit">{t('nav.audit')}</Link>}
          <Link className="btn-link primary" to={`${settingsPath(countryId)}&new=1`}><span aria-hidden="true">＋ </span>{t('programs.new')}</Link>
        </>
      )} />
      {readOnly && <p className="pg-view-only">{t('programs.viewOnly')}</p>}
      {programs.isPending ? <p>{t('common.loading')}</p> : programs.isError ? <Notice kind="error">{t('common.error')}</Notice> : (
        <div className="card pg-list">
          <div className="pg-head">
            <h2>{t('programs.catalog', { country: countryName, n: rows.length })}</h2>
            <p>{t('programs.catalogIntro')}</p>
          </div>
          {allowed.length > 1 && (
            <div role="group" aria-label={t('common.country')} className="pg-pills">
              {allowed.map((c) => {
                const n = inCountry(c.countryId).length;
                const name = nameOfCountry(c.countryId, c.code);
                return (
                  <button key={c.countryId} type="button" className="pill" data-empty={n === 0 || undefined} aria-pressed={c.countryId === countryId} onClick={() => setSp({ in: c.countryId }, { replace: true })}>
                    {n === 0 ? t('programs.toBeDefined', { country: name }) : `${name} (${formatNumber(n, lang)})`}
                  </button>
                );
              })}
            </div>
          )}
          {rows.length === 0 ? <EmptyState>{t('programs.empty', { country: countryName })}{!readOnly && ` ${t('programs.emptyAdmin')}`}</EmptyState> : (
            <TableWrap label={t('programs.title')}>
              <table className="table pg-table">
                <thead>
                  <tr>
                    <th>{t('programs.col.program')}</th><th>{t('programs.col.frequency')}</th><th>{t('programs.col.amount')}</th><th>{t('programs.col.slots')}</th><th>{t('programs.col.runs')}</th>
                    <th>{t('programs.col.suggestedBy')}</th><th>{t('programs.col.partners')}</th><th>{t('programs.col.status')}</th>
                    {!readOnly && <th><span className="visually-hidden">{t('programs.settingsButton')}</span></th>}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((p) => {
                    const s = settingsIn(p, countryId);
                    const funders = rules.data?.partners[p.id] ?? [];
                    return (
                      <tr key={p.id}>
                        <td>
                          <span dir="auto" className="pg-name">{nameFor(p, lang)}</span>
                          <span className="pg-name-sub">{t(`programs.categories.${p.category ?? 'none'}`)}</span>
                        </td>
                        <td>{t(`programs.frequencies.${s?.frequency ?? (p.oneOff ? 'one_time' : 'monthly')}`)}</td>
                        <td className="pg-amount">{s ? amountText(t, s, p.aidUnit, lang) : '—'}</td>
                        <td>{s?.slots ? formatNumber(s.slots, lang) : t('programs.variable')}</td>
                        <td>{s ? runsText(s, lang) : '—'}</td>
                        <td>
                          {rules.data ? (
                            <span className="pg-rules">{ruleChips(t, lang, p.id, rules.data.rules[p.id] ?? [], names).map((c) => <span key={c.text} className="pg-rule" data-tone={c.tone} dir="auto">{c.text}</span>)}</span>
                          ) : '—'}
                        </td>
                        <td>{!rules.data ? '—' : funders.length ? <span className="pg-partners" dir="auto">{funders.join(lang === 'ar' ? '، ' : ', ')}</span> : <span className="pg-na">{t('programs.notApplicable')}</span>}</td>
                        <td><Badge tone={STATUS_TONE[statusOf(p)]}>{t(`programs.statuses.${statusOf(p)}`)}</Badge></td>
                        {!readOnly && <td><Link className="btn-link" to={settingsPath(countryId, p.id)} aria-label={t('programs.settingsOf', { name: nameFor(p, lang) })}>{t('programs.settingsButton')}</Link></td>}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </TableWrap>
          )}
          <p className="pg-foot">{t('programs.footnote')}</p>
        </div>
      )}
    </section>
  );
}
