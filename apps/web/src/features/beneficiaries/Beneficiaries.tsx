import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { HOUSEHOLD_INTAKE_SOURCES, HOUSEHOLD_STATUSES, ASSIGN_FAMILIES_MAX, type CaseWorkerOption, type HouseholdSummary } from '@bms/shared';
import { api, ApiError } from '../../api/client';
import { apiErrorText } from '../../api/error-text';
import { downloadFile } from '../../api/download';
import { nameFor, useCountries, type Page } from '../../api/hooks';
import { BeneficiaryGate, BeneficiaryHeader } from '../../app/BeneficiaryHeader';
import { useWorkspace } from '../../app/workspace';
import { EmptyState } from '../../ui/EmptyState';
import { Badge, householdTone } from '../../ui/Badge';
import { TableWrap } from '../../ui/TableWrap';
import { Notice } from '../../ui/Field';
import { DateText, Ltr } from '../../ui/Ltr';
import { ProgramTag } from '../../ui/ProgramTag';
import { formatDay, formatNumber, type Lang } from '../../i18n/format';
import { countriesWith, useMe } from '../auth/me';
import { usdText } from '../dashboard/dashboard-model';
import type { ProgramRow } from '../programs/program-model';
import { InvitePanel } from '../invitations/InvitePanel';
import { CaseWorkerSelect, isOutdated, useAssignCaseWorker, useCaseWorkers, type Assign } from './CaseWorkerSelect';
import { errorKey } from './errors';
import { nameOf, type HouseholdRow } from './types';
import { ZakatStatus } from './zakat';
import './beneficiaries.css';

const ZAKAT_FILTERS = ['eligible', 'not_eligible_nisab', 'not_eligible_banu_hashim', 'not_eligible_non_muslim', 'needs_review'] as const;
const FILTERS = ['q', 'status', 'zakat', 'source', 'programId', 'worker'] as const;
type Filter = Record<(typeof FILTERS)[number], string>;
const PAGE_SIZE = 10;
export const SEARCH_DEBOUNCE_MS = 300;

/** Works in one country, or under "All countries" in every country whose records the user may see. */
export function Beneficiaries() {
  const me = useMe().data;
  const ws = useWorkspace().value;
  const ids = countriesWith(me, 'beneficiaries').map((c) => c.countryId).filter((id) => ws === 'all' || id === ws);
  if (ids.length === 0) return <BeneficiaryGate className="bn-page" kind="forbidden" />;
  // Keyed by workspace: a switch starts the list afresh, so nothing from one country is sent under another.
  return <BeneficiaryList key={ws} allowed={ids} />;
}

