import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { AID_KINDS, FUND_RULES, Money, normalizeDigits, type AidKind, type CurrencyCode, type FundRule, type RecipientUnit } from '@bms/shared';
import { api } from '../../api/client';
import { apiErrorText, refusalText } from '../../api/error-text';
import { isCountryLocked } from '../../api/locked';
import { nameFor, useCountries, type Page } from '../../api/hooks';
import { useWorkspace } from '../../app/workspace';
import { WorkspaceGate } from '../../app/WorkspaceGate';
import { screenCountry } from '../../app/workspace-model';
import { formatDay, formatMoney, formatNumber, type Lang } from '../../i18n/format';
import { Field, Notice } from '../../ui/Field';
import { Chevron } from '../../ui/icons';
import { DateText } from '../../ui/Ltr';
import { PageHeader } from '../../ui/PageHeader';
import { NumberInput, TextInput } from '../../ui/inputs';
import { useMe } from '../auth/me';
import { EMPTY_LOCATION, locationBody, locationReady, mapNote, searchUrl, type LocationForm, type LocationRow } from '../locations/locations-model';
import {
  blockReason, EMPTY_FORM, fundNote, newIdempotencyKey, rowFundBadge, sortKinds, suggestTitle, toCreatePayload, toUpdatePayload, totalMinor, withProgram,
  type DistributionForm, type ProgramDefaults,
} from './distribution-model';
import { settingsIn, type ProgramRow } from '../programs/program-model';
import { FamilyPicker, type Listed, type Picked } from './FamilyPicker';
import '../locations/locations.css';
import './distributions.css';

interface ItemView { kind: AidKind; money: { amount: string; currency: CurrencyCode }; item: string | null }
interface PickedLocation { id: string; name: string; address: string; directions: string | null; mapUrl: string }
interface DistributionView {
  id: string; refCode: string; title: string; status: string; date: string; startTime: string | null; endTime: string | null; lateUntil: string | null;
  programId: string; programNameAr: string; programNameEn: string; locationId: string; unit: RecipientUnit; fundRule: FundRule; fundingSource: string;
  currency: CurrencyCode; recipientsTotal: number; disclaimerEn: string | null; disclaimerAr: string | null; items: ItemView[]; location: PickedLocation; staff?: Array<{ userId: string }>;
}
interface RecipientView { id: string; householdRef: string | null; name: string; size: number; status: string; fund: 'zakat' | 'sadaqah' | null }
interface StaffRow { id: string; name: string }
interface Refused { id: string; error: string; params?: Record<string, unknown> }
interface AddResult { added: number; refused: Refused[] }

const SEARCH_DEBOUNCE_MS = 300;
const hhmm = (s: string | null): string => (s ? s.slice(0, 5) : '');

/** Countries where the user can create and edit distributions. */
function useDistributionCountry() {
  const me = useMe().data;
  const allowed = (me?.countries ?? []).filter((c) => c.permissions.includes('distributions'));
  return screenCountry(useWorkspace().value, allowed);
}

/** New distribution (NewDistribution.dc.html). */
export function NewDistribution() {
  const { t } = useTranslation();
  const at = useDistributionCountry();
  if (at.kind !== 'ok') return <WorkspaceGate className="page dl-page" title={t('distributions.form.newTitle')} kind={at.kind} />;
  return <FormScreen key={at.country.countryId} countryId={at.country.countryId} canAddLocation={at.country.permissions.includes('locations')} />;
}

/** Edit distribution (EditDistribution.dc.html imports NewDistribution in edit mode). */
export function EditDistribution() {
  const { t } = useTranslation();
  const { id = '' } = useParams();
  const at = useDistributionCountry();
  if (at.kind !== 'ok') return <WorkspaceGate className="page dl-page" title={t('distributions.form.editTitle')} kind={at.kind} />;
  return <FormScreen key={`${at.country.countryId}:${id}`} countryId={at.country.countryId} id={id} canAddLocation={at.country.permissions.includes('locations')} />;
}

