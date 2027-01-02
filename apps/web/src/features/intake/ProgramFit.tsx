import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Money, NOT_NOW_REASONS, asksCash, asksChildren, namedPermission, type CurrencyCode, type FitDecision, type FitDecisionInput, type FitProgram, type NotNowReason, type OutsideAidEntry, type ProgramFit as Fit } from '@bms/shared';
import { api } from '../../api/client';
import { apiErrorText } from '../../api/error-text';
import { screenCountry } from '../../app/workspace-model';
import { useWorkspace } from '../../app/workspace';
import { WorkspaceGate } from '../../app/WorkspaceGate';
import { Badge, type Tone } from '../../ui/Badge';
import { Notice } from '../../ui/Field';
import { NumberInput, TextInput } from '../../ui/inputs';
import { PageHeader } from '../../ui/PageHeader';
import { formatDay, formatMoney, type Lang } from '../../i18n/format';
import { useMe } from '../auth/me';
import { permissionMissing } from '../auth/RequirePermission';
import './program-fit.css';

interface Draft { decision: FitDecision | ''; reason: NotNowReason | ''; reasonText: string; purpose: string; amount: string; kids: string[] }
const EMPTY: Draft = { decision: '', reason: '', reasonText: '', purpose: '', amount: '', kids: [] };
const STRENGTH_TONE: Record<string, Tone> = { strong: 'solid', possible: 'warn', available: 'neutral' };
const AMOUNT = /^\d{1,16}(\.\d{1,2})?$/;

const fromServer = (p: FitProgram): Draft => (p.decision ? {
  decision: p.decision.decision, reason: p.decision.reason ?? '', reasonText: p.decision.reasonText ?? '',
  purpose: p.decision.extra.purpose ?? '', amount: p.decision.extra.amount ?? '', kids: p.decision.childPersonIds,
} : EMPTY);

/** The problem with one decision as an i18n key, or null when it can be saved. Mirrors the API's checks. */
export function draftProblem(p: Pick<FitProgram, 'extras'>, d: Draft): string | null {
  if (d.decision === 'not_now' && !d.reason) return 'programFit.err.reason';
  if (d.decision === 'not_now' && d.reason === 'other' && !d.reasonText.trim()) return 'programFit.err.reasonText';
  if (d.decision === 'confirm' && asksCash(p.extras)) {
    if (!d.purpose.trim() || !d.amount.trim()) return 'programFit.err.cash';
    if (!AMOUNT.test(d.amount.trim())) return 'programFit.err.amount';
  }
  if (d.decision === 'confirm' && asksChildren(p.extras) && d.kids.length === 0) return 'programFit.err.kids';
  return null;
}

export function toInput(p: Pick<FitProgram, 'programId' | 'extras'>, d: Draft): FitDecisionInput | null {
  if (!d.decision) return null;
  return {
    programId: p.programId, decision: d.decision,
    ...(d.decision === 'not_now' ? { reason: d.reason as NotNowReason, ...(d.reason === 'other' ? { reasonText: d.reasonText.trim() } : {}) } : {}),
    ...(d.decision === 'confirm' && asksCash(p.extras) ? { extra: { purpose: d.purpose.trim(), amount: d.amount.trim() } } : {}),
    ...(d.decision === 'confirm' && asksChildren(p.extras) ? { childPersonIds: d.kids } : {}),
  };
}

export function ProgramFit() {
  const { t } = useTranslation();
  const { id = '' } = useParams();
  const me = useMe().data;
  // Intake staff decide; whoever may open the family's record reads the page.
  const at = screenCountry(useWorkspace().value, (me?.countries ?? []).filter((c) => c.permissions.includes('intake') || c.permissions.includes('records')));
  if (at.kind !== 'ok') return <WorkspaceGate className="pf-page" eyebrow={t('programFit.eyebrow')} title={t('programFit.title')} kind={at.kind} forbidden={permissionMissing(t, namedPermission(['intake', 'records']))} />;
  return <ProgramFitView key={`${at.country.countryId}-${id}`} countryId={at.country.countryId} householdId={id} canEdit={at.country.permissions.includes('intake')} />;
}

