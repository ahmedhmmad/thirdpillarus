import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ASSISTANCE_METHODS, ASSISTANCE_TYPES, countryForms, Money, type CurrencyCode } from '@bms/shared';
import { api, ApiError } from '../../api/client';
import { apiErrorText } from '../../api/error-text';
import { isCountryLocked, errorText, reportRefusal } from '../../api/locked';
import { nameFor, useCountries, type Page } from '../../api/hooks';
import { screenCountry } from '../../app/workspace-model';
import { useWorkspace } from '../../app/workspace';
import { WorkspaceGate } from '../../app/WorkspaceGate';
import { formatDay, formatMoney, type Lang } from '../../i18n/format';
import { Badge } from '../../ui/Badge';
import { Field, Notice } from '../../ui/Field';
import { NoNames } from '../../ui/NoNames';
import { DateText, Ltr } from '../../ui/Ltr';
import { PageHeader } from '../../ui/PageHeader';
import { NumberInput, TextInput } from '../../ui/inputs';
import { countriesWith, useMe } from '../auth/me';
import { uploadDocument } from '../beneficiaries/Documents';
import { nameOf, type Household, type HouseholdRow, type Member } from '../beneficiaries/types';
import {
  distributionChoices, emptyForm, logErrorText, missingRequired, newIdempotencyKey, todayIn, toCollectionBody, toPayload, usdEquivalent, localEquivalent, perUsd, validateForm, zakatOptionState,
  type CheckView, type FormErrors, type HouseholdDistribution, type LogForm, type Text,
} from './log-model';
import { FromDistribution } from './FromDistribution';
import './assistance.css';

interface ProgramRow { id: string; code: string; nameAr: string; nameEn: string; active: boolean; oneOff?: boolean; countryIds?: string[] }
interface NameRef { id: string; nameAr: string | null; nameEn: string | null }
interface EventRow {
  id: string; type: string; typeOther: string | null; eventDate: string; amount: string; currency: CurrencyCode; usdAmount: string | null;
  status: 'recorded' | 'reversed'; program: { id: string; nameAr: string; nameEn: string }; person: NameRef;
}
interface PersonMoney {
  householdId: string;
  enrolledProgramIds: string[];
  year: number;
  byProgram: Array<{ program: { id: string; nameAr: string; nameEn: string }; usd: string; events: number; pendingRateCount: number }>;
  recent: EventRow[];
}
interface DocType { id: string; area: string; active: boolean }
type Mode = 'oneOff' | 'monthly' | 'distribution';

const SEARCH_DEBOUNCE_MS = 300;
const dollars = (amount: string) => `$${new Intl.NumberFormat('en', { useGrouping: true }).format(BigInt(amount.split('.')[0]!))}.${amount.split('.')[1]}`;

/** Log assistance (LogAssistance.dc.html): One-off, Monthly program and From a distribution. Needs `assistance_log`. */
export function LogAssistance() {
  const { t } = useTranslation();
  const me = useMe().data;
  const at = screenCountry(useWorkspace().value, countriesWith(me, 'assistance_log'));
  if (at.kind !== 'ok') return <WorkspaceGate className="page la-page" eyebrow={t('assistance.eyebrow')} title={t('assistance.title')} kind={at.kind} />;
  // Keyed by country: a workspace switch starts the form afresh, so nothing of one country is sent under another.
  return <LogScreen key={at.country.countryId} countryId={at.country.countryId} />;
}

