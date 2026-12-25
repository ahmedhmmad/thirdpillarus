import { useMutation, useQuery } from '@tanstack/react-query';
import { useRef, useState, type ReactNode } from 'react';
import { isCountryLocked } from '../../api/locked';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router-dom';
import { DISTRIBUTION_DENY_REASONS, Money, OVERRIDE_REASONS, type CurrencyCode } from '@bms/shared';
import { api } from '../../api/client';
import { apiErrorText } from '../../api/error-text';
import { useCountries } from '../../api/hooks';
import { useWorkspace } from '../../app/workspace';
import { WorkspaceGate } from '../../app/WorkspaceGate';
import { screenCountry } from '../../app/workspace-model';
import { formatMoney, localeFor, type Lang } from '../../i18n/format';
import { Field, Notice } from '../../ui/Field';
import { NoNames } from '../../ui/NoNames';
import { Ltr } from '../../ui/Ltr';
import { useMe } from '../auth/me';
import { Scanner } from './Scanner';
import { newCollectionId, stepFor, toCollectionInput, type ScanRecipient, type ScanResponse, type ScanStep } from './scan-model';
import './scan.css';

type Step = 'scan' | ScanStep | 'override' | 'deny' | 'dupoverride' | 'done' | 'denied';
interface DistributionHead { title: string; currency: CurrencyCode; recipientsTotal: number; recipientsCollected: number; stations?: { id: string; name: string }[] }
interface Outcome { title: string; text: string; tone: 'ok' | 'bad' }

/** The online scan screen (ScanDistribution.dc.html): one distribution, one card at a time, for staff with `distributions`. */
export function ScanDistribution() {
  const { t } = useTranslation();
  const { id } = useParams();
  const me = useMe().data;
  const at = screenCountry(useWorkspace().value, (me?.countries ?? []).filter((c) => c.permissions.includes('distributions')));
  if (at.kind !== 'ok' || !id) return <WorkspaceGate className="page sc-page" title={t('scan.eyebrow')} kind={at.kind === 'ok' ? 'forbidden' : at.kind} />;
  return <ScanScreen key={`${at.country.countryId}/${id}`} countryId={at.country.countryId} id={id} lead={at.country.permissions.includes('approve_overrides')} />;
}

const Tick = () => <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12l5 5L20 7" /></svg>;
const Cross = () => <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"><path d="M6 6l12 12" /><path d="M18 6L6 18" /></svg>;