/** Loads what the form needs (new: programs; edit: the distribution and its families, the program is fixed) and shows the form once it is all here. */
function FormScreen({ countryId, id, canAddLocation }: { countryId: string; id?: string; canAddLocation: boolean }) {
  const { t, i18n } = useTranslation();
  const headers = { 'x-country-id': countryId };
  const countries = useCountries();
  const editing = id !== undefined;
  const programs = useQuery({ queryKey: ['programs'], queryFn: () => api<Page<ProgramRow>>('/api/programs?limit=200'), staleTime: 30 * 60_000, retry: false, enabled: !editing });
  const view = useQuery({ queryKey: ['distribution', id], queryFn: () => api<DistributionView>(`/api/distributions/${encodeURIComponent(id ?? '')}`, { headers }), enabled: editing, retry: false });
  const recipients = useQuery({
    queryKey: ['distribution-recipients', id], retry: false, enabled: editing,
    queryFn: () => api<Page<RecipientView>>(`/api/distributions/${encodeURIComponent(id ?? '')}/recipients?limit=200`, { headers }),
  });
  const failed = (editing ? view.error ?? recipients.error : null) ?? programs.error ?? countries.error;
  const ready = countries.data && (editing ? view.data && recipients.data : programs.data);
  if (failed) return <section className="page dl-page"><Link to="/distributions" className="back-link"><Chevron back />{t('distributions.form.back')}</Link>{!isCountryLocked(failed) && <Notice kind="error">{apiErrorText(failed, t)}</Notice>}</section>;
  if (!ready) return <section className="page dl-page"><p>{t('common.loading')}</p></section>;
  const country = countries.data?.items.find((c) => c.id === countryId);
  const local = (country?.currency ?? 'USD') as CurrencyCode;
  const programList = (programs.data?.items ?? []).filter((p) => p.active && (p.countryIds?.includes(countryId) ?? true));
  return (
    <FormBody
      countryId={countryId} id={id} localCurrency={local} programs={programList} view={view.data} listed={recipients.data?.items ?? []}
      canAddLocation={canAddLocation} eyebrowCountry={country ? nameFor(country, i18n.language) : ''}
    />
  );
}

function initialForm(view: DistributionView | undefined, local: CurrencyCode, defaults: { en: string; ar: string }): DistributionForm {
  if (!view) return { ...EMPTY_FORM(local), disclaimerEn: defaults.en, disclaimerAr: defaults.ar };
  const amounts: DistributionForm['amounts'] = {};
  for (const it of view.items) amounts[it.kind] = it.money.amount;
  return {
    programId: view.programId, title: view.title, titleTouched: true, kinds: sortKinds(view.items.map((i) => i.kind)), amounts,
    otherAid: view.items.find((i) => i.kind === 'other_aid')?.item ?? '', status: view.status === 'scheduled' || view.status === 'cancelled' ? view.status : 'pending',
    date: view.date, startTime: hhmm(view.startTime), endTime: hhmm(view.endTime), lateUntil: view.lateUntil ?? '', fundRule: view.fundRule,
    heldTrust: view.fundingSource === 'held_trust', staffIds: (view.staff ?? []).map((s) => s.userId), unit: view.unit, currency: view.currency, locationId: view.locationId,
    disclaimerEn: view.disclaimerEn ?? defaults.en, disclaimerAr: view.disclaimerAr ?? defaults.ar,
  };
}

