import { Fragment, useDeferredValue, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { PROGRAM_MEMBER_STATUSES, type ProgramActiveCounts, type ProgramMembersView, type ProgramMemberStatus } from '@bms/shared';
import { api, ApiError } from '../../api/client';
import { downloadFile } from '../../api/download';
import { nameFor, useCountries, type Page } from '../../api/hooks';
import { BeneficiaryGate, BeneficiaryHeader } from '../../app/BeneficiaryHeader';
import { useWorkspace } from '../../app/workspace';
import { Badge, type Tone } from '../../ui/Badge';
import { EmptyState } from '../../ui/EmptyState';
import { Notice } from '../../ui/Field';
import { DateText, Ltr } from '../../ui/Ltr';
import { TableWrap } from '../../ui/TableWrap';
import { formatDay, formatNumber, type Lang } from '../../i18n/format';
import { countriesWith, useMe } from '../auth/me';
import { programMoney, settingsIn, type ProgramRow } from '../programs/program-model';
import { PlacesFull } from '../review/PlacesFull';
import { fitPath, reviewErrorKey } from '../review/review-model';
import { bodyOf, errorKey } from './errors';
import '../review/review.css';
import './beneficiaries.css';

const TONES: Record<ProgramMemberStatus, Tone> = { active: 'solid', waiting_list: 'warn', completed: 'neutral', ended: 'muted' };

/** What an approver can do from each status. */
const ASKS: Partial<Record<ProgramMemberStatus, string>> = { active: 'end', waiting_list: 'enrol', ended: 'enrolAgain' };

/** Program enrolments belong to one country: under "All countries" the pills choose which one is shown (`in`), without switching the workspace. */
export function ByProgram() {
  const { t, i18n } = useTranslation();
  const me = useMe().data;
  const ws = useWorkspace().value;
  const countries = useCountries().data?.items;
  const [sp, setSp] = useSearchParams();
  const allowed = countriesWith(me, 'beneficiaries').filter((c) => ws === 'all' || c.countryId === ws);
  const country = allowed.find((c) => c.countryId === sp.get('in')) ?? allowed[0];
  if (!country) return <BeneficiaryGate className="bn-page" kind="forbidden" />;
  return (
    <section className="bn-page">
      <BeneficiaryHeader subtitle={t('byProgram.subtitle')}>
        {allowed.length > 1 && (
          <div role="group" aria-label={t('byProgram.countries')} className="bp-chips">
            {allowed.map((c) => {
              const row = countries?.find((x) => x.id === c.countryId);
              // Another country has its own programs: the chosen program, status and search do not carry over.
              return <button key={c.countryId} type="button" className="pill" aria-pressed={c.countryId === country.countryId} onClick={() => setSp({ in: c.countryId }, { replace: true })}>{row ? nameFor(row, i18n.language) : c.code}</button>;
            })}
          </div>
        )}
      </BeneficiaryHeader>
      <ByProgramList key={country.countryId} countryId={country.countryId} canExport={country.permissions.includes('export')} canDistribute={country.permissions.includes('distributions')} canApprove={country.permissions.includes('approve_applications')} />
    </section>
  );
}

export function ByProgramList({ countryId, canExport, canDistribute = false, canApprove = false }: { countryId: string; canExport: boolean; canDistribute?: boolean; canApprove?: boolean }) {
  const { t, i18n } = useTranslation();
  const lang = (i18n.language === 'ar' ? 'ar' : 'en') as Lang;
  const [sp, setSp] = useSearchParams();
  const headers = { 'x-country-id': countryId };
  const [csvError, setCsvError] = useState<string | null>(null);
  const [text, setText] = useState('');
  /** The family being asked about, in the chosen program. */
  const [asking, setAsking] = useState<string | null>(null);
  const q = useDeferredValue(text.trim());
  const country = useCountries().data?.items.find((c) => c.id === countryId);

  const programs = useQuery({ queryKey: ['programs', 'list'], queryFn: () => api<Page<ProgramRow>>('/api/programs?limit=200'), staleTime: 30 * 60_000, retry: false });
  const counts = useQuery({ queryKey: ['program-members', 'counts', countryId], queryFn: () => api<ProgramActiveCounts>('/api/programs/active-counts', { headers }), retry: false });
  const offered = (programs.data?.items ?? []).filter((p) => p.active && p.countryIds?.includes(countryId));
  const current = offered.find((p) => p.id === sp.get('program')) ?? offered[0];
  const programId = current?.id ?? '';
  const status = (PROGRAM_MEMBER_STATUSES as readonly string[]).includes(sp.get('status') ?? '') ? (sp.get('status') as ProgramMemberStatus) : '';

  const setParams = (changes: Record<string, string>) => setSp((prev) => {
    const next = new URLSearchParams(prev);
    for (const [k, v] of Object.entries(changes)) if (v) next.set(k, v); else next.delete(k);
    return next;
  }, { replace: true });

  const filter = new URLSearchParams({ ...(status ? { status } : {}), ...(q ? { q } : {}) }).toString();
  const members = useQuery({
    queryKey: ['program-members', countryId, programId, filter],
    queryFn: () => api<ProgramMembersView>(`/api/programs/${programId}/members${filter ? `?${filter}` : ''}`, { headers }),
    enabled: programId !== '',
    // Typing or choosing a status keeps the table in place; another program starts empty.
    placeholderData: (prev, prevQuery) => (prevQuery?.queryKey[2] === programId ? keepPreviousData(prev) : undefined),
    retry: false,
  });
  const rows = members.data?.rows ?? [];

  const download = async () => {
    setCsvError(null);
    try {
      await downloadFile(`/api/programs/${programId}/members.csv${filter ? `?${filter}` : ''}`, { countryId, lang, name: `program-${programId}${status ? `-${status}` : ''}.csv` });
    } catch (e) {
      // The server's reason (no export permission here, program not found...) when there is one, else the generic line.
      setCsvError(e instanceof ApiError && e.status !== 0 ? errorKey(e) : 'byProgram.csvFailed');
    }
  };

  if (programs.isError) return <Notice kind="error">{t(errorKey(programs.error))}</Notice>;
  if (!programs.data) return <p>{t('common.loading')}</p>;
  if (!current) return <EmptyState>{t('byProgram.noPrograms')}</EmptyState>;
  const n = members.data?.counts;
  const runs = settingsIn(current, countryId);
  return (
    <div className="bp-layout">
      <nav className="card bp-programs" aria-label={t('byProgram.programs')}>
        {offered.map((p) => (
          <button key={p.id} type="button" aria-pressed={p.id === programId} onClick={() => { setText(''); setAsking(null); setParams({ program: p.id, status: '' }); }}>
            <span dir="auto">{nameFor(p, lang)}</span>
            {counts.data && <span className="bp-programs-n">{t('byProgram.activeCount', { count: counts.data.counts[p.id] ?? 0 })}</span>}
          </button>
        ))}
      </nav>
      <section className="card bp-main" aria-labelledby="bp-name">
        <div className="bp-head">
          <div>
            <h2 id="bp-name" className="bp-name" dir="auto">{nameFor(current, lang)}</h2>
            <p className="bp-count">{[t(runs ? `programs.frequencies.${runs.frequency}` : current.oneOff ? 'byProgram.oneOff' : 'byProgram.monthly'), runs && (runs.amount ? programMoney(runs.amount, lang) : t('programs.perDistribution')), country && nameFor(country, lang)].filter(Boolean).join(' · ')}</p>
          </div>
          <div className="bp-actions">
            {canExport && <button type="button" className="neutral" onClick={() => void download()}>{t('byProgram.csv')}</button>}
            {canDistribute && <Link className="bn-new" to={`/distributions/new?program=${programId}&country=${countryId}`}>{t('byProgram.newDistribution')}</Link>}
          </div>
        </div>
        <div role="group" aria-label={t('byProgram.statusLabel')} className="bp-chips">
          {(['', ...PROGRAM_MEMBER_STATUSES] as const).map((s) => (
            <button key={s} type="button" className="pill" aria-pressed={status === s} onClick={() => setParams({ status: s })}>
              {t(s ? `byProgram.status.${s}` : 'byProgram.all')}{n && ` · ${formatNumber(n[s || 'all'], lang)}`}
            </button>
          ))}
        </div>
        <input type="search" className="bp-search" dir="auto" aria-label={t('byProgram.searchLabel')} placeholder={t('byProgram.search')} value={text} onChange={(e) => setText(e.target.value)} />
        {csvError && <Notice kind="error">{t(csvError)}</Notice>}
        {members.isError ? <Notice kind="error">{t(errorKey(members.error))}</Notice>
          : !members.data ? <p>{t('common.loading')}</p>
          : rows.length === 0 ? <EmptyState>{t(q ? 'byProgram.noMatch' : 'byProgram.empty')}</EmptyState>
          : (
            <TableWrap label={nameFor(current, lang)}>
              <table className="table bp-table">
                <thead>
                  <tr>
                    <th>{t('byProgram.col.name')}</th>
                    <th>{t('byProgram.col.covers')}</th>
                    <th>{t('byProgram.col.status')}</th>
                    <th>{t('byProgram.col.enrolled')}</th>
                    <th>{t('byProgram.col.lastAid')}</th>
                    <th>{t('byProgram.col.caseWorker')}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <Fragment key={r.householdId}>
                    <tr>
                      <td>
                        <Link className="bn-name bp-link" dir="auto" to={`/beneficiaries/${r.householdId}?country=${countryId}`}>{r.name}</Link>
                        <div className="bn-ref bp-ref">{r.familyId ? <Ltr>{r.familyId}</Ltr> : '—'}</div>
                      </td>
                      <td>{formatNumber(r.covers, lang)}</td>
                      <td><Badge tone={TONES[r.status]} compact>{t(`byProgram.status.${r.status}`)}</Badge>
                        {/* No family number yet: the family itself is on the waiting list, and is reviewed again on its profile. */}
                        {canApprove && r.status in ASKS && r.familyId && asking !== r.householdId && <button type="button" className="compact bp-enrol" onClick={() => setAsking(r.householdId)}>{t(`byProgram.${ASKS[r.status]}`)}</button>}
                      </td>
                      <td className="bn-nowrap"><DateText>{formatDay(r.enrolledOn, lang)}</DateText></td>
                      <td className="bn-nowrap">{r.lastAidOn ? <DateText>{formatDay(r.lastAidOn, lang)}</DateText> : '—'}</td>
                      <td dir="auto">{r.caseWorker ?? '—'}</td>
                    </tr>
                    {canApprove && r.status in ASKS && asking === r.householdId && (
                      <tr><td colSpan={6}><PlaceConfirm key={r.status} end={r.status === 'active'} householdId={r.householdId} name={r.name} programId={programId} program={nameFor(current, lang)} countryId={countryId} onClose={() => setAsking(null)} /></td></tr>
                    )}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          )}
      </section>
    </div>
  );
}

/** The question before a family is enrolled, or its place ends. */
function PlaceConfirm({ end, householdId, name, programId, program, countryId, onClose }: { end: boolean; householdId: string; name: string; programId: string; program: string; countryId: string; onClose: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const key = useRef(crypto.randomUUID()).current;
  const m = useMutation({
    mutationFn: () => api(`/api/households/${householdId}/programs/${programId}/${end ? 'end' : 'enrol'}`, { method: 'POST', headers: { 'x-country-id': countryId, 'Idempotency-Key': key } }),
    onSuccess: async () => {
      for (const queryKey of [['households'], ['program-fit', householdId]]) void qc.invalidateQueries({ queryKey });
      await qc.invalidateQueries({ queryKey: ['program-members'] });
      onClose();
    },
  });
  const ask = t(end ? 'byProgram.endConfirm' : 'byProgram.enrolConfirm', { name, program });
  return (
    <div role="group" aria-label={ask} className="bp-confirm">
      <p>{ask}</p>
      {!end && <PlacesFull programIds={[programId]} countryId={countryId} />}
      {m.isError && <Notice kind="error">{t(reviewErrorKey(m.error))}</Notice>}
      {m.isError && bodyOf(m.error).error === 'suggestion_needs_details' && <Link to={fitPath(householdId, countryId)}>{t('byProgram.openFit')}</Link>}
      <div className="bp-actions">
        <button type="button" className="primary compact" disabled={m.isPending} onClick={() => m.mutate()}>{t(end ? 'byProgram.end' : 'byProgram.enrol')}</button>
        <button type="button" className="compact" disabled={m.isPending} onClick={onClose}>{t('common.cancel')}</button>
      </div>
    </div>
  );
}
