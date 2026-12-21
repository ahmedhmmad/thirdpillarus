import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { PROGRAM_MEMBER_STATUSES, type ProgramMembersView, type ProgramMemberStatus } from '@bms/shared';
import { api, ApiError, readCookie } from '../../api/client';
import { nameFor, type Page } from '../../api/hooks';
import { screenCountry } from '../../app/workspace-model';
import { useWorkspace } from '../../app/workspace';
import { WorkspaceGate } from '../../app/WorkspaceGate';
import { Badge, type Tone } from '../../ui/Badge';
import { EmptyState } from '../../ui/EmptyState';
import { Notice } from '../../ui/Field';
import { DateText, Ltr } from '../../ui/Ltr';
import { PageHeader } from '../../ui/PageHeader';
import { TableWrap } from '../../ui/TableWrap';
import { formatDay, formatNumber, type Lang } from '../../i18n/format';
import { countriesWith, useMe } from '../auth/me';
import { errorKey } from './errors';
import './beneficiaries.css';

interface ProgramRow { id: string; nameAr: string; nameEn: string; active: boolean; countryIds: string[] }

const TONES: Record<ProgramMemberStatus, Tone> = { active: 'info', waiting_list: 'warn', completed: 'neutral', ended: 'muted' };

export function ByProgram() {
  const { t } = useTranslation();
  const me = useMe().data;
  const at = screenCountry(useWorkspace().value, countriesWith(me, 'beneficiaries'));
  if (at.kind !== 'ok') return <WorkspaceGate className="bn-page" eyebrow={t('byProgram.eyebrow')} title={t('byProgram.title')} kind={at.kind} />;
  const canExport = at.country.permissions.includes('export');
  return <ByProgramList key={at.country.countryId} countryId={at.country.countryId} canExport={canExport} />;
}