function FormBody({ countryId, id, localCurrency, programs, view, listed, canAddLocation, eyebrowCountry }: {
  countryId: string; id: string | undefined; localCurrency: CurrencyCode; programs: ProgramRow[]; view: DistributionView | undefined; listed: RecipientView[];
  canAddLocation: boolean; eyebrowCountry: string;
}) {
  const { t, i18n } = useTranslation();
  const lang = (i18n.language === 'ar' ? 'ar' : 'en') as Lang;
  const navigate = useNavigate();
  const nav = useLocation();
  const qc = useQueryClient();
  const headers = { 'x-country-id': countryId };
  const editing = view !== undefined;
  const locked = view?.status === 'closed' || view?.status === 'cancelled';
  const itemsEditable = !editing || (view.status === 'pending' && view.recipientsTotal === 0);

  const currencies = [...new Set<CurrencyCode>([localCurrency, 'USD'])];
  const defaultsOf = (pid: string): ProgramDefaults | undefined => {
    const p = programs.find((x) => x.id === pid);
    return p && { ...(p.aidKind ? { aidKind: p.aidKind } : {}), ...(p.aidUnit ? { aidUnit: p.aidUnit } : {}), amount: settingsIn(p, countryId)?.amount ?? null };
  };
  const [form, setForm] = useState<DistributionForm>(() => {
    const start = initialForm(view, localCurrency, { en: t('distributions.form.defaultDisclaimerEn'), ar: t('distributions.form.defaultDisclaimerAr') });
    // "New distribution for this program" (By program) links here with the program chosen.
    const linked = new URLSearchParams(nav.search).get('program');
    return !view && programs.some((p) => p.id === linked) ? withProgram(start, linked!, defaultsOf(linked!), undefined, currencies) : start;
  });
  const [picked, setPicked] = useState<Picked[]>([]);
  const [removed, setRemoved] = useState<ReadonlySet<string>>(new Set());
  const [refused, setRefused] = useState<Refused[]>(() => (nav.state as { refused?: Refused[] } | null)?.refused ?? []);
  const [location, setLocation] = useState<PickedLocation | null>(view?.location ?? null);
  const set = <K extends keyof DistributionForm>(k: K, v: DistributionForm[K]) => setForm((f) => ({ ...f, [k]: v }));

  const chooseProgram = (pid: string) => {
    const next = withProgram(form, pid, defaultsOf(pid), defaultsOf(form.programId), currencies);
    if (next.unit !== form.unit) setPicked([]); // as the unit's own select: people and families are different lists
    setForm(next);
  };

  const program = programs.find((p) => p.id === form.programId);
  const programName = view ? nameFor({ nameAr: view.programNameAr, nameEn: view.programNameEn }, lang) : program ? nameFor(program, lang) : '';
  const title = form.titleTouched ? form.title : suggestTitle(programName, form.date, lang);
  const eff: DistributionForm = { ...form, title };

  const listedRows: Listed[] = listed.map((r) => ({ id: r.id, name: r.name, refCode: r.householdRef, size: r.size, status: r.status, fund: r.fund }));
  const families = picked.length + listedRows.filter((l) => !removed.has(l.id)).length;
  const ineligible = picked.filter((p) => { const b = rowFundBadge(p, form.fundRule); return b === 'blocked' || b === 'unconfirmed'; }).length;
  const block = blockReason(eff, families, ineligible);
  const sadaqahCount = picked.filter((p) => rowFundBadge(p, form.fundRule) === 'sadaqah').length + listedRows.filter((l) => !removed.has(l.id) && l.fund === 'sadaqah').length;
  const total = totalMinor(eff, families);
  const unitWord = form.unit === 'person' ? 'People' : 'Families';

  // One Idempotency-Key per create attempt: kept across retries of the same attempt, renewed after a success.
  const keys = useRef({ create: newIdempotencyKey(), add: newIdempotencyKey() });
  const inFlight = useRef(false);
  const created = useRef(false);
  const addRecipients = async (distributionId: string): Promise<Refused[]> => {
    if (picked.length === 0) return [];
    const r = await api<AddResult>(`/api/distributions/${distributionId}/recipients`, { headers: { ...headers, 'idempotency-key': keys.current.add }, json: { ids: picked.map((p) => p.id) } });
    return r.refused ?? [];
  };
  const save = useMutation({
    mutationFn: async () => {
      if (!editing) {
        const made = await api<{ id: string }>('/api/distributions', { headers: { ...headers, 'idempotency-key': keys.current.create }, json: toCreatePayload(eff) });
        created.current = true;
        return { id: made.id, refused: await addRecipients(made.id) };
      }
      await api(`/api/distributions/${id}`, { method: 'PATCH', headers, json: toUpdatePayload(eff, itemsEditable) });
      for (const rid of removed) await api(`/api/distributions/${id}/recipients/${rid}`, { method: 'DELETE', headers });
      return { id: id ?? '', refused: await addRecipients(id ?? '') };
    },
    onSuccess: async (r) => {
      keys.current = { create: newIdempotencyKey(), add: newIdempotencyKey() };
      created.current = false;
      await qc.invalidateQueries({ queryKey: ['distributions', countryId] });
      await qc.invalidateQueries({ queryKey: ['distribution', r.id] });
      await qc.invalidateQueries({ queryKey: ['distribution-recipients', r.id] });
      if (r.refused.length === 0) { navigate(`/distributions/${r.id}`); return; }
      // Some families were not added: stay on the edit page and say who and why.
      setPicked([]); setRemoved(new Set()); setRefused(r.refused);
      if (!editing) navigate(`/distributions/${r.id}/edit`, { replace: true, state: { refused: r.refused } });
    },
    onSettled: () => { inFlight.current = false; },
  });
  const submit = () => {
    if (block || locked || inFlight.current) return;
    inFlight.current = true;
    setRefused([]);
    save.mutate();
  };

  const lockedNote = view?.status === 'closed' ? refusalText('distribution_closed', { needsPermission: 'approve_overrides' }, t)
    : view?.status === 'cancelled' ? refusalText('distribution_cancelled', {}, t) : null;
  const kindLabel = (k: AidKind) => t(`distributions.kinds.${k}`);
  const toggleKind = (k: AidKind) => setForm((f) => {
    const next = f.kinds.includes(k) ? f.kinds.filter((x) => x !== k) : [...f.kinds, k];
    return next.length ? { ...f, kinds: sortKinds(next) } : f;
  });
  const blockVars = block ? {
    ...block.vars,
    ...(block.key === 'noFamilies' ? { status: t(`distributions.list.status.${block.vars.status}`) } : {}),
    ...(block.key === 'noAmount' ? { kind: kindLabel(block.vars.kind as AidKind) } : {}),
  } : {};
  const amountLine = form.kinds.map((k) => {
    const a = normalizeDigits((form.amounts[k] ?? '').trim());
    return a ? `${form.kinds.length > 1 ? `${kindLabel(k)} ` : ''}${a} ${form.currency}` : '—';
  }).join(' + ');
  const split = form.fundRule === 'zakat_and_sadaqah' ? ` ${t('distributions.form.servedSplit', { zakat: formatNumber(families - sadaqahCount, lang), sadaqah: formatNumber(sadaqahCount, lang) })}` : '';
  const summary: Array<[string, string]> = [
    ['title', title || '—'],
    ['program', programName || t('distributions.form.notChosen')],
    ['fund', t(`distributions.form.fundOption.${form.fundRule}`)],
    ['type', form.kinds.map(kindLabel).join(' + ')],
    ['amount', amountLine],
    [`served${unitWord}`, `${formatNumber(families, lang)}${split}`],
    ['total', total === null ? '—' : formatMoney(Money.fromMinor(total, form.currency), lang)],
    ['location', location?.name ?? '—'],
    ['late', form.lateUntil ? formatDay(form.lateUntil, lang) : t('distributions.form.notAllowed')],
    ['status', t(`distributions.list.status.${form.status}`)],
  ];

  return (
    <section className="page dl-page">
      <Link to={editing ? `/distributions/${id}` : '/distributions'} className="back-link"><Chevron back />{t(editing ? 'distributions.form.backToDistribution' : 'distributions.form.back')}</Link>
      <PageHeader
        eyebrow={t('distributions.form.eyebrow', { country: eyebrowCountry })}
        title={t(editing ? 'distributions.form.editTitle' : 'distributions.form.newTitle')}
      />
      <p className="dl-intro">{editing ? t('distributions.form.editIntro', { status: t(`distributions.list.status.${view.status}`) }) : t('distributions.form.newIntro')}</p>
      {lockedNote && <Notice kind="error">{lockedNote}</Notice>}
      {refused.length > 0 && (
        <div role="alert" className="notice error dl-refused">
          <strong>{t('distributions.form.refusedTitle')}</strong>
          <ul>{refused.map((r) => <li key={`${r.id}:${r.error}`}>{refusalText(r.error, r.params, t)}</li>)}</ul>
        </div>
      )}
      <fieldset className="dl-fieldset" disabled={locked}>
        <form className="dl-layout" noValidate onSubmit={(e) => { e.preventDefault(); submit(); }}>
          <div className="dl-main">
            <section className="card dl-section" aria-labelledby="dl-h-program">
              <h2 id="dl-h-program">{t('distributions.form.s1')}</h2>
              {editing ? (
                <div className="field">
                  <span className="label">{t('distributions.form.program')}</span>
                  <span className="dl-fixed" dir="auto">{programName}</span>
                  <span className="dl-hint">{t('distributions.form.fixedNote')}</span>
                </div>
              ) : (
                <Field id="dl-program" label={t('distributions.form.programRequired')} required>
                  {(fid, a) => (
                    <select id={fid} {...a} value={form.programId} onChange={(e) => chooseProgram(e.target.value)}>
                      <option value="">{t('distributions.form.chooseProgram')}</option>
                      {programs.map((p) => <option key={p.id} value={p.id}>{nameFor(p, lang)}</option>)}
                    </select>
                  )}
                </Field>
              )}
            </section>

            <section className="card dl-section" aria-labelledby="dl-h-details">
              <h2 id="dl-h-details">{t('distributions.form.s2')}</h2>
              <Field id="dl-title" label={t('distributions.form.titleLabel')} required>
                {(fid, a) => <TextInput id={fid} {...a} value={title} onValueChange={(v) => setForm((f) => ({ ...f, title: v, titleTouched: true }))} placeholder={t('distributions.form.titlePlaceholder')} />}
              </Field>
              <span className="dl-hint">{t('distributions.form.titleHelp')}</span>

              <div className="field">
                <span className="label" id="dl-type-label">{t('distributions.form.typeLabel')}<span className="required" aria-hidden="true" /> <span className="dl-hint">{t('distributions.form.typeHelp')}</span></span>
                <div role="group" aria-labelledby="dl-type-label" className="dl-pills">
                  {AID_KINDS.map((k) => (
                    <button key={k} type="button" className="pill" aria-pressed={form.kinds.includes(k)} disabled={!itemsEditable} onClick={() => toggleKind(k)}>{kindLabel(k)}</button>
                  ))}
                </div>
                <span className="dl-hint">{t('distributions.form.typeNote', { kinds: form.kinds.map((k) => t(`distributions.received.${k}`)).join(' · ') })}</span>
                {!itemsEditable && <span className="dl-hint">{t('distributions.form.itemsFixed')}</span>}
              </div>

              <div className="grid dl-grid">
                <Field id="dl-status" label={t('distributions.form.status')}>
                  {(fid) => (
                    <select id={fid} value={form.status} onChange={(e) => set('status', e.target.value as DistributionForm['status'])}>
                      <option value="pending">{t('distributions.list.status.pending')}</option>
                      <option value="scheduled">{t('distributions.list.status.scheduled')}</option>
                      {editing && <option value="cancelled">{t('distributions.list.status.cancelled')}</option>}
                    </select>
                  )}
                </Field>
                <Field id="dl-date" label={t('distributions.form.date')} required>{(fid, a) => <input id={fid} {...a} type="date" value={form.date} onChange={(e) => set('date', e.target.value)} />}</Field>
                <Field id="dl-start" label={t('distributions.form.startTime')}>{(fid) => <input id={fid} type="time" dir="ltr" value={form.startTime} onChange={(e) => set('startTime', e.target.value)} />}</Field>
                <Field id="dl-end" label={t('distributions.form.endTime')}>{(fid) => <input id={fid} type="time" dir="ltr" value={form.endTime} onChange={(e) => set('endTime', e.target.value)} />}</Field>
                <Field id="dl-late" label={t('distributions.form.lateUntil')}>{(fid) => <input id={fid} type="date" value={form.lateUntil} onChange={(e) => set('lateUntil', e.target.value)} />}</Field>
                {editing ? (
                  <div className="field">
                    <span className="label">{t('distributions.form.fund')}</span>
                    <span className="dl-fixed">{t(`distributions.form.fundOption.${form.fundRule}`)}</span>
                  </div>
                ) : (
                  <Field id="dl-fund" label={t('distributions.form.fund')}>
                    {(fid) => (
                      <select id={fid} value={form.fundRule} onChange={(e) => setForm((f) => ({ ...f, fundRule: e.target.value as FundRule, heldTrust: e.target.value === 'zakat_only' ? f.heldTrust : false }))}>
                        {FUND_RULES.map((r) => <option key={r} value={r}>{t(`distributions.form.fundOption.${r}`)}</option>)}
                      </select>
                    )}
                  </Field>
                )}
              </div>
              <div className="grid dl-grid">
                {editing ? (
                  <div className="field">
                    <span className="label">{t('distributions.form.unit')}</span>
                    <span className="dl-fixed">{t(`distributions.form.unitOption.${form.unit}`)}</span>
                  </div>
                ) : (
                  <Field id="dl-unit" label={t('distributions.form.unit')}>
                    {(fid) => (
                      <select id={fid} value={form.unit} onChange={(e) => { setPicked([]); set('unit', e.target.value as RecipientUnit); }}>
                        <option value="household">{t('distributions.form.unitOption.household')}</option>
                        <option value="person">{t('distributions.form.unitOption.person')}</option>
                      </select>
                    )}
                  </Field>
                )}
              </div>
              <span className="dl-hint">{t('distributions.form.unitHelp')}</span>
              {editing && <span className="dl-hint">{t('distributions.form.clearNote')}</span>}
              <span className="dl-hint">{t('distributions.form.statusHelp')}</span>
              <span className="dl-hint">{t(fundNote(form.fundRule, form.unit))}</span>
              {!editing && form.fundRule === 'zakat_only' && (
                <label className="dl-check">
                  <input type="checkbox" checked={form.heldTrust} onChange={(e) => set('heldTrust', e.target.checked)} />
                  <span>{t('distributions.form.heldTrust')}<span className="dl-hint"> {t('distributions.form.heldTrustHelp')}</span></span>
                </label>
              )}

              {form.heldTrust && form.fundRule === 'zakat_only' && <StaffPicker countryId={countryId} chosen={form.staffIds} onChange={(ids) => set('staffIds', ids)} />}

              <LocationPicker countryId={countryId} chosen={location} canAdd={canAddLocation} onPick={(l) => { setLocation(l); set('locationId', l.id); }} />

              <div className="dl-amounts">
                <div className="dl-amounts-head">
                  <span className="label">{t(form.unit === 'person' ? 'distributions.form.amountPerPerson' : 'distributions.form.amountPerFamily')}</span>
                  {currencies.length > 1 && !editing && (
                    <div role="radiogroup" aria-label={t('distributions.form.currency')} className="segmented">
                      {currencies.map((c) => (
                        <button key={c} type="button" role="radio" aria-checked={form.currency === c} aria-pressed={form.currency === c} className="pill" onClick={() => set('currency', c)}>
                          {c === localCurrency && c !== 'USD' ? t('distributions.form.currencyLocal', { code: c }) : c}
                        </button>
                      ))}
                    </div>
                  )}
                  {editing && <span className="dl-fixed">{form.currency}</span>}
                </div>
                {form.kinds.map((k) => (
                  <div key={k} className="grid dl-grid" role="group" aria-label={kindLabel(k)}>
                    <Field id={`dl-amount-${k}`} label={form.kinds.length > 1 ? t('distributions.form.amountFor', { kind: kindLabel(k) }) : t('distributions.form.amount')} required>
                      {(fid, a) => <NumberInput id={fid} {...a} disabled={!itemsEditable} value={form.amounts[k] ?? ''} onValueChange={(v) => setForm((f) => ({ ...f, amounts: { ...f.amounts, [k]: v } }))} placeholder={form.currency} />}
                    </Field>
                    {k === 'other_aid' && (
                      <Field id="dl-other" label={t('distributions.form.otherAid')} required>
                        {(fid, a) => <TextInput id={fid} {...a} disabled={!itemsEditable} value={form.otherAid} onValueChange={(v) => set('otherAid', v)} />}
                      </Field>
                    )}
                  </div>
                ))}
                <span className="dl-hint">{t('distributions.form.amountNote', { currency: form.currency })}</span>
              </div>
            </section>

            <FamilyPicker
              countryId={countryId} rule={form.fundRule} picked={picked} listed={listedRows} removed={removed} canAdd={form.unit === 'household' && !locked}
              onAdd={(p) => setPicked((a) => [...a, p])} onRemove={(rid) => setPicked((a) => a.filter((p) => p.id !== rid))}
              onToggleListed={(rid) => setRemoved((s) => { const n = new Set(s); if (n.has(rid)) n.delete(rid); else n.add(rid); return n; })} onClear={() => setPicked([])}
            />

            <section className="card dl-section" aria-labelledby="dl-h-disclaimer">
              <div className="dl-section-head dl-col">
                <h2 id="dl-h-disclaimer">{t('distributions.form.s4')}</h2>
                <span className="dl-hint">{t('distributions.form.s4Help')}</span>
              </div>
              <Field id="dl-disc-en" label={t('distributions.form.english')} required>{(fid, a) => <textarea id={fid} {...a} dir="ltr" rows={3} value={form.disclaimerEn} onChange={(e) => set('disclaimerEn', e.target.value)} />}</Field>
              <Field id="dl-disc-ar" label={t('distributions.form.arabic')} required>{(fid, a) => <textarea id={fid} {...a} dir="rtl" lang="ar" className="dl-ar-text" rows={3} value={form.disclaimerAr} onChange={(e) => set('disclaimerAr', e.target.value)} />}</Field>
            </section>
          </div>

          <aside className="dl-aside">
            <section className="dl-summary" aria-labelledby="dl-h-summary">
              <span id="dl-h-summary" className="dl-summary-eyebrow">{t('distributions.form.summary')}</span>
              {summary.map(([k, v]) => (
                <div key={k} className="dl-sum-row">
                  <span>{t(`distributions.form.sum.${k}`)}</span>
                  {k === 'late' && form.lateUntil ? <strong><DateText>{v}</DateText></strong> : <strong dir="auto">{v}</strong>}
                </div>
              ))}
              {block && <span role="alert" className="dl-blocked">{t(`distributions.form.block.${block.key}`, blockVars)}</span>}
              {save.isError && !isCountryLocked(save.error) && <span role="alert" className="dl-blocked">{created.current ? `${t('distributions.form.createdButFamilies')} ` : ''}{apiErrorText(save.error, t)}</span>}
              <button type="submit" className="dl-create" disabled={Boolean(block) || save.isPending}>{t(editing ? 'distributions.form.saveChanges' : 'distributions.form.create')}</button>
            </section>
            <section className="card dl-after">
              <span className="dl-after-title">{t('distributions.form.afterTitle')}</span>
              <span>{t('distributions.form.afterBody')}</span>
            </section>
          </aside>
        </form>
      </fieldset>
    </section>
  );
}