function ScanScreen({ countryId, id, lead }: { countryId: string; id: string; lead: boolean }) {
  const { t, i18n } = useTranslation();
  const lang: Lang = i18n.language === 'ar' ? 'ar' : 'en';
  const me = useMe().data;
  const country = useCountries().data?.items.find((c) => c.id === countryId);
  const headers = { 'x-country-id': countryId };
  const staff = (lang === 'ar' && me?.name_ar) || me?.name_en || '';

  // The screen's one load: the distribution's title and count. Scanning does not wait for it.
  const head = useQuery({ queryKey: ['scan-distribution', countryId, id], queryFn: () => api<DistributionHead>(`/api/distributions/${id}`, { headers }) });
  const [added, setAdded] = useState({ collected: 0, total: 0 });
  const collected = (head.data?.recipientsCollected ?? 0) + added.collected;
  const total = (head.data?.recipientsTotal ?? 0) + added.total;

  const stations = head.data?.stations ?? [];
  const [pickedStation, setPickedStation] = useState('');
  // With more than one station the staff member says which one they work at; with one, it is that one.
  const stationId = stations.length > 1 ? (pickedStation || stations[0]!.id) : undefined;
  const lastHash = useRef('');
  const [step, setStep] = useState<Step>('scan');
  const [scan, setScan] = useState<ScanResponse | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [checked, setChecked] = useState(false);
  const [stationReason, setStationReason] = useState('');
  const [reason, setReason] = useState<string>(OVERRIDE_REASONS[0]);
  const [denyReason, setDenyReason] = useState<string>(DISTRIBUTION_DENY_REASONS[0]);
  const [note, setNote] = useState('');
  const [markReceived, setMarkReceived] = useState(true);
  const [dupReason, setDupReason] = useState('');
  // One UUID per confirm attempt: it is made when a card is scanned and kept until the attempt ends, so a retry after a
  // dropped connection sends the same id and the server answers with the first result.
  const attempt = useRef(newCollectionId());

  const rec: ScanRecipient | undefined = scan?.recipient;
  const clock = (d: Date | string) => new Intl.DateTimeFormat(localeFor(lang), { hour: '2-digit', minute: '2-digit', ...(country?.timeZone ? { timeZone: country.timeZone } : {}) }).format(new Date(d));
  const itemsText = (r: ScanRecipient | undefined): string => (r?.items ?? []).map((i) => {
    const label = i.kind === 'other_aid' && i.item ? i.item : t(`scan.kind.${i.kind}`);
    const qty = i.quantity && i.quantity > 1 ? ` × ${i.quantity}` : '';
    const money = head.data?.currency ? formatMoney(Money.parse(i.amount, head.data.currency), lang) : i.amount;
    return `${label}${qty} ${money}`;
  }).join(', ');

  const reset = () => {
    setStep('scan'); setScan(null); setOutcome(null); setChecked(false); setStationReason(''); setNote(''); setDupReason('');
    setMarkReceived(true); attempt.current = newCollectionId();
    lookup.reset(); confirm.reset(); override.reset(); dup.reset(); deny.reset();
  };

  const lookup = useMutation({
    mutationFn: (tokenHash: string) => api<ScanResponse>(`/api/distributions/${id}/scan`, { headers, json: { tokenHash, ...(stationId ? { stationId } : {}) } }),
    onSuccess: (r) => {
      attempt.current = newCollectionId();
      setScan(r); setChecked(false); setStationReason('');
      setDenyReason(r.result === 'not_eligible_for_fund' ? 'not_zakat_eligible' : DISTRIBUTION_DENY_REASONS[0]);
      setStep(stepFor(r));
    },
  });

  const collectorId = rec?.collector?.id;
  const bodyBase = () => toCollectionInput({ id: attempt.current, recipientId: rec!.id, collectorId: collectorId!, deviceTime: new Date().toISOString(), stationReason, ...(stationId ? { stationId } : {}) });

  const confirm = useMutation({
    mutationFn: () => api(`/api/distributions/${id}/collections`, { headers, json: bodyBase() }),
    onSuccess: () => {
      setAdded((a) => ({ ...a, collected: a.collected + 1 }));
      setOutcome({ tone: 'ok', title: t('scan.doneLogged'), text: t('scan.doneText', { name: rec!.displayName, items: itemsText(rec), time: clock(new Date()), staff }) });
      setStep('done');
    },
  });

  const override = useMutation({
    mutationFn: () => api(`/api/distributions/${id}/overrides/add`, {
      headers,
      json: {
        householdId: rec!.id, reason, ...(note.trim() ? { note: note.trim() } : {}), markReceived,
        ...(markReceived ? { collection: { id: attempt.current, collectedByPersonId: collectorId!, deviceTime: new Date().toISOString(), identityChecked: true } } : {}),
      },
    }),
    onSuccess: () => {
      setAdded((a) => ({ total: a.total + 1, collected: a.collected + (markReceived ? 1 : 0) }));
      const p = { name: rec!.displayName, ref: rec!.householdRef ?? '', reason: t(`distributions.overrideReasons.${reason}`), items: itemsText(rec), staff };
      setOutcome({ tone: 'ok', title: t(markReceived ? 'scan.addedReceived' : 'scan.added'), text: t(markReceived ? 'scan.overrideDoneReceived' : 'scan.overrideDonePending', p) });
      setStep('done');
    },
  });

  const dup = useMutation({
    mutationFn: () => api(`/api/distributions/${id}/overrides/duplicate`, { headers, json: { ...bodyBase(), reason: dupReason.trim() } }),
    onSuccess: () => {
      setOutcome({ tone: 'ok', title: t('scan.dupDoneTitle'), text: t('scan.dupDoneText', { name: rec!.displayName, ref: rec!.householdRef ?? '', items: itemsText(rec), reason: dupReason.trim(), time: clock(new Date()), staff }) });
      setStep('done');
    },
  });

  // A listed person who cannot be paid (zakat only) is marked denied on the server; someone not on the list has no
  // recipient row, so only the scan (already in the scan log) is kept.
  const listed = scan?.result === 'not_eligible_for_fund';
  const deny = useMutation({
    mutationFn: async () => {
      const extra = note.trim() ? { note: note.trim() } : {};
      if (listed) await api(`/api/distributions/${id}/marks`, { headers, json: { recipientId: rec!.id, status: 'denied', reason: denyReason, ...extra } });
      else await api(`/api/distributions/${id}/scan-denials`, { headers, json: { tokenHash: lastHash.current, reason: denyReason, ...extra, ...(stationId ? { stationId } : {}) } });
    },
    onSuccess: () => {
      const p = { name: rec!.displayName, ref: rec!.householdRef ?? '', reason: t(`distributions.denyReasons.${denyReason}`), time: clock(new Date()), staff };
      setOutcome({ tone: 'bad', title: t('scan.deniedTitle'), text: t('scan.deniedText', p) });
      setStep('denied');
    },
  });

  const error = (m: { isError: boolean; error: unknown }) => m.isError && !isCountryLocked(m.error) && <Notice kind="error">{apiErrorText(m.error, t)}</Notice>;
  const identityBox = (id_: string, on: boolean, set: (v: boolean) => void) => (
    <label className="sc-check" htmlFor={id_}><input id={id_} type="checkbox" checked={on} onChange={(e) => set(e.target.checked)} />{t('scan.identity')}</label>
  );
  const personLine = (r: ScanRecipient) => (
    <div className="sc-person">
      <Photo recipient={r} countryId={countryId} />
      <div className="sc-person-text">
        <span className="sc-name" dir="auto">{r.displayName}</span>
        <span className="sc-sub">{t('scan.householdOf', { ref: r.householdRef ?? '', count: r.size })}</span>
      </div>
    </div>
  );
  const ctaScanNext = <button type="button" className="primary large sc-bottom" onClick={reset}>{t('scan.next')}</button>;
  const reasonSelect = (idv: string, label: string, value: string, set: (v: string) => void, codes: readonly string[], ns: string) => (
    <Field id={idv} label={label}>{(i) => <select id={i} value={value} onChange={(e) => set(e.target.value)}>{codes.map((c) => <option key={c} value={c}>{t(`${ns}.${c}`)}</option>)}</select>}</Field>
  );
  const noteField = (idv: string, placeholder: string) => (
    <Field id={idv} label={t('scan.noteLabel')}>{(i) => <><textarea id={i} rows={3} value={note} placeholder={placeholder} onChange={(e) => setNote(e.target.value)} /><NoNames /></>}</Field>
  );
  const circle = (tone: 'ok' | 'bad') => <div className={`sc-circle ${tone}`} aria-hidden="true">{tone === 'ok' ? <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12l5 5L20 7" /></svg> : <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"><path d="M6 6l12 12" /><path d="M18 6L6 18" /></svg>}</div>;
  const result = (tone: 'ok' | 'bad', title: string, text: ReactNode, extra?: ReactNode) => (
    <div className="sc-result">
      {circle(tone)}
      <h2 className={`sc-result-title ${tone}`}>{title}</h2>
      <p className="sc-result-text" dir="auto">{text}</p>
      {extra}
      {ctaScanNext}
    </div>
  );

  const pct = total > 0 ? Math.min(100, Math.round((collected / total) * 100)) : 0;
  const ref = rec?.householdRef ?? '';
  const noCollector = rec !== undefined && !rec.collector;

  return (
    <section className="page sc-page">
      <header className="sc-head">
        <div className="sc-head-row">
          <div className="sc-head-text">
            <span className="sc-eyebrow">{t('scan.eyebrow')}</span>
            <span className="sc-title" dir="auto">{head.data?.title ?? (head.isError ? '' : t('common.loading'))}</span>
          </div>
          <span className="sc-count"><Ltr>{collected}<span className="sc-total"> / {total}</span></Ltr></span>
        </div>
        <div className="sc-bar" role="progressbar" aria-label={t('scan.progress', { count: collected, total })} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}><div className="sc-bar-fill" style={{ inlineSize: `${pct}%` }} /></div>
      </header>
      {head.isError && <Notice kind="error">{t('scan.loadFailed')}</Notice>}

      {step === 'scan' && (
        <div className="sc-body">
          {stations.length > 1 && (
            <Field id="sc-station-pick" label={t('scan.yourStation')}>{(i) => <select id={i} value={stationId} onChange={(e) => setPickedStation(e.target.value)}>{stations.map((st) => <option key={st.id} value={st.id}>{st.name}</option>)}</select>}</Field>
          )}
          <Scanner busy={lookup.isPending} onHash={(hash) => { lastHash.current = hash; lookup.mutate(hash); }} />
          {error(lookup)}
          <Link to="/assistance/new" className="sc-link">{t('scan.manualLink')}</Link>
        </div>
      )}

      {step === 'match' && rec && (
        <div className="sc-body">
          <div className="sc-card emphasis">
            {personLine(rec)}
            <span className="sc-meta">{t('scan.checkPhoto')}</span>
            <ul className="sc-checks">
              <li><Tick />{t('scan.checks.onList')}</li>
              <li><Tick />{t('scan.checks.idActive')}</li>
              <li><Tick />{t('scan.checks.notCollected')}</li>
              <li><Tick />{t(rec.fund === 'zakat' ? 'scan.checks.zakat' : 'scan.checks.sadaqah')}</li>
              {scan?.result === 'on_list_other_station' && <li className="bad"><Cross />{t('scan.checks.otherStation', { station: rec.stationName ?? '' })}</li>}
            </ul>
            {rec.mayReceive.length > 0 && (
              <div role="note" className="sc-zakat">
                {rec.mayReceive.map((m, i) => <span key={m.note + m.name} className={i === 0 ? 'sc-zakat-title' : undefined} dir="auto">{t(`scan.note.${m.note}`, { name: m.name })}</span>)}
              </div>
            )}
            <div className="sc-give"><span dir="auto">{t('scan.give', { items: itemsText(rec) })}</span></div>
            {scan?.result === 'on_list_other_station' && (
              <Field id="sc-station" label={t('scan.stationReason')} required>{(i, a) => <input id={i} {...a} type="text" value={stationReason} onChange={(e) => setStationReason(e.target.value)} />}</Field>
            )}
            {identityBox('sc-identity', checked, setChecked)}
          </div>
          {noCollector && <Notice kind="error">{t('scan.noCollector')}</Notice>}
          {error(confirm)}
          <button type="button" className="primary large" disabled={!checked || noCollector || confirm.isPending || (scan?.result === 'on_list_other_station' && stationReason.trim() === '')} onClick={() => confirm.mutate()}>
            {t(confirm.isPending ? 'scan.saving' : 'scan.confirm')}
          </button>
          <button type="button" className="neutral large" onClick={reset}>{t('scan.cancel')}</button>
        </div>
      )}

      {step === 'notlisted' && rec && (
        <div className="sc-body">
          <div role="alert" className="sc-alert">
            <Cross />
            <div className="sc-alert-text"><span className="sc-alert-title">{t('scan.notListedTitle')}</span><span>{t('scan.notListedText')}</span></div>
          </div>
          <div className="sc-card">{personLine(rec)}</div>
          <button type="button" className="primary large" onClick={() => { setNote(''); setStep('override'); }}>{t('scan.override')}</button>
          <button type="button" className="sc-deny large" onClick={() => { setNote(''); setStep('deny'); }}>{t('scan.deny')}</button>
          <button type="button" className="quiet" onClick={reset}>{t('scan.backToScanner')}</button>
        </div>
      )}

      {step === 'override' && rec && (
        <div className="sc-body">
          <h2 className="sc-h" dir="auto">{t('scan.overrideTitle', { name: rec.displayName })}</h2>
          {reasonSelect('sc-reason', t('scan.overrideReason'), reason, setReason, OVERRIDE_REASONS, 'distributions.overrideReasons')}
          {noteField('sc-note', t('scan.overrideNotePlaceholder'))}
          <label className="sc-check" htmlFor="sc-mark"><input id="sc-mark" type="checkbox" checked={markReceived} onChange={(e) => setMarkReceived(e.target.checked)} />{t('scan.markReceived', { items: itemsText(rec) })}</label>
          {markReceived && identityBox('sc-identity-o', checked, setChecked)}
          {markReceived && noCollector && <Notice kind="error">{t('scan.noCollector')}</Notice>}
          <span className="sc-meta">{t('scan.overrideNotice')}</span>
          {error(override)}
          <button type="button" className="primary large" disabled={override.isPending || (markReceived && (!checked || noCollector))} onClick={() => override.mutate()}>{t(override.isPending ? 'scan.saving' : 'scan.overrideSubmit')}</button>
          <button type="button" className="quiet" onClick={() => setStep('notlisted')}>{t('scan.back')}</button>
        </div>
      )}

      {step === 'deny' && rec && (
        <div className="sc-body">
          <h2 className="sc-h bad" dir="auto">{t('scan.denyTitle', { name: rec.displayName })}</h2>
          {reasonSelect('sc-deny-reason', t('scan.denyReason'), denyReason, setDenyReason, DISTRIBUTION_DENY_REASONS, 'distributions.denyReasons')}
          {noteField('sc-deny-note', t('scan.denyNotePlaceholder'))}
          <span className="sc-meta">{t(listed ? 'scan.denyNoticeRecorded' : 'scan.denyNoticeScanLog')}</span>
          {error(deny)}
          <button type="button" className="danger large" disabled={deny.isPending} onClick={() => deny.mutate()}>{t(deny.isPending ? 'scan.saving' : 'scan.denySubmit')}</button>
          <button type="button" className="quiet" onClick={() => setStep(listed ? 'blocked' : 'notlisted')}>{t('scan.back')}</button>
        </div>
      )}

      {step === 'blocked' && rec && (
        <div className="sc-body">
          <div role="alert" className="sc-alert">
            <Cross />
            <div className="sc-alert-text"><span className="sc-alert-title">{t('scan.blockedTitle')}</span><span dir="auto">{t('scan.blockedText', { name: rec.displayName, ref })}</span></div>
          </div>
          <div className="sc-card">{personLine(rec)}</div>
          <button type="button" className="sc-deny large" onClick={() => { setNote(''); setStep('deny'); }}>{t('scan.deny')}</button>
          <button type="button" className="quiet" onClick={reset}>{t('scan.backToScanner')}</button>
        </div>
      )}

      {step === 'revoked' && result('bad', t('scan.revokedTitle'), t('scan.revokedText'))}
      {step === 'invalid' && scan && result('bad', t(`scan.invalid.${scan.result === 'unknown_token' ? 'unknown_token' : 'not_valid_for_distribution'}.title`), t(`scan.invalid.${scan.result === 'unknown_token' ? 'unknown_token' : 'not_valid_for_distribution'}.text`))}

      {step === 'dup' && rec && scan?.previous && result('bad', t('scan.dupTitle'),
        t('scan.dupText', { name: rec.displayName, ref, at: clock(scan.previous.at), station: scan.previous.stationName, staff: scan.previous.staffName }),
        lead
          ? <button type="button" className="neutral large sc-stretch" onClick={() => { setChecked(false); setDupReason(''); setStep('dupoverride'); }}>{t('scan.dupOverride')}</button>
          : <p className="sc-meta" role="note">{t('scan.dupNeedsLead')}</p>)}

      {step === 'dupoverride' && rec && (
        <div className="sc-body">
          <h2 className="sc-h bad" dir="auto">{t('scan.dupTitle')}</h2>
          <Field id="sc-dup-reason" label={t('scan.dupReason')} required>{(i, a) => <><textarea id={i} {...a} rows={3} value={dupReason} onChange={(e) => setDupReason(e.target.value)} /><NoNames /></>}</Field>
          {identityBox('sc-identity-d', checked, setChecked)}
          {noCollector && <Notice kind="error">{t('scan.noCollector')}</Notice>}
          {error(dup)}
          <button type="button" className="primary large" disabled={dup.isPending || !checked || dupReason.trim() === '' || noCollector} onClick={() => dup.mutate()}>{t(dup.isPending ? 'scan.saving' : 'scan.dupSubmit')}</button>
          <button type="button" className="quiet" onClick={() => setStep('dup')}>{t('scan.back')}</button>
        </div>
      )}

      {step === 'done' && outcome && result('ok', outcome.title, outcome.text, <p className="sc-meta">{t('scan.saved')}</p>)}
      {step === 'denied' && outcome && result('bad', outcome.title, outcome.text)}
    </section>
  );
}

/** The photo from the record when the user may open it (documents need `records`); the mockup's silhouette otherwise. */
function Photo({ recipient, countryId }: { recipient: ScanRecipient; countryId: string }) {
  const { t } = useTranslation();
  const docId = recipient.photoDocumentId;
  const url = useQuery({
    queryKey: ['scan-photo', countryId, docId], enabled: Boolean(docId), retry: false, staleTime: 4 * 60_000,
    queryFn: () => api<{ url: string }>(`/api/documents/${docId}/url`, { headers: { 'x-country-id': countryId } }),
  });
  if (url.data?.url) return <img className="sc-photo" src={url.data.url} alt={t('scan.photoAlt')} />;
  return (
    <span className="sc-photo sc-silhouette" role="img" aria-label={t('scan.noPhoto')}>
      <svg aria-hidden="true" width="72" height="72" viewBox="0 0 40 40"><circle cx="20" cy="15" r="7.5" fill="currentColor" fillOpacity="0.45" /><path d="M5 40c1.5-9.5 8-14 15-14s13.5 4.5 15 14z" fill="currentColor" fillOpacity="0.45" /></svg>
    </span>
  );
}