export function ProgramFitView({ countryId, householdId, canEdit }: { countryId: string; householdId: string; canEdit: boolean }) {
  const { t, i18n } = useTranslation();
  const lang = (i18n.language === 'ar' ? 'ar' : 'en') as Lang;
  const qc = useQueryClient();
  const path = `/api/households/${encodeURIComponent(householdId)}/program-fit`;
  const headers = { 'x-country-id': countryId };
  const key = ['program-fit', householdId];
  const q = useQuery({ queryKey: key, queryFn: () => api<Fit>(path, { headers }), retry: false });
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [added, setAdded] = useState<FitProgram[]>([]);
  const [adding, setAdding] = useState(false);
  const [pick, setPick] = useState('');
  const [attempted, setAttempted] = useState(false);
  const [busy, setBusy] = useState<'save' | 'send' | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (q.data) setDrafts(Object.fromEntries(q.data.programs.map((p) => [p.programId, fromServer(p)])));
  }, [q.data]);

  if (q.isError) return <section className="pf-page"><PageHeader eyebrow={t('programFit.eyebrow')} title={t('programFit.title')} /><Notice kind="error">{apiErrorText(q.error, t)}</Notice></section>;
  if (!q.data) return <section className="pf-page"><PageHeader eyebrow={t('programFit.eyebrow')} title={t('programFit.title')} /><p>{t('common.loading')}</p></section>;
  const fit = q.data;
  const closed = fit.householdStatus !== 'pending_review';
  const approved = fit.householdStatus === 'active' || fit.householdStatus === 'active_imported';
  // An approved family has two kinds of program left to answer. A suggested one (Needs review) takes only what it asks on Confirm; an approver
  // decides there. One it matches, or one without a rule, that nobody has put forward takes Confirm, which puts it forward, or "Not now".
  // One it waits for that asks for more takes Confirm with the details too; the approver then enrols it under By program.
  const detailsSuggested = closed ? fit.programs.filter((p) => p.extras && fit.openSuggestions?.includes(p.programId)).map((p) => p.programId) : [];
  const detailsWaiting = approved ? fit.programs.filter((p) => p.extras && p.enrolment === 'waiting_list').map((p) => p.programId) : [];
  const detailsOnly = [...new Set([...detailsSuggested, ...detailsWaiting])];
  const decidable = closed ? fit.decidable : [];
  const answerable = (id: string) => !closed || detailsOnly.includes(id) || decidable.includes(id);
  const lockedFor = (id: string) => !canEdit || !answerable(id);
  // Once approved, a program the family is in or waits for is a fact, not a question.
  const placeOf = (p: FitProgram) => (closed ? p.enrolment : null);
  const settled = (p: FitProgram) => placeOf(p) && !detailsWaiting.includes(p.programId);
  const offFor = (id: string, v: FitDecision) => lockedFor(id) || (closed && v !== 'confirm' && !(v === 'not_now' && decidable.includes(id)));
  const programs = [...fit.programs, ...added.filter((a) => !fit.programs.some((p) => p.programId === a.programId))];
  const draftOf = (id: string) => drafts[id] ?? EMPTY;
  const set = (id: string, patch: Partial<Draft>) => setDrafts((d) => ({ ...d, [id]: { ...(d[id] ?? EMPTY), ...patch } }));
  const name = (x: { nameEn: string | null; nameAr: string | null }) => (lang === 'ar' ? x.nameAr || x.nameEn : x.nameEn || x.nameAr) ?? '';
  const counted = programs.filter((p) => !settled(p) && answerable(p.programId));
  const count = (v: FitDecision) => counted.filter((p) => draftOf(p.programId).decision === v).length;
  // a program without a rule is offered for every family: it needs no answer (the API's own check)
  const optional = (p: FitProgram) => p.strength === 'available' && !p.addedByHand;
  const open = counted.filter((p) => !optional(p) && !draftOf(p.programId).decision).length;
  // On an approved family a card can stay locked for a reason its badges do not show.
  const unexplained = approved && programs.some((p) => !settled(p) && !answerable(p.programId) && !fit.openSuggestions.includes(p.programId));
  const problems = programs.filter((p) => answerable(p.programId)).map((p) => draftProblem(p, draftOf(p.programId))).filter((x): x is string => !!x);
  // An approved family with only details to fill in has nothing to save before one of them is on Confirm.
  const nothingToSave = approved && decidable.length === 0 && !detailsOnly.some((id) => draftOf(id).decision === 'confirm');
  const kidsOf = (p: FitProgram) => (p.anyMember ? fit.members : fit.orphanChildren);
  const others = fit.others.filter((o) => !programs.some((p) => p.programId === o.programId));

  const persist = async (): Promise<boolean> => {
    setAttempted(true);
    setFailure(null);
    setNotice(null);
    if (problems.length) return false;
    const decisions = programs.filter((p) => !closed || decidable.includes(p.programId) || (detailsOnly.includes(p.programId) && draftOf(p.programId).decision === 'confirm')).map((p) => toInput(p, draftOf(p.programId))).filter((x): x is FitDecisionInput => !!x);
    await api<Fit>(path, { method: 'PUT', headers, json: { decisions } });
    return true;
  };
  const run = async (kind: 'save' | 'send') => {
    setBusy(kind);
    const forward = decidable.some((id) => draftOf(id).decision === 'confirm');
    try {
      if (!(await persist())) return;
      if (kind === 'send') await api<Fit>(`${path}/submit`, { headers, json: {} });
      setAdded([]);
      setNotice(t(kind === 'send' ? 'programFit.sent' : forward ? 'programFit.putForward' : 'programFit.saved'));
      // the lists that lead here show the change when the person goes back
      if (closed) for (const list of ['program-backlog', 'review']) void qc.invalidateQueries({ queryKey: [list] });
      await qc.invalidateQueries({ queryKey: key });
    } catch (e) {
      setFailure(apiErrorText(e, t));
    } finally {
      setBusy(null);
    }
  };
  const addProgram = () => {
    const o = fit.others.find((x) => x.programId === pick);
    if (!o) return;
    setAdded((a) => [...a, { programId: o.programId, code: '', nameEn: o.nameEn, nameAr: o.nameAr, strength: 'available', addedByHand: true, extras: null, anyMember: false, reasons: [], enrolment: null, decision: null }]);
    setAdding(false);
    setPick('');
  };
  const snap = fit.snapshot;
  const facts = [
    snap.familyType ? t(`intake.familyType.${snap.familyType}`, { defaultValue: snap.familyType }) : null,
    t('programFit.members', { count: snap.memberCount }),
    snap.governorate,
    snap.housing ? t(`intake.housing.${snap.housing}`, { defaultValue: snap.housing }) : null,
    ...snap.tags.map((x) => name(x)),
  ].filter((x): x is string => !!x);

  return (
    <section className="pf-page">
      <Link className="pf-back" to={`/beneficiaries/${encodeURIComponent(householdId)}`}>{t('programFit.back')}</Link>
      <PageHeader eyebrow={closed ? undefined : t('programFit.eyebrow')} title={t('programFit.title')} />
      <p className="pf-lede">{t('programFit.lede')}</p>
      <section aria-label={t('programFit.snapshot')} className="pf-snapshot">
        {facts.map((f) => <span key={f} className="pf-fact" dir="auto">{f}</span>)}
      </section>
      {!canEdit && <Notice kind="ok">{t('programFit.viewOnly')}</Notice>}
      {canEdit && closed && decidable.length > 0 && <Notice kind="ok">{t('programFit.decidable')}</Notice>}
      {canEdit && detailsSuggested.length > 0 && <Notice kind="ok">{t('programFit.detailsOnly')}</Notice>}
      {canEdit && detailsWaiting.length > 0 && <Notice kind="ok">{t('programFit.detailsWaiting')}</Notice>}
      {canEdit && closed && decidable.length + detailsOnly.length === 0 && <Notice kind="ok">{t(approved ? 'programFit.nothingOpen' : fit.householdStatus === 'waiting_list' ? 'programFit.waitingFamily' : 'programFit.closed')}</Notice>}
      {canEdit && unexplained && <p className="pf-note">{t('programFit.locked')}</p>}
      {failure && <Notice kind="error">{failure}</Notice>}
      {notice && <Notice kind="ok">{notice}</Notice>}
      <div className="pf-layout">
        <div className="pf-main">
          {programs.map((p) => {
            const d = draftOf(p.programId);
            const problem = attempted && answerable(p.programId) ? draftProblem(p, d) : null;
            const place = placeOf(p);
            const hide = settled(p);
            const pname = name(p);
            const locked = lockedFor(p.programId);
            return (
              <section key={p.programId} className={`card pf-card pf-${d.decision || 'open'}`} aria-label={pname}>
                <div className="pf-card-head">
                  <span className="pf-name" dir="auto">{pname}</span>
                  <span className="pf-actions">
                    {closed && fit.openSuggestions.includes(p.programId) && <Badge tone="info">{t('programFit.inReview')}</Badge>}
                    {place ? <Badge tone={place === 'active' ? 'solid' : 'warn'}>{t(`programFit.enrolment.${place}`)}</Badge>
                      : <Badge tone={STRENGTH_TONE[p.strength] ?? 'neutral'}>{t(`programFit.strength.${p.strength}`)}</Badge>}
                  </span>
                </div>
                {!hide && <ul className="pf-reasons">
                  {p.reasons.map((r, i) => (
                    <li key={i}>
                      <span aria-hidden="true" className={r.met === true ? 'pf-ok' : 'pf-q'}>{r.met === true ? '✓' : '?'}</span>
                      <span className="pf-hidden">{t(r.met === true ? 'programFit.reasonMet' : 'programFit.reasonUnknown')}: </span>
                      <span dir="auto">{lang === 'ar' ? r.textAr : r.textEn}</span>
                    </li>
                  ))}
                </ul>}
                {!hide && answerable(p.programId) && optional(p) && !d.decision && <p className="pf-note">{t('programFit.optional')}</p>}
                {!hide && <div role="group" aria-label={t('programFit.decisionFor', { name: pname })} className="pf-actions">
                  {(['confirm', 'waitlist', 'not_now'] as const).map((v) => (
                    <button key={v} type="button" disabled={offFor(p.programId, v)} aria-pressed={d.decision === v} className={`pf-btn pf-btn-${v}${d.decision === v ? ' on' : ''}`}
                      onClick={() => set(p.programId, { decision: d.decision === v ? '' : v })}>{t(`programFit.decision.${v}`)}</button>
                  ))}
                </div>}
                {!hide && d.decision === 'not_now' && (
                  <div className="pf-fields">
                    <label className="pf-label">{t('programFit.reason')}
                      <select value={d.reason} disabled={locked} onChange={(e) => set(p.programId, { reason: e.target.value as NotNowReason })}>
                        <option value="">{t('programFit.chooseReason')}</option>
                        {NOT_NOW_REASONS.map((r) => <option key={r} value={r}>{t(`programFit.reasons.${r}`)}</option>)}
                      </select>
                    </label>
                    {d.reason === 'other' && (
                      <label className="pf-label">{t('programFit.reasonText')}
                        <TextInput value={d.reasonText} disabled={locked} maxLength={500} onValueChange={(v) => set(p.programId, { reasonText: v })} />
                      </label>
                    )}
                  </div>
                )}
                {d.decision === 'confirm' && asksCash(p.extras) && (
                  <div className="pf-module">
                    <span className="pf-module-title"><span aria-hidden="true">✓</span> {t('programFit.cashTitle')}</span>
                    <div className="pf-fields">
                      <label className="pf-label">{t('programFit.cashPurpose')}
                        <TextInput value={d.purpose} disabled={locked} maxLength={300} placeholder={t('programFit.cashPurposePh')} onValueChange={(v) => set(p.programId, { purpose: v })} />
                      </label>
                      <label className="pf-label">{t('programFit.cashAmount')}
                        <NumberInput value={d.amount} disabled={locked} placeholder="0" onValueChange={(v) => set(p.programId, { amount: v })} />
                      </label>
                    </div>
                  </div>
                )}
                {d.decision === 'confirm' && asksChildren(p.extras) && (
                  <div className="pf-module">
                    <span className="pf-module-title"><span aria-hidden="true">✓</span> {t(p.anyMember ? 'programFit.anyMemberTitle' : 'programFit.orphanTitle')}</span>
                    {kidsOf(p).length === 0 ? <p className="pf-note">{t(p.anyMember ? 'programFit.noAnyMember' : !closed ? 'programFit.noKids' : decidable.includes(p.programId) ? 'programFit.noKidsApproved' : detailsWaiting.includes(p.programId) ? 'programFit.noKidsWaiting' : 'programFit.noKidsSuggested')}</p> : (
                      <div role="group" aria-label={t(p.anyMember ? 'programFit.anyMemberQuestion' : 'programFit.kidsQuestion')} className="pf-kids">
                        <span className="pf-label">{t(p.anyMember ? 'programFit.anyMemberQuestion' : 'programFit.kidsQuestion')}</span>
                        <div className="pf-actions">
                          {kidsOf(p).map((c) => {
                            const on = d.kids.includes(c.personId);
                            return (
                              <button key={c.personId} type="button" disabled={locked} aria-pressed={on} className={`pf-kid${on ? ' on' : ''}`}
                                onClick={() => set(p.programId, { kids: on ? d.kids.filter((k) => k !== c.personId) : [...d.kids, c.personId] })}>
                                {c.ageYears === null ? name(c) : t('programFit.kidLabel', { name: name(c), age: c.ageYears })}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                )}
                {problem && <p className="pf-error" role="alert">{t(problem)}</p>}
              </section>
            );
          })}
          {canEdit && !closed && (adding ? (
            <div className="pf-add">
              {others.length === 0 ? <p className="pf-note">{t('programFit.noOthers')}</p> : (
                <label className="pf-label">{t('programFit.addChoose')}
                  <select value={pick} onChange={(e) => setPick(e.target.value)}>
                    <option value="">{t('intake.chooseOne')}</option>
                    {others.map((o) => <option key={o.programId} value={o.programId}>{name(o)}</option>)}
                  </select>
                </label>
              )}
              <div className="pf-actions">
                <button type="button" className="primary" disabled={!pick} onClick={addProgram}>{t('programFit.addConfirm')}</button>
                <button type="button" className="neutral" onClick={() => setAdding(false)}>{t('programFit.addCancel')}</button>
              </div>
            </div>
          ) : (
            <button type="button" className="pf-add-btn" onClick={() => setAdding(true)}>{t('programFit.add')}</button>
          ))}
        </div>
        <aside className="pf-aside">
          {(!closed || counted.length > 0) && <section className="pf-summary" aria-label={t('programFit.yourDecisions')}>
            <span className="pf-summary-eyebrow">{t('programFit.yourDecisions')}</span>
            <span>{t('programFit.counts', { confirm: count('confirm'), wait: count('waitlist'), notNow: count('not_now'), open })}</span>
            {!closed && <span className="pf-summary-note">{t('programFit.approvalNote')}</span>}
            {!closed && programs.length > 0 && open === 0 && count('confirm') + count('waitlist') === 0 && <p className="pf-none" role="status">{t('programFit.noneChosen')}</p>}
            {canEdit && (!closed || decidable.length + detailsOnly.length > 0) && (
              <>
                {!closed && <button type="button" className="pf-send" disabled={open > 0 || busy !== null} onClick={() => void run('send')}>
                  {busy === 'send' ? t('programFit.sending') : open > 0 ? t('programFit.decideFirst') : t('programFit.send')}
                </button>}
                <button type="button" className="neutral" disabled={busy !== null || nothingToSave} onClick={() => void run('save')}>{busy === 'save' ? t('programFit.saving') : t('programFit.save')}</button>
              </>
            )}
          </section>}
          <section className="card pf-side" aria-label={t('programFit.outsideAid')}>
            <span className="pf-side-title">{t('programFit.outsideAid')}</span>
            {fit.outsideAid.length === 0 ? <span>{t('programFit.noOutsideAid')}</span> : (
              <ul className="pf-aid">{fit.outsideAid.map((a) => <li key={a.id}><AidLine a={a} lang={lang} /></li>)}</ul>
            )}
          </section>
          <section className="card pf-side">
            <span className="pf-side-title">{t('programFit.whereTitle')}</span>
            <span>{t('programFit.whereBody')}</span>
          </section>
        </aside>
      </div>
    </section>
  );
}

function AidLine({ a, lang }: { a: OutsideAidEntry; lang: Lang }) {
  let money = '';
  if (a.amount && a.currency) { try { money = formatMoney(Money.parse(a.amount, a.currency as CurrencyCode), lang); } catch { money = `${a.amount} ${a.currency}`; } }
  return (
    <>
      <strong dir="auto">{a.organisation}</strong> · <span dir="auto">{a.aidType}</span>{money && <> · {money}</>}
      {' · '}{formatDay(a.fromDate, lang)}{a.toDate ? ` – ${formatDay(a.toDate, lang)}` : ''}
    </>
  );
}