/** Location (mockup): the chosen place as a card with Change, a search over saved locations, and an inline "Add a new location". */
function LocationPicker({ countryId, chosen, canAdd, onPick }: { countryId: string; chosen: PickedLocation | null; canAdd: boolean; onPick: (l: PickedLocation) => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const headers = { 'x-country-id': countryId };
  const [mode, setMode] = useState<'show' | 'pick' | 'new'>(chosen ? 'show' : 'pick');
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  const [nl, setNl] = useState<LocationForm>(EMPTY_LOCATION);
  useEffect(() => {
    const id = setTimeout(() => setQ(text.trim()), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(id);
  }, [text]);
  const list = useQuery({
    queryKey: ['locations', countryId, q], enabled: mode === 'pick', retry: false,
    queryFn: () => api<Page<LocationRow>>(`/api/locations?${new URLSearchParams({ limit: '200', ...(q ? { q } : {}) })}`, { headers }),
  });
  const choices = (list.data?.items ?? []).filter((l) => l.active);
  const create = useMutation({
    mutationFn: () => api<LocationRow>('/api/locations', { headers, json: locationBody(nl) }),
    onSuccess: async (l) => { onPick(l); setMode('show'); setNl(EMPTY_LOCATION); await qc.invalidateQueries({ queryKey: ['locations', countryId] }); },
  });
  const note = mapNote(nl.mapUrl);
  const setF = (k: keyof LocationForm) => (v: string) => setNl((f) => ({ ...f, [k]: v }));
  const preview = chosen
    ? t('distributions.form.msgPreview', { name: chosen.name, address: chosen.address, directions: chosen.directions ? ` (${chosen.directions})` : '', map: chosen.mapUrl })
    : t('distributions.form.msgPreviewNone');
  return (
    <div className="dl-loc">
      <span className="dl-loc-head">
        <span className="label" id="dl-loc-label">{t('distributions.form.location')}<span className="required" aria-hidden="true" /> <span className="dl-hint">{t('distributions.form.locationHelp')}</span></span>
        <Link to="/locations" className="dl-link">{t('distributions.form.manageLocations')}<Chevron /></Link>
      </span>
      {mode === 'show' && chosen && (
        <div className="dl-loc-card" role="group" aria-labelledby="dl-loc-label">
          <span className="dl-loc-place">
            <svg className="icon dl-pin" aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2a7 7 0 0 0-7 7c0 5.2 7 13 7 13s7-7.8 7-13a7 7 0 0 0-7-7zm0 9.5A2.5 2.5 0 1 1 12 6.5a2.5 2.5 0 0 1 0 5z" /></svg>
            <span className="dl-loc-text">
              <strong dir="auto">{chosen.name}</strong>
              <span dir="auto">{chosen.address}</span>
              {chosen.directions && <span className="dl-hint" dir="auto">{chosen.directions}</span>}
              <a href={chosen.mapUrl} target="_blank" rel="noopener noreferrer" className="dl-link">{t('distributions.form.openMap')}</a>
            </span>
          </span>
          <button type="button" className="neutral compact" onClick={() => { setText(''); setMode('pick'); }}>{t('distributions.form.change')}</button>
        </div>
      )}
      {mode === 'pick' && (
        <>
          <input type="search" aria-label={t('distributions.form.searchLocations')} placeholder={t('distributions.form.searchLocationsPlaceholder')} value={text} onChange={(e) => setText(e.target.value)} />
          {list.isError && !isCountryLocked(list.error) && <Notice kind="error">{apiErrorText(list.error, t)}</Notice>}
          <div className="dl-list">
            {list.isPending && <p className="dl-empty">{t('common.loading')}</p>}
            {choices.map((l) => (
              <button key={l.id} type="button" className="dl-loc-option" onClick={() => { onPick(l); setMode('show'); }}>
                <strong dir="auto">{l.name}</strong><span dir="auto">{l.address}</span>
              </button>
            ))}
            {list.data && choices.length === 0 && <p className="dl-empty">{t('distributions.form.noLocations')}</p>}
            {canAdd && <button type="button" className="dl-loc-option add" onClick={() => { setNl(EMPTY_LOCATION); create.reset(); setMode('new'); }}>{t('distributions.form.addLocation')}</button>}
          </div>
        </>
      )}
      {mode === 'new' && (
        <div className="dl-newloc">
          <Field id="dl-nl-name" label={t('locations.name')} required>{(fid, a) => <TextInput id={fid} {...a} value={nl.name} onValueChange={setF('name')} placeholder={t('locations.namePlaceholder')} />}</Field>
          <Field id="dl-nl-address" label={t('locations.address')} required>{(fid, a) => <TextInput id={fid} {...a} value={nl.address} onValueChange={setF('address')} />}</Field>
          <div className="lc-steps">
            <span>{t('locations.steps')}</span>
            <a className="lc-link-primary" href={searchUrl(nl, '')} target="_blank" rel="noopener noreferrer">{t('locations.searchMaps')}</a>
          </div>
          <div className="field">
            <label htmlFor="dl-nl-map" className="label">{t('locations.mapLink')}<span className="required" aria-hidden="true" /></label>
            <input id="dl-nl-map" type="url" dir="ltr" aria-required="true" aria-invalid={note === 'bad' ? true : undefined} aria-describedby="dl-nl-map-note" value={nl.mapUrl} onChange={(e) => setF('mapUrl')(e.target.value)} placeholder={t('locations.mapPlaceholder')} />
            <span id="dl-nl-map-note" className="dl-hint">{t(note === 'empty' ? 'locations.mapNoteEmpty' : note === 'ok' ? 'locations.mapNoteOk' : 'locations.mapNoteBad')}</span>
          </div>
          <Field id="dl-nl-dir" label={t('locations.directions')}>{(fid) => <TextInput id={fid} value={nl.directions} onValueChange={setF('directions')} />}</Field>
          <div className="dl-actions">
            <button type="button" className="primary" disabled={!locationReady(nl) || create.isPending} onClick={() => create.mutate()}>{t('distributions.form.saveLocation')}</button>
            <button type="button" className="neutral" onClick={() => setMode(chosen ? 'show' : 'pick')}>{t('common.cancel')}</button>
          </div>
          {create.isError && !isCountryLocked(create.error) && <Notice kind="error">{apiErrorText(create.error, t)}</Notice>}
        </div>
      )}
      <div className="dl-preview"><span className="label">{t('distributions.form.messagePreview')}</span><span dir="auto">{preview}</span></div>
    </div>
  );
}

/** Held-trust only: who may record collections. The country's staff who hold `distributions`; at least one is needed. */
function StaffPicker({ countryId, chosen, onChange }: { countryId: string; chosen: string[]; onChange: (ids: string[]) => void }) {
  const { t } = useTranslation();
  const staff = useQuery({ queryKey: ['distribution-staff', countryId], retry: false, queryFn: () => api<StaffRow[]>('/api/distributions/staff', { headers: { 'x-country-id': countryId } }) });
  const toggle = (id: string) => onChange(chosen.includes(id) ? chosen.filter((x) => x !== id) : [...chosen, id]);
  return (
    <fieldset className="pill-group dl-staff" aria-describedby="dl-staff-help">
      <legend>{t('distributions.form.staff')}<span className="required" aria-hidden="true" /></legend>
      <span id="dl-staff-help" className="dl-hint">{t('distributions.form.staffHelp')}</span>
      {staff.isPending && <p className="dl-hint">{t('common.loading')}</p>}
      {staff.isError && !isCountryLocked(staff.error) && <Notice kind="error">{apiErrorText(staff.error, t)}</Notice>}
      <div className="pill-choices">
        {(staff.data ?? []).map((s) => (
          <label key={s.id} className="pill-choice"><input type="checkbox" checked={chosen.includes(s.id)} onChange={() => toggle(s.id)} /><span dir="auto">{s.name}</span></label>
        ))}
      </div>
    </fieldset>
  );
}