export function ByProgramList({ countryId, canExport }: { countryId: string; canExport: boolean }) {
  const { t, i18n } = useTranslation();
  const lang = (i18n.language === 'ar' ? 'ar' : 'en') as Lang;
  const [sp, setSp] = useSearchParams();
  const headers = { 'x-country-id': countryId };
  const [csvError, setCsvError] = useState<string | null>(null);

  const programs = useQuery({ queryKey: ['programs', 'list'], queryFn: () => api<Page<ProgramRow>>('/api/programs?limit=200'), staleTime: 30 * 60_000, retry: false });
  const offered = (programs.data?.items ?? []).filter((p) => p.active && p.countryIds.includes(countryId));
  const programId = offered.find((p) => p.id === sp.get('program'))?.id ?? offered[0]?.id ?? '';
  const status = (PROGRAM_MEMBER_STATUSES as readonly string[]).includes(sp.get('status') ?? '') ? (sp.get('status') as ProgramMemberStatus) : '';

  const setParam = (k: string, v: string) => setSp((prev) => {
    const next = new URLSearchParams(prev);
    if (v) next.set(k, v);
    else next.delete(k);
    return next;
  }, { replace: true });

  const members = useQuery({
    queryKey: ['program-members', countryId, programId, status],
    queryFn: () => api<ProgramMembersView>(`/api/programs/${programId}/members${status ? `?status=${status}` : ''}`, { headers }),
    enabled: programId !== '',
    retry: false,
  });
  const rows = members.data?.rows ?? [];

  // The CSV of the current filter, saved as a file (the same way the ledger statement is).
  const download = async () => {
    setCsvError(null);
    try {
      const res = await fetch(`/api/programs/${programId}/members.csv${status ? `?status=${status}` : ''}`, {
        credentials: 'include', headers: { ...headers, 'Accept-Language': lang, 'x-csrf-token': decodeURIComponent(readCookie('bms_csrf') ?? '') },
      });
      if (!res.ok) throw new ApiError(res.status, await res.json().catch(() => undefined));
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement('a');
      a.href = url;
      a.download = `program-${programId}${status ? `-${status}` : ''}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (e) {
      // The server's reason (no export permission here, program not found...) when there is one, else the generic line.
      setCsvError(e instanceof ApiError && e.status !== 0 ? errorKey(e) : 'byProgram.csvFailed');
    }
  };

  const program = members.data?.program;
  return (
    <section className="bn-page">
      <PageHeader eyebrow={t('byProgram.eyebrow')} title={t('byProgram.title')} />
      {programs.isError && <Notice kind="error">{t(errorKey(programs.error))}</Notice>}
      {programs.isSuccess && offered.length === 0 && <EmptyState>{t('byProgram.noPrograms')}</EmptyState>}
      {offered.length > 0 && (
        <div className="card bn-filters bp-pick">
          <div className="field">
            <label className="label" htmlFor="bp-program">{t('byProgram.pick')}</label>
            <select id="bp-program" value={programId} onChange={(e) => setParam('program', e.target.value)}>
              {offered.map((p) => <option key={p.id} value={p.id}>{nameFor(p, lang)}</option>)}
            </select>
          </div>
        </div>
      )}
      {programId !== '' && (
        <div className="bp-head">
          <div>
            <h2 className="bp-name" dir="auto">{program ? nameFor(program, lang) : nameFor(offered.find((p) => p.id === programId)!, lang)}</h2>
            {program && <p className="bp-count">{t('byProgram.activeCount', { count: program.activeCount })}</p>}
          </div>
          {canExport && <button type="button" className="neutral" onClick={() => void download()}>{t('byProgram.csv')}</button>}
        </div>
      )}
      {programId !== '' && (
        <div role="group" aria-label={t('byProgram.statusLabel')} className="bp-chips">
          <button type="button" className="pill" aria-pressed={status === ''} onClick={() => setParam('status', '')}>{t('byProgram.all')}</button>
          {PROGRAM_MEMBER_STATUSES.map((s) => (
            <button key={s} type="button" className="pill" aria-pressed={status === s} onClick={() => setParam('status', s)}>{t(`byProgram.status.${s}`)}</button>
          ))}
        </div>
      )}
      {csvError && <Notice kind="error">{t(csvError)}</Notice>}
      {members.isError && <Notice kind="error">{t(errorKey(members.error))}</Notice>}
      {members.isPending && programId !== '' && !members.isError && <p>{t('common.loading')}</p>}
      {members.data && rows.length === 0 && <EmptyState>{t('byProgram.empty')}</EmptyState>}
      {rows.length > 0 && (
        <div className="card bn-list">
          <TableWrap>
            <table className="table bn-table">
              <thead>
                <tr>
                  <th>{t('byProgram.col.name')}</th>
                  <th>{t('byProgram.col.familyId')}</th>
                  <th className="num">{t('byProgram.col.covers')}</th>
                  <th>{t('byProgram.col.status')}</th>
                  <th>{t('byProgram.col.enrolled')}</th>
                  <th>{t('byProgram.col.lastAid')}</th>
                  <th>{t('byProgram.col.caseWorker')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.householdId}>
                    <td dir="auto"><Link className="bn-name" to={`/beneficiaries/${r.householdId}?country=${countryId}`}>{r.name}</Link></td>
                    <td className="bn-ref">{r.familyId ? <Ltr>{r.familyId}</Ltr> : '—'}</td>
                    <td className="num">{formatNumber(r.covers, lang)}</td>
                    <td><Badge tone={TONES[r.status]}>{t(`byProgram.status.${r.status}`)}</Badge></td>
                    <td className="bn-approved"><DateText>{formatDay(r.enrolledOn, lang)}</DateText></td>
                    <td className="bn-approved">{r.lastAidOn ? <DateText>{formatDay(r.lastAidOn, lang)}</DateText> : '—'}</td>
                    <td dir="auto">{r.caseWorker ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        </div>
      )}
    </section>
  );
}
