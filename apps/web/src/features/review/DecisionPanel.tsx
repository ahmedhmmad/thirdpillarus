import { useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { DENY_REASONS, type OutsideAidReview, type ProgramFit, type ProgramMatch, type CallLog, type IntakeFlag, type NextDistribution, type ReviewKind, type SuggestedProgram } from '@bms/shared';
import { api } from '../../api/client';
import { nameFor, type Page } from '../../api/hooks';
import { Field, Notice } from '../../ui/Field';
import type { ProgramRow } from '../programs/program-model';
import { DuplicateNotice } from './DuplicateNotice';
import { PlacesFull } from './PlacesFull';
import { approveBody, denyBody, keyFor, reviewErrorKey, safeguardingBody, zakatBody } from './review-model';

export interface QueueItem {
  id: string;
  kind: ReviewKind;
  status: 'open' | 'done';
  household: { id: string; refCode: string | null; status: string; familyType: string | null; head: { nameAr: string | null; nameEn: string | null } | null; source: string; people: number };
  /** On missing_documents items: what is missing, and for how many people. */
  missingDocuments: Array<{ nameAr: string; nameEn: string; people: number }> | null;
  /** On application items that came from a phone: what the reviewer has to know, and how many files are still on it. */
  flags?: IntakeFlag[];
  filesWaiting?: number;
  /** On outside_aid items. */
  outsideAid?: OutsideAidReview | null;
  /** On outside_aid items: every program the family matches and is not in. */
  programMatches?: ProgramMatch[] | null;
  /** On program_suggestion items. */
  program?: SuggestedProgram | null;
  /** On application_needed items, for records holders. */
  note?: string | null;
  /** On message_problem items ("Call needed"). */
  calls?: CallLog[] | null;
  nextDistribution?: NextDistribution | null;
  assignee: { nameAr: string | null; nameEn: string | null } | null;
  decider: { nameAr: string | null; nameEn: string | null } | null;
  person: { id: string; nameAr: string | null; nameEn: string | null } | null;
  zakat: { status: string; reason: string | null } | null;
  assignedTo: string | null;
  createdAt: string;
  decidedAt: string | null;
  decidedBy: string | null;
  decision: { decision?: string; outcome?: string; handled?: boolean; auto?: string; call?: string; reason?: string; programIds?: string[] } | null;
}

const today = () => new Date().toISOString().slice(0, 10);
const ZAKAT_OUTCOMES = ['eligible', 'not_eligible_nisab', 'not_eligible_banu_hashim', 'not_eligible_non_muslim'] as const;

interface Props { item: QueueItem; countryId: string; onClose: () => void }

/**
 * The shell of every panel: a form with the item's own mutation, its translated error, and Cancel. An application
 * decision tints the panel by its mode (NeedsReview.dc.html): approve info, waiting list warn, deny danger.
 */
export function PanelForm({ id, title, confirm, body, mutation, onClose, mode, children }: {
  id: string; title: string; mode?: 'approve' | 'waiting_list' | 'deny'; confirm: string; body: unknown; mutation: { isPending: boolean; isError: boolean; error: unknown; mutate: () => void }; onClose: () => void; children: ReactNode;
}) {
  const { t } = useTranslation();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (body && !mutation.isPending) mutation.mutate();
  };
  return (
    <form className="tile rv-panel" id={id} data-mode={mode} onSubmit={submit} aria-label={title}>
      <h3>{title}</h3>
      {children}
      {mutation.isError && <Notice kind="error">{t(reviewErrorKey(mutation.error))}</Notice>}
      <div className="rv-panel-actions">
        <button type="submit" className="primary" disabled={!body || mutation.isPending}>{mutation.isPending ? t('review.working') : confirm}</button>
        <button type="button" className="neutral" onClick={onClose}>{t('review.cancel')}</button>
      </div>
    </form>
  );
}

const useDone = (onClose: () => void) => {
  const qc = useQueryClient();
  return async () => {
    await qc.invalidateQueries({ queryKey: ['review'] });
    onClose();
  };
};

/** What to know about a registration sent from a phone. It blocks nothing. */
function PhoneNotes({ item }: { item: QueueItem }) {
  const { t } = useTranslation();
  const notes = [...(item.flags ?? []).map((f) => t(`review.phone.flag.${f}`)), ...(item.filesWaiting ? [t('review.phone.filesWaiting', { n: item.filesWaiting })] : [])];
  if (notes.length === 0) return null;
  return (
    <section className="rv-dup" aria-label={t('review.phone.title')}>
      <p className="rv-dup-title">{t('review.phone.title')}</p>
      <ul>{notes.map((n) => <li key={n}>{n}</li>)}</ul>
    </section>
  );
}