function BeneficiaryList({ allowed }: { allowed: string[] }) {
  const { t, i18n } = useTranslation();
  const lang = (i18n.language === 'ar' ? 'ar' : 'en') as Lang;
  const me = useMe().data;
  const countries = useCountries().data?.items;
  const [sp, setSp] = useSearchParams();
  const [inviting, setInviting] = useState(false);
  const [csvError, setCsvError] = useState<string | null>(null);
  // `in`, not `country`: that one switches the workspace.
  const only = allowed.includes(sp.get('in') ?? '') ? sp.get('in')! : '';
  const ids = only ? [only] : allowed;
  const programs = useQuery({ queryKey: ['programs'], queryFn: () => api<Page<ProgramRow>>('/api/programs?limit=200'), staleTime: 30 * 60_000, retry: false });
  const programList = programs.data?.items ?? [];
  const offered = programList.filter((p) => !p.countryIds || p.countryIds.some((id) => ids.includes(id)));
  const filter = Object.fromEntries(FILTERS.map((k) => [k, sp.get(k) ?? ''])) as Filter;
  // A program not offered in these countries is not in the dropdown, so it must not go on filtering unseen.
  if (programs.data && !offered.some((p) => p.id === filter.programId)) filter.programId = '';
  const workers = useCaseWorkers(ids);
  const people = workers.data ?? [];
  // The same for a person who no longer holds a family here, for "my families" of someone who follows nobody up, and when the people cannot be read.
  if ((workers.data || workers.isError) && filter.worker && filter.worker !== 'nobody' && !people.some((w) => w.id === (filter.worker === 'me' ? me?.id : filter.worker))) filter.worker = '';
  // Here and not in the list, which starts afresh with another filter: the outcome stays in view.
  const assign = useAssignCaseWorker(ids[0]!);
  const saving = useRef(false);
  saving.current = assign.isPending;

  const setParam = (k: string, v: string) => {
    if (!saving.current) assign.reset(); // an outcome still to come must be seen
    setSp((prev) => {
      const next = new URLSearchParams(prev);
      if (v) next.set(k, v);
      else next.delete(k);
      return next;
    }, { replace: true });
  };

  // The search box types freely; the URL (and so the request) follows after a short pause.
  const [text, setText] = useState(filter.q);
  useEffect(() => {
    if (text.trim() === filter.q) return;
    const id = setTimeout(() => setParam('q', text.trim()), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(id);
  }, [text]);

  const params = new URLSearchParams();
  for (const k of FILTERS) if (filter[k]) params.set(k, filter[k]);
  if (ids.length > 1) params.set('countryIds', ids.join(','));
  const query = params.toString();
  const summary = useQuery({
    queryKey: ['households', 'summary', ids[0], query],
    queryFn: () => api<HouseholdSummary>(`/api/households/summary${query ? `?${query}` : ''}`, { headers: { 'x-country-id': ids[0]! } }),
    placeholderData: keepPreviousData,
    retry: false,
  });

  const holds = (p: string) => ids.filter((id) => me?.countries.some((c) => c.countryId === id && c.permissions.includes(p)));
  const canExport = holds('export').length === ids.length;
  const invitable = holds('invitations');
  const canAssign = holds('approve_applications').length > 0;
  // All families of one person can move at once, whatever their number, when nothing else narrows the list.
  const allOf = !filter.worker || FILTERS.some((k) => k !== 'worker' && filter[k]) ? undefined : filter.worker === 'nobody' ? null : filter.worker === 'me' ? me?.id : filter.worker;
  const download = async () => {
    setCsvError(null);
    try {
      await downloadFile(`/api/households.csv${query ? `?${query}` : ''}`, { countryId: ids[0]!, lang, name: 'beneficiaries.csv' });
    } catch (e) {
      setCsvError(e instanceof ApiError && e.status !== 0 ? apiErrorText(e, t) : t('beneficiaries.exportFailed'));
    }
  };

  return (
    <section className="bn-page">
      <BeneficiaryHeader
        subtitle={summary.data ? t('beneficiaries.people', { adults: summary.data.adults, dependents: summary.data.dependents }) : undefined}
        actions={(
          <>
            {canExport && <button type="button" className="neutral" onClick={() => void download()}>{t('beneficiaries.exportCsv')}</button>}
            {invitable.length > 0 && <button type="button" className="neutral bn-invite" aria-expanded={inviting} onClick={() => setInviting(!inviting)}>{t('invitations.invite')}</button>}
            {holds('intake').length > 0 && <Link className="bn-new" to="/intake">{t('beneficiaries.newIntake')}</Link>}
          </>
        )}
      >
        {csvError && <Notice kind="error">{csvError}</Notice>}
        {inviting && invitable.length > 0 && <InvitePanel key={invitable.join()} countryIds={invitable} onClose={() => setInviting(false)} />}
      </BeneficiaryHeader>
      <form className="card bn-filters" role="search" onSubmit={(e) => e.preventDefault()}>
        <div className="field">
          <label className="label" htmlFor="bn-q">{t('beneficiaries.search')}</label>
          <input id="bn-q" type="search" dir="auto" placeholder={t('beneficiaries.searchHint')} value={text} onChange={(e) => setText(e.target.value)} />
        </div>
        {allowed.length > 1 && (
          <Choice id="bn-country" label={t('beneficiaries.country')} any={t('beneficiaries.allCountries')} value={only} onChange={(v) => setParam('in', v)}
            options={allowed.map((id) => { const c = countries?.find((x) => x.id === id); return [id, c ? nameFor(c, lang) : (me?.countries.find((x) => x.countryId === id)?.code ?? '')]; })} />
        )}
        <Choice id="bn-program" label={t('beneficiaries.program')} any={t('beneficiaries.allPrograms')} value={filter.programId} onChange={(v) => setParam('programId', v)}
          options={offered.map((p) => [p.id, nameFor(p, lang)])} />
        <Choice id="bn-status" label={t('beneficiaries.status')} any={t('beneficiaries.anyStatus')} value={filter.status} onChange={(v) => setParam('status', v)}
          options={HOUSEHOLD_STATUSES.map((s) => [s, t(`beneficiaries.statuses.${s}`)])} />
        <Choice id="bn-source" label={t('beneficiaries.source')} any={t('beneficiaries.anySource')} value={filter.source} onChange={(v) => setParam('source', v)}
          options={(['staff', 'public_link', 'invitation', 'import'] satisfies Array<(typeof HOUSEHOLD_INTAKE_SOURCES)[number]>).map((s) => [s, t(`beneficiaries.sources.${s}`)])} />
        <Choice id="bn-zakat" label={t('beneficiaries.zakatStatus')} any={t('beneficiaries.any')} value={filter.zakat} onChange={(v) => setParam('zakat', v)}
          options={ZAKAT_FILTERS.map((z) => [z, t(`beneficiaries.zakat.filter.${z}`)])} />
        <Choice id="bn-worker" label={t('beneficiaries.worker.label')} any={t('beneficiaries.worker.any')} value={filter.worker} onChange={(v) => setParam('worker', v)}
          options={[
            ...(people.some((w) => w.id === me?.id) ? [['me', t('beneficiaries.worker.mine')]] : []),
            ['nobody', t('beneficiaries.worker.nobody')],
            ...people.map((w) => [w.id, w.eligible ? nameFor(w, lang) : t('beneficiaries.worker.unavailable', { name: nameFor(w, lang) })]),
          ]} />
      </form>
      {workers.isError && <Notice kind="error">{apiErrorText(workers.error, t)}</Notice>}
      {canAssign && ids.length > 1 && <p className="bn-hint">{t('beneficiaries.worker.oneCountry')}</p>}
      {assign.isSuccess && <Notice kind="ok">{t('beneficiaries.worker.done', { count: assign.data.changed })}</Notice>}
      {assign.isError && <Notice kind="error">{apiErrorText(assign.error, t)}</Notice>}
      {/* Keyed by the filter: a new one starts at its first page. */}
      <Rows key={`${ids[0]}?${query}`} countryId={ids[0]!} query={query} total={summary.isPlaceholderData ? undefined : summary.data?.total} programs={programs.data ? programList : undefined}
        assigning={canAssign && ids.length === 1 ? { assign, workers: workers.data, allOf } : undefined} />
    </section>
  );
}

function Choice({ id, label, any, value, options, onChange }: { id: string; label: string; any: string; value: string; options: string[][]; onChange: (v: string) => void }) {
  return (
    <div className="field">
      <label className="label" htmlFor={id}>{label}</label>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{any}</option>
        {options.map(([v, name]) => <option key={v} value={v}>{name}</option>)}
      </select>
    </div>
  );
}

interface Assigning { assign: Assign; workers: CaseWorkerOption[] | undefined; /** Whose families "Choose all" takes (null = nobody's); undefined when it is not offered. */ allOf: string | null | undefined }
/** The chosen families with the case worker each had when it was ticked, or all of one person's, by their number. */
type Chosen = Map<string, string | null> | { all: number };
const NONE: Chosen = new Map();

/** One page of the list at a time; the cursors of the pages before it make "Previous" work. The choice of families is kept across pages. */
function Rows({ countryId, query, total, programs, assigning }: { countryId: string; query: string; total: number | undefined; programs: ProgramRow[] | undefined; assigning: Assigning | undefined }) {
  const { t, i18n } = useTranslation();
  const lang = (i18n.language === 'ar' ? 'ar' : 'en') as Lang;
  const countries = useCountries().data?.items;
  const [cursors, setCursors] = useState<string[]>([]);
  const cursor = cursors.at(-1);
  const [chosen, setChosen] = useState<Chosen>(NONE);
  const list = useQuery({
    queryKey: ['households', 'list', countryId, query, cursor ?? ''],
    queryFn: () => {
      const p = new URLSearchParams(query);
      p.set('limit', String(PAGE_SIZE));
      if (cursor) p.set('cursor', cursor);
      return api<Page<HouseholdRow>>(`/api/households?${p}`, { headers: { 'x-country-id': countryId } });
    },
    placeholderData: keepPreviousData,
    retry: false,
  });
  if (list.isError) return <Notice kind="error">{t(errorKey(list.error))}</Notice>;
  if (!list.data) return <p>{t('common.loading')}</p>;
  const rows = list.data.items;
  if (rows.length === 0) return <EmptyState>{t('beneficiaries.empty')}</EmptyState>;
  const next = list.data.nextCursor;
  const from = cursors.length * PAGE_SIZE + 1;
  const range = { from: formatNumber(from, lang), to: formatNumber(from + rows.length - 1, lang) };
  const countryOf = (id: string) => { const c = countries?.find((x) => x.id === id); return c ? nameFor(c, lang) : ''; };
  const count = chosen instanceof Map ? chosen.size : chosen.all;
  const saving = assigning?.assign.isPending ?? false;
  const choose = (next: Chosen) => { assigning?.assign.reset(); setChosen(next); };
  const pick = (r: HouseholdRow) => {
    const next = new Map(chosen instanceof Map ? chosen : []);
    if (!next.delete(r.id)) next.set(r.id, r.caseWorker?.id ?? null);
    choose(next);
  };
  const save = ({ assign, allOf }: Assigning, caseWorkerId: string | null) => {
    const afresh = () => { setChosen(NONE); setCursors([]); };
    assign.mutate(
      chosen instanceof Map ? { caseWorkerId, families: [...chosen].map(([id, from]) => ({ id, from })) } : { caseWorkerId, allOf: allOf ?? null, expected: chosen.all },
      { onSuccess: afresh, onError: (e) => { if (isOutdated(e)) afresh(); } },
    );
  };
  return (
    <div className="card bn-list" aria-busy={list.isPlaceholderData || undefined}>
      {assigning && (
        <div className="bn-assign">
          <span className="bn-chosen" aria-live="polite">{t('beneficiaries.worker.selected', { count })}</span>
          {assigning.allOf !== undefined && total !== undefined && chosen instanceof Map && <button type="button" className="neutral" disabled={saving} onClick={() => choose({ all: total })}>{t('beneficiaries.worker.selectAll', { count: total })}</button>}
          {count > 0 && (
            <>
              <CaseWorkerSelect id="bn-assign-to" workers={assigning.workers} pending={assigning.assign.isPending} onSave={(to) => save(assigning, to)} />
              <button type="button" className="neutral" disabled={saving} onClick={() => choose(NONE)}>{t('beneficiaries.worker.clear')}</button>
            </>
          )}
          <p>{chosen instanceof Map && count >= ASSIGN_FAMILIES_MAX ? t('beneficiaries.worker.limit', { max: ASSIGN_FAMILIES_MAX }) : t('beneficiaries.worker.help')}</p>
        </div>
      )}
      <TableWrap label={t('beneficiaries.title')}>
        <table className="table bn-table">
          <thead>
            <tr>
              {assigning && <th />}
              <th>{t('beneficiaries.col.ref')}</th>
              <th className="bn-head">{t('beneficiaries.col.head')}</th>
              <th>{t('beneficiaries.col.country')}</th>
              <th>{t('beneficiaries.col.programs')}</th>
              <th className="bn-center">{t('beneficiaries.col.dependents')}</th>
              <th className="num">{t('beneficiaries.col.received')}</th>
              <th>{t('beneficiaries.col.lastAssistance')}</th>
              <th>{t('beneficiaries.col.approved')}</th>
              <th>{t('beneficiaries.worker.label')}</th>
              <th>{t('beneficiaries.col.zakat')}</th>
              <th>{t('beneficiaries.col.status')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                {assigning && (
                  <td>
                    <label className="bn-pick">
                      <input type="checkbox" aria-label={t('beneficiaries.worker.selectRow', { name: nameOf(r.head, lang) || r.refCode || t('beneficiaries.noHead') })}
                        checked={chosen instanceof Map ? chosen.has(r.id) : true}
                        disabled={saving || !(chosen instanceof Map) || (count >= ASSIGN_FAMILIES_MAX && !chosen.has(r.id))} onChange={() => pick(r)} />
                    </label>
                  </td>
                )}
                <td className="bn-ref">{r.refCode ? <Ltr>{r.refCode}</Ltr> : t('beneficiaries.noRef')}</td>
                <td>
                  <Link className="bn-name" dir="auto" to={`/beneficiaries/${r.id}?country=${r.countryId}`}>{nameOf(r.head, lang) || t('beneficiaries.noHead')}</Link>
                  <div className="bn-meta">{familyLine(r, t)}</div>
                </td>
                <td className="bn-nowrap">{countryOf(r.countryId)}</td>
                <td data-testid="programs-cell">
                  {programs ? <ProgramChips programs={r.programs.map((p) => programs.find((x) => x.id === p.id)).filter((x): x is ProgramRow => Boolean(x))} lang={lang} /> : formatNumber(r.programs.length, lang)}
                </td>
                <td className="bn-center bn-strong">{formatNumber(r.dependents, lang)}</td>
                <td className="num bn-strong">{r.receivedYtdUsd ? <Ltr>{usdText(r.receivedYtdUsd.replace('.', ''), lang, false)}</Ltr> : '—'}</td>
                <td className="bn-date">{r.lastAssistanceOn ? <DateText>{formatDay(r.lastAssistanceOn, lang)}</DateText> : '—'}</td>
                <td className="bn-date">{r.approvedOn ? <DateText>{formatDay(r.approvedOn, lang)}</DateText> : '—'}</td>
                <td>{r.caseWorker ? <span dir="auto">{nameFor(r.caseWorker, lang)}</span> : '—'}</td>
                <td><ZakatStatus status={r.zakat} short /></td>
                <td><Badge tone={householdTone(r.status)} compact>{t(`beneficiaries.statuses.${r.status}`, { defaultValue: t('beneficiaries.other') })}</Badge></td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableWrap>
      <div className="bn-foot">
        <span aria-live="polite">{total === undefined ? t('beneficiaries.showingUnknown', range) : t('beneficiaries.showing', { ...range, total: formatNumber(total, lang) })}</span>
        <div className="bn-pager">
          <button type="button" className="neutral" disabled={cursors.length === 0 || list.isPlaceholderData} onClick={() => setCursors(cursors.slice(0, -1))}>{t('beneficiaries.previous')}</button>
          <button type="button" className="neutral" disabled={!next || list.isPlaceholderData} onClick={() => setCursors([...cursors, next!])}>{t('beneficiaries.next')}</button>
        </div>
      </div>
    </div>
  );
}

const WITH_CHILDREN = ['two_parents', 'single_mother', 'single_father', 'kin', 'nonkin'];

/** "Single mother · 2 children": the family type, and the dependents where that type has children. */
function familyLine(r: HouseholdRow, t: ReturnType<typeof useTranslation>['t']): string {
  if (!r.familyType) return '';
  const type = t(`beneficiaries.familyShort.${r.familyType}`, { defaultValue: t('beneficiaries.other') });
  return WITH_CHILDREN.includes(r.familyType) && r.dependents > 0 ? `${type} · ${t('beneficiaries.children', { n: r.dependents })}` : type;
}

function ProgramChips({ programs, lang }: { programs: ProgramRow[]; lang: Lang }) {
  if (programs.length === 0) return <>—</>;
  return <span className="bn-programs">{programs.map((p) => <ProgramTag key={p.id} colour={p.labelColour}>{nameFor(p, lang)}</ProgramTag>)}</span>;
}