function LogScreen({ countryId }: { countryId: string }) {
  const { t, i18n } = useTranslation();
  const lang = (i18n.language === 'ar' ? 'ar' : 'en') as Lang;
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [sp, setSp] = useSearchParams();
  const country = useCountries().data?.items.find((c) => c.id === countryId);
  const local = (country?.currency ?? 'USD') as CurrencyCode;
  const today = todayIn(country?.timeZone ?? 'UTC');
  const headers = { 'x-country-id': countryId };

  const personId = sp.get('personId') ?? '';
  const setPerson = (id: string) => setSp((prev) => {
    const next = new URLSearchParams(prev);
    if (id) next.set('personId', id);
    else next.delete('personId');
    return next;
  }, { replace: true });
  const [pickedHousehold, setPickedHousehold] = useState<string>('');

  // ---- the two screen calls: the person's money (with their household) and the household (its members)
  const money = useQuery({
    queryKey: ['person-money', countryId, personId],
    queryFn: () => api<PersonMoney>(`/api/persons/${encodeURIComponent(personId)}/money`, { headers }),
    enabled: Boolean(personId), retry: false, staleTime: 0, refetchOnMount: 'always',
  });
  // Once the person's household is known it is kept, so choosing another member never blanks the household while that member's money loads.
  useEffect(() => { if (money.data?.householdId) setPickedHousehold(money.data.householdId); }, [money.data?.householdId]);
  const householdId = money.data?.householdId ?? pickedHousehold;
  const household = useQuery({
    queryKey: ['household', countryId, householdId],
    queryFn: () => api<Household>(`/api/households/${encodeURIComponent(householdId)}`, { headers }),
    enabled: Boolean(householdId), retry: false,
  });
  // Reference data, cached like the country list.
  const programs = useQuery({ queryKey: ['programs'], queryFn: () => api<Page<ProgramRow>>('/api/programs?limit=200'), staleTime: 30 * 60_000, retry: false });

  const members = (household.data?.members ?? []).filter((m) => !m.deceased);
  const head = members.find((m) => m.roleInHousehold === 'head') ?? members[0];
  // A household chosen from the search opens on its head.
  useEffect(() => {
    if (!personId && pickedHousehold && head) setPerson(head.id);
  }, [personId, pickedHousehold, head?.id]);
  const forPerson = members.find((m) => m.id === personId);
  // A personId in the link that is not an active member of the loaded household (a deceased member, or a stale link).
  const personMissing = Boolean(personId && household.data && !forPerson);

  // ---- the form
  const canDistributions = countriesWith(useMe().data, 'distributions').some((c) => c.countryId === countryId);
  const [mode, setMode] = useState<Mode>('oneOff');
  const [form, setForm] = useState<LogForm>(() => emptyForm(local, today));
  const set = <K extends keyof LogForm>(k: K, v: LogForm[K]) => setForm((f) => ({ ...f, [k]: v }));
  const [file, setFile] = useState<File | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const proof = useRef<{ file: File; id: string } | null>(null);
  // One key per open form: made now and after "Save & log another", never on a retry (plan Review Focus 3).
  const key = useRef(newIdempotencyKey());
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Text | null>(null);
  const [saved, setSaved] = useState(false);
  const [dup409, setDup409] = useState<CheckView['duplicate']>(null);
  const [reasonErr, setReasonErr] = useState(false);
  // From a distribution: the chosen distribution, the identity confirmation, and one collection id per open form (the API's idempotency key).
  const [distId, setDistId] = useState('');
  const [identity, setIdentity] = useState(false);
  const [identityErr, setIdentityErr] = useState(false);
  const [distFailure, setDistFailure] = useState<string | null>(null);
  const collectionKey = useRef(newIdempotencyKey());

  // The currency follows the country once it is known; the person and collector follow the chosen person.
  useEffect(() => { if (country) setForm((f) => (f.amount ? f : { ...f, currency: local, eventDate: f.eventDate || today })); }, [country?.id]);
  useEffect(() => {
    setForm((f) => ({
      ...f, personId, collectedByPersonId: personId && members.some((m) => m.id === f.collectedByPersonId) ? f.collectedByPersonId : (head?.id ?? ''),
      programId: '', fund: forPerson?.determination?.status === 'eligible' && !forPerson.determination.expired ? 'zakat' : 'sadaqah',
    }));
    setDup409(null);
    // A different person or household is a different request body: a new Idempotency-Key, and no stale failure or proof file.
    key.current = newIdempotencyKey();
    proof.current = null;
    setFailure(null);
    setSaved(false);
    setDistId('');
    setIdentity(false);
    setIdentityErr(false);
    setDistFailure(null);
    collectionKey.current = newIdempotencyKey();
  }, [personId, household.data?.id]);

  const programList = (programs.data?.items ?? []).filter((p) => p.active && (p.countryIds?.includes(countryId) ?? true));
  const choices = mode === 'distribution' ? [] : mode === 'oneOff'
    ? programList.filter((p) => p.oneOff)
    : programList.filter((p) => !p.oneOff && (money.data?.enrolledProgramIds ?? []).includes(p.id));
  useEffect(() => { if (form.programId && !choices.some((p) => p.id === form.programId)) set('programId', ''); }, [mode, choices.map((p) => p.id).join()]);

  // ---- From a distribution: the distributions this household is on (one more call, made only in this mode)
  const dists = useQuery({
    queryKey: ['household-distributions', countryId, householdId],
    queryFn: () => api<HouseholdDistribution[]>(`/api/households/${encodeURIComponent(householdId)}/distributions`, { headers }),
    enabled: mode === 'distribution' && Boolean(householdId), retry: false, staleTime: 0, refetchOnMount: 'always',
  });
  const offered = personId ? distributionChoices({ id: personId }, dists.data ?? [], today) : [];
  const pickedDist = offered.find((d) => d.id === distId) ?? offered[0];
  useEffect(() => {
    // Another distribution is another request: a new collection id, and the identity is confirmed again.
    collectionKey.current = newIdempotencyKey();
    setIdentity(false);
    setIdentityErr(false);
    setDistFailure(null);
  }, [pickedDist?.id]);

  // ---- the save checks without saving (interactive, outside the screen-call budget)
  const checkParams = useMemo(() => {
    if (!form.personId || !form.programId || !form.type) return null;
    // The rate asked for is always the country's local currency: a USD entry shows its local equivalent at that rate.
    const p = new URLSearchParams({ personId: form.personId, programId: form.programId, type: form.type, fund: form.fund, fundingSource: 'pool', currency: local });
    if (form.method) p.set('method', form.method);
    if (/^\d{4}-\d{2}-\d{2}$/.test(form.eventDate)) p.set('eventDate', form.eventDate);
    return p.toString();
  }, [form.personId, form.programId, form.type, form.method, form.fund, local, form.eventDate]);
  const check = useQuery({
    queryKey: ['assistance-check', countryId, checkParams],
    queryFn: () => api<CheckView>(`/api/assistance-events/check?${checkParams}`, { headers }),
    enabled: Boolean(checkParams), retry: false, staleTime: 30_000,
  });
  const zakat = zakatOptionState(check.data);
  useEffect(() => { if (zakat.disabled && form.fund === 'zakat') set('fund', 'sadaqah'); }, [zakat.disabled, form.fund]);
  const duplicate = dup409 ?? check.data?.duplicate ?? null;

  const docTypes = useQuery({ queryKey: ['document-types'], queryFn: () => api<Page<DocType>>('/api/document-types'), enabled: Boolean(file), staleTime: 30 * 60_000, retry: false });

  // ---- validation shown after the first save attempt
  const errors: FormErrors = tried ? validateForm(form) : {};
  const missing = missingRequired(form);
  const errText = (e: Text | undefined) => (e ? t(e.key, e.vars) : undefined);
  const fieldLabel: Record<string, string> = {
    type: t('assistance.type'), typeOther: t('assistance.typeOther'), eventDate: t('assistance.date'), amount: t('assistance.amount'),
    method: t('assistance.method'), item: t('assistance.item'), quantity: t('assistance.quantity'),
  };

  const reset = () => {
    setForm((f) => ({ ...emptyForm(f.currency, f.eventDate), personId: f.personId, collectedByPersonId: f.collectedByPersonId, programId: f.programId, fund: f.fund }));
    setFile(null);
    if (fileRef.current) fileRef.current.value = '';
    proof.current = null;
    setTried(false);
    setDup409(null);
    setReasonErr(false);
    key.current = newIdempotencyKey();
  };

  const saveDistribution = async (another: boolean) => {
    setSaved(false);
    setDistFailure(null);
    if (!pickedDist || !form.collectedByPersonId) return;
    if (!identity) { setIdentityErr(true); return; }
    setIdentityErr(false);
    setBusy(true);
    try {
      await api(`/api/distributions/${pickedDist.id}/collections`, {
        method: 'POST', headers: { ...headers, 'Idempotency-Key': collectionKey.current },
        json: toCollectionBody({ id: collectionKey.current, recipientId: pickedDist.recipient.id, collectedByPersonId: form.collectedByPersonId }),
      });
      await qc.invalidateQueries({ queryKey: ['person-money', countryId, personId] });
      await qc.invalidateQueries({ queryKey: ['household-distributions', countryId, householdId] });
      await qc.invalidateQueries({ queryKey: ['household-assistance', countryId, householdId] });
      if (another) {
        collectionKey.current = newIdempotencyKey();
        setDistId('');
        setIdentity(false);
        setSaved(true);
      } else {
        navigate(`/beneficiaries/${encodeURIComponent(householdId)}?country=${encodeURIComponent(countryId)}`);
      }
    } catch (e) {
      setDistFailure(errorText(e, t));
    } finally {
      setBusy(false);
    }
  };

  const save = async (another: boolean) => {
    setTried(true);
    setSaved(false);
    setFailure(null);
    if (Object.keys(validateForm(form)).length > 0) return;
    if (duplicate && !(form.duplicateReason ?? '').trim()) { setReasonErr(true); return; }
    setReasonErr(false);
    setBusy(true);
    try {
      let proofDocumentId: string | undefined;
      if (file) {
        if (proof.current?.file === file) proofDocumentId = proof.current.id;
        else {
          const types = docTypes.data ?? (await qc.fetchQuery({ queryKey: ['document-types'], queryFn: () => api<Page<DocType>>('/api/document-types'), staleTime: 30 * 60_000 }));
          const type = types.items.find((d) => d.area === 'assistance' && d.active);
          if (!type) throw new ApiError(0, { error: 'no_proof_document_type' });
          proofDocumentId = await uploadDocument(countryId, form.personId, type.id, file);
          proof.current = { file, id: proofDocumentId };
        }
      }
      const body = toPayload({ ...form, ...(proofDocumentId ? { proofDocumentId } : {}), ...(duplicate ? {} : { duplicateReason: '' }) });
      await api('/api/assistance-events', { method: 'POST', headers: { ...headers, 'Idempotency-Key': key.current }, json: body });
      await qc.invalidateQueries({ queryKey: ['person-money', countryId, form.personId] });
      await qc.invalidateQueries({ queryKey: ['assistance-check'] });
      if (another) {
        reset();
        setSaved(true);
      } else {
        navigate(`/beneficiaries/${encodeURIComponent(householdId)}?country=${encodeURIComponent(countryId)}`);
      }
    } catch (e) {
      const b = e instanceof ApiError && e.body && typeof e.body === 'object' ? (e.body as { error?: string; previous?: CheckView['duplicate'] }) : {};
      if (b.error === 'possible_duplicate') setDup409(b.previous ?? { id: '', eventDate: form.eventDate, amount: '0', currency: form.currency, programId: form.programId, type: form.type || 'other' });
      if (isCountryLocked(e)) reportRefusal(e); // said once, by the shell notice
      setFailure(isCountryLocked(e) ? null : logErrorText(e, lang));
    } finally {
      setBusy(false);
    }
  };

  // ---- the USD equivalent row. The rate reads left to right inside Arabic text (isolated, as formatMoney does).
  const rateText = (per: string, currency: string) => (lang === 'ar' ? `\u20661 USD = ${per} ${currency}\u2069` : `1 USD = ${per} ${currency}`);
  const rate = check.data?.rate ?? null;
  // The mockup's two states: a local-currency entry shows the USD equivalent, a USD entry shows the local equivalent.
  const usdMode = form.currency === 'USD' && local !== 'USD';
  const eq = form.currency === 'USD'
    ? usdMode
      ? {
          label: t('assistance.localLabel', { rate: rateText(rate ? perUsd(rate.usdPerUnit) : '…', local) }),
          value: rate ? localEquivalent(form.amount, local, rate.usdPerUnit) : null,
        }
      : { label: t('assistance.usdAmount'), value: usdEquivalent(form.amount, 'USD', '1') }
    : rate
      ? { label: t('assistance.usdLabel', { rate: rateText(perUsd(rate.usdPerUnit), form.currency) }), value: usdEquivalent(form.amount, form.currency, rate.usdPerUnit) }
      : null;

  const programName = (id: string) => {
    const p = (programs.data?.items ?? []).find((x) => x.id === id);
    return p ? nameFor(p, lang) : '';
  };
  const typeLabel = (type: string, other?: string | null) => (type === 'other' && other ? other : t(`assistance.types.${type}`));
  const memberLabel = (m: Member) => {
    const name = nameOf(m, lang);
    const who = m.roleInHousehold === 'head' ? t('assistance.memberHead', { name }) : name;
    const d = m.determination;
    const status = !d ? 'none' : d.status === 'eligible' && !d.expired ? 'eligible' : d.status.startsWith('not_eligible') ? 'notEligible' : 'review';
    return t('assistance.memberOption', { name: who, status: t(`assistance.memberStatus.${status}`) });
  };
  const blocking = (check.data?.blocking ?? []).filter((b) => b !== 'person_household');
  const loadFailed = money.isError || household.isError || programs.isError;

  return (
    <section className="page la-page">
      <PageHeader eyebrow={t('assistance.eyebrow')} title={t('assistance.title')} />
      {personMissing && <Notice kind="error">{t('assistance.err.personInactive')}</Notice>}
      {loadFailed && <Notice kind="error">{t(money.error instanceof ApiError && money.error.status === 404 ? 'assistance.err.personNotFound' : 'assistance.err.load')}</Notice>}
      <div className="la-layout">
        <form className="la-form" noValidate aria-label={t('assistance.title')} onSubmit={(e) => { e.preventDefault(); void (mode === 'distribution' ? saveDistribution(false) : save(false)); }}>
          <section className="card la-card">
            <h2>{t('assistance.who')}</h2>
            {!household.data ? (
              <Search countryId={countryId} onPick={(row) => { setPickedHousehold(row.id); setPerson(''); }} />
            ) : (
              <>
                <div className="la-selected" data-testid="selected-household">
                  <div className="la-selected-text">
                    <span className="la-selected-name" dir="auto">{head ? nameOf(head, lang) : ''}</span>
                    <span className="la-selected-meta">
                      {household.data.refCode && <><Ltr>{household.data.refCode}</Ltr> · </>}
                      {country ? nameFor(country, lang) : ''} · {t('assistance.dependents', { count: Math.max(0, members.length - 1) })}
                    </span>
                  </div>
                  <button type="button" className="quiet" onClick={() => { setPickedHousehold(''); setPerson(''); qc.removeQueries({ queryKey: ['person-money', countryId] }); }}>{t('assistance.change')}</button>
                </div>
                <div className="la-pair">
                  <Field id="la-for" label={t('assistance.for')} required error={errText(errors.personId)}>
                    {(id, a) => (
                      <select id={id} {...a} value={personId} onChange={(e) => setPerson(e.target.value)}>
                        {members.map((m) => <option key={m.id} value={m.id}>{memberLabel(m)}</option>)}
                      </select>
                    )}
                  </Field>
                  <Field id="la-given" label={t('assistance.givenTo')} required error={errText(errors.collectedByPersonId)}>
                    {(id, a) => (
                      <select id={id} {...a} value={form.collectedByPersonId} onChange={(e) => set('collectedByPersonId', e.target.value)}>
                        {members.map((m) => <option key={m.id} value={m.id}>{m.roleInHousehold === 'head' ? t('assistance.memberHead', { name: nameOf(m, lang) }) : nameOf(m, lang)}</option>)}
                      </select>
                    )}
                  </Field>
                </div>
                <p className="la-note-warn">{t('assistance.givenToNote')}</p>
              </>
            )}
          </section>

          <section className="card la-card">
            <div className="segmented la-modes" role="group" aria-label={t('assistance.modeLabel')}>
              {(['oneOff', 'monthly', 'distribution'] as const).filter((m) => m !== 'distribution' || canDistributions).map((m) => (
                <button key={m} type="button" className="pill" aria-pressed={mode === m} onClick={() => setMode(m)}>{t(`assistance.mode.${m}`)}</button>
              ))}
            </div>
            <h2>{t(`assistance.${mode === 'oneOff' ? 'oneOffTitle' : mode === 'monthly' ? 'monthlyTitle' : 'dist.title'}`)}</h2>
            <p className="la-help">{t(`assistance.${mode === 'oneOff' ? 'oneOffHelp' : mode === 'monthly' ? 'monthlyHelp' : 'dist.help'}`)}</p>

            {mode === 'distribution' ? (
              <>
                {dists.isError && !isCountryLocked(dists.error) && <Notice kind="error">{apiErrorText(dists.error, t)}</Notice>}
                {!personId ? <p className="la-help">{t('assistance.pickPerson')}</p> : (
                  <FromDistribution
                    choices={offered} picked={pickedDist} onPick={setDistId} identity={identity} onIdentity={(v) => { setIdentity(v); if (v) setIdentityErr(false); }}
                    identityError={identityErr} loading={dists.isPending && !dists.isError} lang={lang}
                  />
                )}
              </>
            ) : (
            <>

            <fieldset className="la-programs" aria-invalid={errors.programId ? true : undefined} aria-describedby={errors.programId ? 'la-program-err' : undefined}>
              <legend>{t(mode === 'oneOff' ? 'assistance.programOneOff' : 'assistance.programMonthly')}<span className="required" aria-hidden="true" /></legend>
              {!personId ? <p className="la-help">{t('assistance.pickPerson')}</p> : choices.length === 0 ? (
                <p className="la-help">{t(mode === 'oneOff' ? 'assistance.noOneOffPrograms' : 'assistance.noEnrollments')}</p>
              ) : (
                <div className="la-program-grid">
                  {choices.map((p) => (
                    <label key={p.id} className="la-program">
                      <input type="radio" name="la-program" value={p.id} checked={form.programId === p.id} onChange={() => set('programId', p.id)} />
                      <span dir="auto">{nameFor(p, lang)}</span>
                    </label>
                  ))}
                </div>
              )}
              {mode === 'oneOff' && <span className="la-help la-small">{t('assistance.programOneOffNote')}</span>}
              {errors.programId && <span id="la-program-err" role="alert" className="field-error">{errText(errors.programId)}</span>}
            </fieldset>

            <div className="la-grid">
              <Field id="la-type" label={t('assistance.type')} required error={errText(errors.type)}>
                {(id, a) => (
                  <select id={id} {...a} value={form.type} onChange={(e) => set('type', e.target.value as LogForm['type'])}>
                    <option value="">{t('assistance.chooseOption')}</option>
                    {ASSISTANCE_TYPES.map((x) => <option key={x} value={x}>{t(`assistance.types.${x}`)}</option>)}
                  </select>
                )}
              </Field>
              {form.type === 'other' && (
                <Field id="la-type-other" label={t('assistance.typeOther')} required error={errText(errors.typeOther)}>
                  {(id, a) => <TextInput id={id} {...a} value={form.typeOther} onValueChange={(v) => set('typeOther', v)} />}
                </Field>
              )}
              <Field id="la-date" label={t('assistance.date')} required error={errText(errors.eventDate)}>
                {(id, a) => <input id={id} {...a} type="date" dir="ltr" max={today} value={form.eventDate} onChange={(e) => set('eventDate', e.target.value)} />}
              </Field>
              <Field id="la-amount" label={t('assistance.amount')} required error={errText(errors.amount)}>
                {(id, a) => <NumberInput id={id} {...a} placeholder={Money.fromMinor(50000n * (form.currency === 'JOD' ? 10n : 1n), form.currency).toString()} value={form.amount} onValueChange={(v) => set('amount', v)} />}
              </Field>
              <Field id="la-currency" label={t('assistance.currency')} required>
                {(id, a) => (
                  <select id={id} {...a} value={form.currency} onChange={(e) => set('currency', e.target.value as CurrencyCode)}>
                    <option value={local}>{local === 'USD' ? t('assistance.currencies.USD') : t('assistance.local', { name: t(`assistance.currencies.${local}`) })}</option>
                    {local !== 'USD' && countryForms(country?.code ?? '', country?.settings ?? {}).allowUsd && <option value="USD">{t('assistance.currencies.USD')}</option>}
                  </select>
                )}
              </Field>
              <div className="field">
                <label htmlFor="la-fund" className="label">{t('assistance.fund')}<span className="required" aria-hidden="true" /></label>
                <select id="la-fund" aria-required value={form.fund} aria-describedby={zakat.note ? 'la-fund-note' : undefined} onChange={(e) => set('fund', e.target.value as LogForm['fund'])}>
                  <option value="zakat" disabled={zakat.disabled}>{t('assistance.funds.zakat')}</option>
                  <option value="sadaqah">{t('assistance.funds.sadaqah')}</option>
                </select>
                {zakat.note && <span id="la-fund-note" role="note" className="la-fund-note">{t(zakat.note)}</span>}
                {check.data?.zakat === 'ok' && <span className="la-fund-ok">{t('assistance.zakat.eligible')}</span>}
              </div>
              <Field id="la-method" label={t('assistance.method')} required error={errText(errors.method)}>
                {(id, a) => (
                  <select id={id} {...a} value={form.method} onChange={(e) => set('method', e.target.value as LogForm['method'])}>
                    <option value="">{t('assistance.chooseOption')}</option>
                    {ASSISTANCE_METHODS.map((x) => <option key={x} value={x}>{t(`assistance.methods.${x}`)}</option>)}
                  </select>
                )}
              </Field>
              {form.method === 'in_kind' && (
                <>
                  <Field id="la-item" label={t('assistance.item')} required error={errText(errors.item)}>
                    {(id, a) => <TextInput id={id} {...a} value={form.item} onValueChange={(v) => set('item', v)} />}
                  </Field>
                  <Field id="la-quantity" label={t('assistance.quantity')} required error={errText(errors.quantity)}>
                    {(id, a) => <NumberInput id={id} {...a} inputMode="numeric" value={form.quantity} onValueChange={(v) => set('quantity', v)} />}
                  </Field>
                </>
              )}
              <Field id="la-reference" label={t('assistance.reference')}>
                {(id, a) => <TextInput id={id} {...a} placeholder={t('assistance.referencePlaceholder')} value={form.reference} onValueChange={(v) => set('reference', v)} />}
              </Field>
            </div>
            {form.method === 'in_kind' && <p className="la-help la-small">{t('assistance.inKindNote')}</p>}

            <div className="la-eq" data-testid="usd-equivalent">
              {eq ? (
                <><span>{eq.label}</span><span className="la-eq-value"><Ltr>{eq.value ? (usdMode ? `${local} ${eq.value}` : dollars(eq.value)) : '—'}</Ltr></span></>
              ) : check.data ? (
                <span>{t('assistance.noRate', { currency: form.currency })}</span>
              ) : (
                <><span>{t('assistance.usdLabel', { rate: rateText('…', form.currency) })}</span><span className="la-eq-value">—</span></>
              )}
            </div>
            {rate?.stale && <p className="la-note-warn" role="note">{t('assistance.staleRate')}</p>}
            {usdMode && check.data && !rate && <p className="la-note-warn" role="note">{t('assistance.noLocalRate', { currency: local })}</p>}
            {check.isError && (
              <p role="alert" className="la-msg" data-testid="check-failed">
                {t('assistance.err.checkFailed')} <button type="button" className="quiet" onClick={() => void check.refetch()}>{t('assistance.err.retry')}</button>
              </p>
            )}

            <Field id="la-notes" label={t('assistance.notes')}>
              {(id, a) => <><textarea id={id} {...a} rows={3} dir="auto" placeholder={t('assistance.notesPlaceholder')} value={form.notes} onChange={(e) => set('notes', e.target.value)} /><NoNames /></>}
            </Field>
            <Field id="la-proof" label={t('assistance.proof')}>
              {(id, a) => <input id={id} {...a} ref={fileRef} type="file" className="la-file" accept="image/jpeg,image/png,image/webp,application/pdf" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />}
            </Field>
            </>
            )}
          </section>

          {mode !== 'distribution' && duplicate && (
            <Field id="la-dup-reason" label={t('assistance.duplicateReason')} required error={reasonErr ? t('assistance.err.required') : undefined}>
              {(id, a) => (
                <>
                  <TextInput id={id} {...a} value={form.duplicateReason ?? ''} onValueChange={(v) => { set('duplicateReason', v); if (v.trim()) setReasonErr(false); }} />
                  <span className="la-help la-small">{t('assistance.duplicateReasonHelp')}</span>
                  <NoNames />
                </>
              )}
            </Field>
          )}

          <div className="la-actions">
            {mode !== 'distribution' && blocking.map((b) => <p key={b} role="alert" className="la-msg">{t(logErrorText(new ApiError(422, { error: b }), lang).key)}</p>)}
            {mode !== 'distribution' && tried && missing.length > 0 && <p role="alert" className="la-msg">{t('assistance.missing', { fields: missing.map((f) => fieldLabel[f]).join(lang === 'ar' ? '، ' : ', ') })}</p>}
            {mode !== 'distribution' && failure && <p role="alert" className="la-msg">{t(failure.key, failure.vars)}</p>}
            {mode === 'distribution' && distFailure && <p role="alert" className="la-msg" data-testid="collection-failed">{distFailure}</p>}
            {saved && <p role="status" className="la-saved">{t('assistance.saved')}</p>}
            <button type="button" className="la-btn" disabled={busy} onClick={() => void (mode === 'distribution' ? saveDistribution(true) : save(true))}>{t('assistance.saveAnother')}</button>
            <button type="submit" className={`primary la-btn${mode === 'distribution' ? (pickedDist ? '' : ' la-blocked') : missing.length > 0 ? ' la-blocked' : ''}`} disabled={busy}>{busy ? t('assistance.saving') : t('assistance.save')}</button>
          </div>
        </form>

        <aside className="la-aside" aria-label={t('assistance.lastEvents')}>
          <YearCard name={forPerson ? nameOf(forPerson, lang) : ''} money={money.data} lang={lang} />
          <section className="card la-recent">
            <h2>{t('assistance.lastEvents')}</h2>
            {!money.data ? <p className="la-help">{t('assistance.pickFirst')}</p> : money.data.recent.length === 0 ? <p className="la-help">{t('assistance.noEvents')}</p> : (
              <ul>
                {money.data.recent.map((r) => (
                  <li key={r.id} className={r.status === 'reversed' ? 'is-reversed' : undefined}>
                    <div className="la-recent-text">
                      <span className="la-recent-type">{typeLabel(r.type, r.typeOther)}{r.status === 'reversed' && <> <Badge tone="muted" compact>{t('assistance.reversed')}</Badge></>}</span>
                      <span className="la-recent-meta"><DateText>{formatDay(r.eventDate, lang)}</DateText> · <span dir="auto">{nameFor(r.program, lang)}</span></span>
                    </div>
                    <span className="la-recent-amount">
                      <Ltr>{Money.parse(r.amount, r.currency).toString()} {r.currency}{r.usdAmount && r.currency !== 'USD' ? ` (${t('assistance.approx', { usd: dollars(r.usdAmount) })})` : ''}</Ltr>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
          {duplicate && (
            <section className="la-dup" role="note" data-testid="duplicate-notice">
              <span className="la-dup-title">{t('assistance.duplicateTitle')}</span>
              <span className="la-dup-text">
                {t('assistance.duplicateNotice', {
                  type: typeLabel(duplicate.type), program: programName(duplicate.programId) || t('assistance.oneOffTitle'),
                  name: forPerson ? nameOf(forPerson, lang) : '', date: formatDay(duplicate.eventDate, lang),
                  amount: formatMoney(Money.parse(duplicate.amount, duplicate.currency), lang),
                })}
              </span>
            </section>
          )}
        </aside>
      </div>
    </section>
  );
}

/** The navy year card: this year's stored USD, the event count and the per-program split; pending-rate events apart. */
function YearCard({ name, money, lang }: { name: string; money: PersonMoney | undefined; lang: Lang }) {
  const { t } = useTranslation();
  const rows = money?.byProgram ?? [];
  const total = rows.reduce((s, r) => s.add(Money.parse(r.usd, 'USD')), Money.fromMinor(0n, 'USD')).toString();
  const events = rows.reduce((n, r) => n + r.events, 0);
  const pending = rows.reduce((n, r) => n + r.pendingRateCount, 0);
  return (
    <section className="la-year" data-testid="year-card">
      <span className="la-year-eyebrow">{name ? t('assistance.yearEyebrow', { name }) : t('assistance.yearEyebrowNone')}</span>
      <span className="la-year-figure"><Ltr>{dollars(total)}</Ltr></span>
      <span className="la-year-meta">
        {t('assistance.events', { count: events })}
        {rows.map((r) => <span key={r.program.id}> · <span dir="auto">{nameFor(r.program, lang)}</span> <Ltr>{dollars(r.usd)}</Ltr></span>)}
      </span>
      {pending > 0 && <span className="la-year-meta">{t('assistance.pendingRate', { count: pending })}</span>}
    </section>
  );
}

/** "Beneficiary" search (household search, Phase 2): name, ID or phone; a family is chosen from the matches. */
function Search({ countryId, onPick }: { countryId: string; onPick: (row: HouseholdRow) => void }) {
  const { t, i18n } = useTranslation();
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => {
    const id = setTimeout(() => setQ(text.trim()), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(id);
  }, [text]);
  const found = useQuery({
    queryKey: ['households', countryId, { q, limit: 10 }],
    queryFn: () => api<Page<HouseholdRow>>(`/api/households?${new URLSearchParams({ q, limit: '10' })}`, { headers: { 'x-country-id': countryId } }),
    enabled: q.length > 0, retry: false,
  });
  return (
    <>
      <div className="field">
        <label className="label" htmlFor="la-search">{t('assistance.beneficiary')}</label>
        <input id="la-search" type="search" dir="auto" placeholder={t('assistance.searchPlaceholder')} value={text} onChange={(e) => setText(e.target.value)} />
      </div>
      {q && found.isPending && <p className="la-help">{t('assistance.searching')}</p>}
      {found.isError && <Notice kind="error">{t('assistance.err.load')}</Notice>}
      {found.data && (found.data.items.length === 0 ? <p className="la-help">{t('assistance.noMatches')}</p> : (
        <ul className="la-results" aria-label={t('assistance.results')}>
          {found.data.items.map((r) => (
            <li key={r.id}>
              <div className="la-selected-text">
                <span className="la-selected-name" dir="auto">{nameOf(r.head, i18n.language)}</span>
                <span className="la-selected-meta">{r.refCode && <><Ltr>{r.refCode}</Ltr> · </>}{t('assistance.dependents', { count: r.dependents })}</span>
              </div>
              <button type="button" className="neutral compact" onClick={() => onPick(r)}>{t('assistance.choose')}</button>
            </li>
          ))}
        </ul>
      ))}
    </>
  );
}