/** Approve, waiting list or deny. The decision route is idempotent: one key per distinct body. */
export function ApplicationPanel({ item, countryId, mode, onClose }: Props & { mode: 'approve' | 'waiting_list' | 'deny' }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const programs = useQuery({ queryKey: ['programs'], queryFn: () => api<Page<ProgramRow>>('/api/programs?limit=200'), enabled: mode !== 'deny', staleTime: 30 * 60_000, retry: false });
  const list = (programs.data?.items ?? []).filter((p) => !p.countryIds || p.countryIds.includes(countryId));
  // Program fit sent for approval: its confirmed and waitlisted programs are what approval enrols (the API reads them itself).
  const fit = useQuery({ queryKey: ['program-fit', item.household.id], queryFn: () => api<ProgramFit>(`/api/households/${encodeURIComponent(item.household.id)}/program-fit`, { headers: { 'x-country-id': countryId } }), enabled: mode !== 'deny', retry: false });
  const fitPrograms = fit.data?.submittedAt ? fit.data.programs.filter((p) => p.decision && p.decision.decision !== 'not_now') : [];
  // Fit started but not sent: the API refuses the decision (program_fit_not_sent), so the panel says so and offers no choice.
  const fitSentEmpty = !!fit.data?.submittedAt && fitPrograms.length === 0;
  const fitNotSent = !!fit.data && !fit.data.submittedAt && fit.data.programs.some((p) => p.decision);
  const [picked, setChosen] = useState<string[]>([]);
  const chosen = fitNotSent ? [] : fitPrograms.length ? fitPrograms.map((p) => p.programId) : picked;
  const [date, setDate] = useState('');
  const [method, setMethod] = useState('');
  const [reason, setReason] = useState('');
  const [comment, setComment] = useState('');
  const key = useRef(keyFor()).current;
  const body = mode === 'deny' ? denyBody(reason, comment) : approveBody(mode, chosen, { date, method }, comment, fitSentEmpty);
  const done = useDone(onClose);
  const m = useMutation({
    mutationFn: () => api(`/api/review/${item.id}/decision`, { json: body, headers: { 'x-country-id': countryId, 'Idempotency-Key': key(body) } }),
    onSuccess: done,
  });
  const toggle = (id: string) => setChosen((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id]));
  const title = t(mode === 'approve' ? 'review.approve' : mode === 'waiting_list' ? 'review.waitingList' : 'review.deny');
  const confirm = t(mode === 'approve' ? 'review.confirmApprove' : mode === 'waiting_list' ? 'review.confirmWaiting' : 'review.confirmDeny');
  const commentRequired = mode === 'deny' && reason === 'other';
  return (
    <PanelForm id={`panel-${item.id}`} title={title} confirm={confirm} body={body} mutation={m} onClose={onClose} mode={mode}>
      <DuplicateNotice itemId={item.id} countryId={countryId} />
      <PhoneNotes item={item} />
      {mode === 'deny' ? (
        <Field id={`reason-${item.id}`} label={t('review.denyReason')}>
          {(id) => (
            <select id={id} value={reason} onChange={(e) => setReason(e.target.value)}>
              <option value="">{t('review.chooseOne')}</option>
              {DENY_REASONS.map((r) => <option key={r} value={r}>{t(`review.denyReasons.${r}`)}</option>)}
            </select>
          )}
        </Field>
      ) : (
        <>
          <fieldset>
            <legend>{t(fitPrograms.length ? 'programFit.reviewFromFit' : 'review.programs')}</legend>
            {fitNotSent ? (
              <Notice kind="error">{t('review.err.program_fit_not_sent')}</Notice>
            ) : fitSentEmpty ? (
              <Notice kind="error">{t('programFit.noneChosen')}</Notice>
            ) : fitPrograms.length ? (
              <>
                <p className="rv-help">{t('programFit.reviewFromFitHelp')}</p>
                <ul>{fitPrograms.map((p) => <li key={p.programId}><span dir="auto">{nameFor(p, lang)}</span> · {t(`programFit.decision.${p.decision!.decision}`)}</li>)}</ul>
              </>
            ) : programs.isError ? (
              <Notice kind="error">{t('review.programsUnavailable')}</Notice>
            ) : programs.isPending ? (
              <p>{t('common.loading')}</p>
            ) : (
              <>
                <p className="rv-help">{t('review.programsHelp')}</p>
                <div className="pill-choices">
                  {list.map((p) => (
                    <label key={p.id} className="pill-choice">
                      <input type="checkbox" checked={chosen.includes(p.id)} onChange={() => toggle(p.id)} /><span dir="auto">{nameFor(p, lang)}</span>
                    </label>
                  ))}
                </div>
              </>
            )}
            {mode === 'approve' && <PlacesFull programIds={chosen} countryId={countryId} />}
          </fieldset>
          <fieldset>
            <legend>{t('review.meetingTitle')}</legend>
            <div className="grid">
            <Field id={`mdate-${item.id}`} label={t('review.meetingDate')}>
              {(id) => <input id={id} type="date" dir="ltr" max={today()} value={date} onChange={(e) => setDate(e.target.value)} />}
            </Field>
            <Field id={`mmethod-${item.id}`} label={t('review.meetingMethod')}>
              {(id) => (
                <select id={id} value={method} onChange={(e) => setMethod(e.target.value)}>
                  <option value="">{t('review.chooseOne')}</option>
                  <option value="in_person">{t('review.methods.in_person')}</option>
                  <option value="video">{t('review.methods.video')}</option>
                </select>
              )}
            </Field>
            </div>
          </fieldset>
        </>
      )}
      <Field id={`comment-${item.id}`} label={t(commentRequired ? 'review.commentRequired' : 'review.comment')}>
        {(id) => <textarea id={id} dir="auto" rows={3} value={comment} onChange={(e) => setComment(e.target.value)} />}
      </Field>
    </PanelForm>
  );
}

export function SafeguardingPanel({ item, countryId, onClose }: Props) {
  const { t } = useTranslation();
  const [visitedOn, setVisitedOn] = useState('');
  const [outcome, setOutcome] = useState('');
  const [comment, setComment] = useState('');
  const body = safeguardingBody(visitedOn, outcome, comment);
  const done = useDone(onClose);
  const m = useMutation({ mutationFn: () => api(`/api/review/${item.id}/safeguarding`, { json: body, headers: { 'x-country-id': countryId } }), onSuccess: done });
  return (
    <PanelForm id={`panel-${item.id}`} title={t('review.recordVisit')} confirm={t('review.confirmVisit')} body={body} mutation={m} onClose={onClose}>
      <Field id={`visit-${item.id}`} label={t('review.visitDate')}>
        {(id) => <input id={id} type="date" dir="ltr" max={today()} value={visitedOn} onChange={(e) => setVisitedOn(e.target.value)} />}
      </Field>
      <Field id={`outcome-${item.id}`} label={t('review.visitOutcome')}>
        {(id) => (
          <select id={id} value={outcome} onChange={(e) => setOutcome(e.target.value)}>
            <option value="">{t('review.chooseOne')}</option>
            <option value="no_concerns">{t('review.outcomes.no_concerns')}</option>
            <option value="concerns">{t('review.outcomes.concerns')}</option>
          </select>
        )}
      </Field>
      {outcome === 'concerns' && <p className="rv-help">{t('review.concernsHelp')}</p>}
      <Field id={`comment-${item.id}`} label={t(outcome === 'concerns' ? 'review.commentRequired' : 'review.comment')}>
        {(id) => <textarea id={id} dir="auto" rows={3} value={comment} onChange={(e) => setComment(e.target.value)} />}
      </Field>
    </PanelForm>
  );
}

/** For Sharia Reviewers. "eligible" is refused by the API (422 no_settings) while no settings are in force; that message is shown, not hidden. */
export function ZakatPanel({ item, countryId, onClose }: Props) {
  const { t } = useTranslation();
  const [outcome, setOutcome] = useState('');
  const [reason, setReason] = useState('');
  const body = useMemo(() => zakatBody(outcome, reason), [outcome, reason]);
  const done = useDone(onClose);
  const m = useMutation({ mutationFn: () => api(`/api/review/${item.id}/zakat`, { json: body, headers: { 'x-country-id': countryId } }), onSuccess: done });
  return (
    <PanelForm id={`panel-${item.id}`} title={t('review.decideZakat')} confirm={t('review.confirmZakat')} body={body} mutation={m} onClose={onClose}>
      <Field id={`zo-${item.id}`} label={t('review.zakatOutcome')}>
        {(id) => (
          <select id={id} value={outcome} onChange={(e) => setOutcome(e.target.value)}>
            <option value="">{t('review.chooseOne')}</option>
            {ZAKAT_OUTCOMES.map((o) => <option key={o} value={o}>{t(`intake.zakat.outcome.${o}`)}</option>)}
          </select>
        )}
      </Field>
      <Field id={`zr-${item.id}`} label={t('review.zakatReason')}>
        {(id) => <textarea id={id} dir="auto" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />}
      </Field>
    </PanelForm>
  );
}
