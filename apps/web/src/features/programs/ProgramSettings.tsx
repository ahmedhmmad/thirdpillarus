import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router-dom';
import {
  AID_KINDS, HOUSEHOLD_FIELDS, LABEL_COLOURS, PROGRAM_CATEGORIES, PROGRAM_STATUSES, nextRunDay, type AidKind, type AllProgramRules, type Condition, type CurrencyCode, type ProgramCategory,
  type ProgramCountrySettingsView, type ProgramStatus, type RuleTestResult, type Tag,
} from '@bms/shared';
import { api, ApiError } from '../../api/client';
import { apiErrorText } from '../../api/error-text';
import { nameFor, useCountries, useList } from '../../api/hooks';
import { useWorkspace } from '../../app/workspace';
import { WorkspaceGate } from '../../app/WorkspaceGate';
import { formatNumber, type Lang } from '../../i18n/format';
import { EmptyState } from '../../ui/EmptyState';
import { Field, Notice } from '../../ui/Field';
import { PageHeader } from '../../ui/PageHeader';
import { PillGroup } from '../../ui/PillGroup';
import { ProgramTag } from '../../ui/ProgramTag';
import { TextInput } from '../../ui/inputs';
import { countriesWith, hasPermission, useMe } from '../auth/me';
import { permissionMissing } from '../auth/RequirePermission';
import { FamilySelect } from '../tags/Subject';
import { RuleEditor } from '../tags/RuleEditor';
import { toRules } from '../tags/rules-model';
import { ScheduleCard, type LocationChoice } from './ScheduleCard';
import { amountText, codeFrom, monthName, programError, ruleNames, ruleValue, statusOf, type PartnerRef, type ProgramRow, type RuleNames } from './program-model';
import { amountOf, changedParts, countryBody, draftFrom, optionsOf, settingsProblem, sharedBody, type SettingsDraft, type SettingsPart } from './settings-model';
import '../tags/tags.css';
import './programs.css';

const MONTHS = Array.from({ length: 12 }, (_, i) => i + 1);

/** Program settings (EligibilityRules.dc.html): a country, a program, and everything about how it runs. Only the countries where the person holds `programs`. */
export function ProgramSettings() {
  const { t, i18n } = useTranslation();
  const lang = (i18n.language === 'ar' ? 'ar' : 'en') as Lang;
  const me = useMe().data;
  const qc = useQueryClient();
  const ws = useWorkspace().value;
  const [sp, setSp] = useSearchParams();
  const allowed = countriesWith(me, 'programs').filter((c) => ws === 'all' || c.countryId === ws);
  const country = allowed.find((c) => c.countryId === sp.get('in')) ?? allowed[0];
  const countryId = country?.countryId ?? '';
  const countries = useCountries();
  const row = countries.data?.items.find((c) => c.id === countryId);
  const countryName = row ? nameFor(row, lang) : country?.code ?? '';

  const programs = useList<ProgramRow>('programs', '/api/programs');
  const all = programs.data?.items ?? [];
  const offered = all.filter((p) => p.countryIds?.includes(countryId));
  const elsewhere = all.filter((p) => !p.countryIds?.includes(countryId));
  const program = offered.find((p) => p.id === sp.get('program')) ?? offered[0];
  const adding = sp.get('new') === '1';
  const [offer, setOffer] = useState('');
  const [done, setDone] = useState<{ id: string; key: string } | null>(null);
  /** Set by the form while it has changes, so moving to another program asks first. */
  const [unsaved, setUnsaved] = useState(false);

  const go = (next: { in?: string; program?: string; new?: string }) => {
    if (unsaved && !window.confirm(t('programs.settings.leave', { name: program ? nameFor(program, lang) : '' }))) return;
    setUnsaved(false);
    setSp({ in: countryId, ...next }, { replace: true });
  };
  const open = async (id: string, key: string) => {
    await qc.invalidateQueries({ queryKey: ['programs'] });
    await qc.invalidateQueries({ queryKey: ['program-rules'] });
    await qc.invalidateQueries({ queryKey: ['partners'] });
    setDone({ id, key });
    setUnsaved(false);
    setSp({ in: countryId, program: id }, { replace: true });
  };
  const attach = useMutation({
    mutationFn: (id: string) => api(`/api/programs/${id}/countries`, { json: { countryId } }),
    onSuccess: async (_r, id) => { setOffer(''); await qc.invalidateQueries({ queryKey: ['programs'] }); setSp({ in: countryId, program: id }, { replace: true }); },
  });

  if (me && !country) return <WorkspaceGate className="page" title={t('programs.settings.title')} kind="forbidden" forbidden={permissionMissing(t, 'programs')} />;
  return (
    <section className="page">
      <PageHeader eyebrow={t('programs.settings.eyebrow')} title={t('programs.settings.title')} subtitle={t('programs.settings.intro')} />
      <div className="ps-country">
        {allowed.length > 1 && (
          <div role="group" aria-label={t('common.country')} className="pg-pills">
            {allowed.map((c) => {
              const r = countries.data?.items.find((x) => x.id === c.countryId);
              return <button key={c.countryId} type="button" className="pill" aria-pressed={c.countryId === countryId} onClick={() => { if (c.countryId !== countryId) go({ in: c.countryId, ...(program ? { program: program.id } : {}) }); }}>{r ? nameFor(r, lang) : c.code}</button>;
            })}
          </div>
        )}
        <span className="ps-hint">{t('programs.settings.countryNote', { country: countryName })}</span>
      </div>
      {programs.isPending || countries.isPending ? <p>{t('common.loading')}</p> : (programs.isError && !programs.data) || (countries.isError && !countries.data) ? <Notice kind="error">{t('programs.settings.loadFailed')}</Notice> : (
        <>
          <div className="ps-pick">
            <Field id="ps-program" label={t('programs.settings.program')}>{(id) => (
              <select id={id} value={program?.id ?? ''} disabled={offered.length === 0} onChange={(e) => go({ program: e.target.value })}>
                {offered.map((p) => <option key={p.id} value={p.id}>{nameFor(p, lang)}{statusOf(p) === 'active' ? '' : ` (${t(`programs.statuses.${statusOf(p)}`)})`}</option>)}
              </select>
            )}</Field>
            <button type="button" className="primary" aria-expanded={adding} onClick={() => go(adding ? { ...(program ? { program: program.id } : {}) } : { ...(program ? { program: program.id } : {}), new: '1' })}><span aria-hidden="true">＋ </span>{t('programs.new')}</button>
          </div>
          {elsewhere.length > 0 && (
            <div className="ps-offer">
              <Field id="ps-offer" label={t('programs.settings.offer')}>{(id) => (
                <select id={id} value={offer} onChange={(e) => setOffer(e.target.value)}>
                  <option value="">{t('programs.settings.offerChoose')}</option>
                  {elsewhere.map((p) => <option key={p.id} value={p.id}>{nameFor(p, lang)}</option>)}
                </select>
              )}</Field>
              <button type="button" className="neutral" disabled={!offer || attach.isPending || unsaved} onClick={() => attach.mutate(offer)}>{t('programs.settings.offerButton', { country: countryName })}</button>
            </div>
          )}
          {attach.isError && <Notice kind="error">{t(programError(attach.error, 'attach').key, programError(attach.error, 'attach').vars)}</Notice>}
          {adding && <NewProgram countryId={countryId} countryName={countryName} onCreated={(id) => void open(id, 'created')} />}
          {done && done.id === program?.id && <Notice kind="ok">{t(`programs.settings.${done.key}`)}</Notice>}
          {program ? (
            <Loaded key={`${program.id}:${countryId}`} program={program} programs={all} countryId={countryId} countryName={countryName} localCurrency={(row?.currency ?? 'USD') as CurrencyCode}
              onUnsaved={setUnsaved} onDuplicated={(id) => void open(id, 'duplicated')} />
          ) : !adding && <EmptyState>{t('programs.empty', { country: countryName })}</EmptyState>}
        </>
      )}
    </section>
  );
}

/** "＋ New program": the names and a code; it starts as a Draft in this country and opens below to be set up. */
function NewProgram({ countryId, countryName, onCreated }: { countryId: string; countryName: string; onCreated: (id: string) => void }) {
  const { t } = useTranslation();
  const [nameEn, setNameEn] = useState('');
  const [nameAr, setNameAr] = useState('');
  const [typed, setTyped] = useState<string | null>(null);
  const code = typed ?? codeFrom(nameEn);
  const create = useMutation({
    mutationFn: () => api<{ id: string }>('/api/programs', { json: { code: code.trim(), nameEn: nameEn.trim(), nameAr: nameAr.trim(), status: 'draft', countryIds: [countryId] } }),
    onSuccess: (r) => onCreated(r.id),
  });
  const err = create.isError ? programError(create.error, 'create') : null;
  return (
    <form className="card pg-create" aria-labelledby="pn-h" onSubmit={(e: FormEvent) => { e.preventDefault(); create.mutate(); }}>
      <h2 id="pn-h">{t('programs.new')}</h2>
      <p className="ps-hint">{t('programs.createHelp', { country: countryName })}</p>
      <div className="ps-grid3">
        <Field id="pn-en" label={t('programs.nameEn')} required>{(id, a) => <TextInput id={id} {...a} required maxLength={200} value={nameEn} onValueChange={setNameEn} />}</Field>
        <Field id="pn-ar" label={t('programs.nameAr')} required>{(id, a) => <TextInput id={id} {...a} required maxLength={200} value={nameAr} onValueChange={setNameAr} />}</Field>
        <div className="ps-cell">
          <Field id="pn-code" label={t('programs.code')} required>{(id, a) => <input id={id} {...a} dir="ltr" required pattern="[a-z0-9_]{2,40}" value={code} onChange={(e) => setTyped(e.target.value)} />}</Field>
          <span className="ps-hint">{t('programs.codeHelp')}</span>
        </div>
      </div>
      <div className="pg-actions"><button type="submit" className="primary" disabled={create.isPending}>{t('programs.createButton')}</button></div>
      {err && <Notice kind="error">{t(err.key, err.vars)}</Notice>}
    </form>
  );
}

interface FormProps {
  program: ProgramRow; programs: ProgramRow[]; countryId: string; countryName: string; localCurrency: CurrencyCode;
  onUnsaved: (unsaved: boolean) => void; onDuplicated: (id: string) => void;
}

/** Loads what the form needs for one program in one country. */
function Loaded(props: FormProps) {
  const { t } = useTranslation();
  const { program, countryId } = props;
  const headers = { 'x-country-id': countryId };
  const settings = useQuery({ queryKey: ['program-settings', program.id, countryId], queryFn: () => api<ProgramCountrySettingsView>(`/api/programs/${program.id}/settings`, { headers }), retry: false });
  const rules = useQuery({ queryKey: ['program-rules'], queryFn: () => api<AllProgramRules>('/api/programs/rules'), retry: false });
  const partners = useQuery({ queryKey: ['partners', countryId], queryFn: () => api<{ items: PartnerRef[] }>('/api/partners?limit=200', { headers }), retry: false });
  const locations = useQuery({ queryKey: ['locations', countryId, 'all'], queryFn: () => api<{ items: LocationChoice[] }>('/api/locations?limit=200', { headers }), retry: false });

  // A failed reload keeps the form, and what was typed in it, on the last answer: only a first load that failed shows the error.
  if ((settings.isError && !settings.data) || (rules.isError && !rules.data) || (partners.isError && !partners.data)) return <Notice kind="error">{settings.error ? apiErrorText(settings.error, t) : t('programs.settings.loadFailed')}</Notice>;
  if (!settings.data || !rules.data || !partners.data) return <p>{t('common.loading')}</p>;
  return <SettingsForm {...props} settings={settings.data} allRules={rules.data} partners={partners.data?.items ?? []} locations={locations.data?.items ?? null} />;
}

function SettingsForm({ program, programs, countryId, countryName, localCurrency, onUnsaved, onDuplicated, settings, allRules, partners, locations }: FormProps & {
  settings: ProgramCountrySettingsView; allRules: AllProgramRules; partners: PartnerRef[]; locations: LocationChoice[] | null;
}) {
  const { t, i18n } = useTranslation();
  const lang = (i18n.language === 'ar' ? 'ar' : 'en') as Lang;
  const me = useMe().data;
  const qc = useQueryClient();
  const headers = { 'x-country-id': countryId };
  const saved = draftFrom(program, settings, partners.filter((x) => x.programIds.includes(program.id)).map((x) => x.id), allRules.rules[program.id] ?? [], localCurrency);
  const [d, setDraft] = useState<SettingsDraft>(saved);
  const [note, setNote] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [family, setFamily] = useState('');
  const [result, setResult] = useState<RuleTestResult | null>(null);
  const dirty = changedParts(saved, d).length > 0;

  const set = (change: Partial<SettingsDraft>) => {
    const next = { ...d, ...change };
    setDraft(next);
    setNote(null);
    if (change.rules) setResult(null);
    onUnsaved(changedParts(saved, next).length > 0);
  };

  const tags = useQuery({ queryKey: ['tags'], queryFn: () => api<Tag[]>('/api/tags'), enabled: hasPermission(me, 'tags'), retry: false });
  const tagNames = { ...allRules.tagNames, ...Object.fromEntries((tags.data ?? []).map((x) => [x.key, x])) };
  const names = ruleNames(t, lang, tagNames, programs);
  const partnerList = partners.filter((x) => x.status === 'active' || d.partnerIds.includes(x.id));
  const openLocations = locations?.filter((l) => l.active).map((l) => l.id) ?? null;
  const name = (lang === 'ar' ? d.nameAr : d.nameEn) || d.nameEn;

  /** The conditions ready to send, or null after saying which one has no value. */
  const checkedRules = (): Condition[] | null => {
    const r = toRules('household', d.rules);
    if (r.badIndex === null) return r.rules;
    setNote({ kind: 'error', text: t('ruleEditor.valueMissing', { n: r.badIndex + 1 }) });
    return null;
  };

  const save = useMutation({
    mutationFn: async (rules: Condition[]) => {
      const send: Record<SettingsPart, () => Promise<unknown>> = {
        shared: () => api(`/api/programs/${program.id}`, { method: 'PATCH', json: sharedBody(d) }),
        country: () => api(`/api/programs/${program.id}/settings`, { method: 'PUT', headers, json: countryBody(d) }),
        partners: () => api(`/api/programs/${program.id}/partners`, { method: 'PUT', headers, json: { partnerIds: d.partnerIds } }),
        rules: () => api(`/api/programs/${program.id}/rules`, { method: 'PUT', json: { rules } }),
      };
      let sent = 0;
      try {
        // the country's settings first: they are the ones the server may still refuse (a location closed a moment ago)
        for (const part of (['country', 'shared', 'partners', 'rules'] as const).filter((p) => changedParts(saved, d).includes(p))) {
          await send[part]();
          sent += 1;
        }
      } catch (e) {
        throw new SaveError(e, sent > 0);
      }
    },
    onSuccess: () => setNote({ kind: 'ok', text: t('programs.settings.saved') }),
    onError: (e) => {
      const { cause, partly } = e as SaveError;
      const key = cause instanceof ApiError && cause.status === 403 ? null : programError(cause, 'patch');
      const text = key && key.key !== 'programs.err.unknown' && key.key !== 'programs.err.attachNotFound' ? t(key.key, key.vars) : apiErrorText(cause, t);
      setNote({ kind: 'error', text: partly ? `${text} ${t('programs.settings.partlySaved')}` : text });
    },
    onSettled: async (_r, e) => {
      await Promise.all(['programs', 'program-settings', 'program-rules', 'partners'].map((k) => qc.invalidateQueries({ queryKey: [k] })));
      if (!e) onUnsaved(false);
    },
  });
  const duplicate = useMutation({
    mutationFn: () => api<{ id: string }>(`/api/programs/${program.id}/duplicate`, { method: 'POST' }),
    onSuccess: (r) => onDuplicated(r.id),
    onError: (e) => setNote({ kind: 'error', text: apiErrorText(e, t) }),
  });
  const test = useMutation({
    mutationFn: (p: { householdId: string; rules: Condition[] }) => api<RuleTestResult>(`/api/programs/${program.id}/rules/test`, { json: p }),
    onSuccess: setResult,
    onError: (e) => setNote({ kind: 'error', text: apiErrorText(e, t) }),
  });
  const runTest = (householdId: string) => {
    setResult(null);
    if (!householdId) return;
    const rules = checkedRules();
    if (rules) { setNote(null); test.mutate({ householdId, rules }); }
  };
  const submit = () => {
    if (save.isPending) return;
    if (!dirty) { setNote({ kind: 'ok', text: t('programs.settings.noChanges') }); return; }
    const problem = settingsProblem(d, openLocations);
    if (problem) { setNote({ kind: 'error', text: t(`programs.settings.problem.${problem}`) }); return; }
    const rules = checkedRules();
    if (rules) save.mutate(rules);
  };

  const amount = amountOf(d);
  const shown = { frequency: d.frequency, amount: amount ? { amount, currency: d.currency } : null, amountOptions: (optionsOf(d) ?? []).map((x) => ({ amount: x, currency: d.currency })) };
  const samePay = (['amount', 'currency', 'amountOptions', 'payLocal', 'frequency'] as const).every((k) => d[k] === saved[k]);
  const monthSelect = (key: 'startMonth' | 'endMonth', label: string) => (
    <label className="ps-tile"><span>{label}</span>
      <select value={d[key]} onChange={(e) => set({ [key]: e.target.value })}>
        <option value="">{t('programs.settings.allYear')}</option>
        {MONTHS.map((m) => <option key={m} value={m}>{monthName(m, lang)}</option>)}
      </select>
    </label>
  );
  const canTest = countriesWith(me, 'beneficiaries').some((c) => c.countryId === countryId);

  return (
    <div className="tg-layout">
      <div className="tg-main">
        <section className="card tg-card" aria-labelledby="ps-h">
          <h2 id="ps-h">{t('programs.settings.title')}</h2>
          <div className="ps-grid2">
            <Field id="ps-en" label={t('programs.nameEn')} required>{(id, a) => <TextInput id={id} {...a} maxLength={200} value={d.nameEn} onValueChange={(v) => set({ nameEn: v })} />}</Field>
            <Field id="ps-ar" label={t('programs.nameAr')} required>{(id, a) => <TextInput id={id} {...a} maxLength={200} value={d.nameAr} onValueChange={(v) => set({ nameAr: v })} />}</Field>
            <Field id="ps-cat" label={t('programs.settings.category')} required>{(id, a) => (
              <select id={id} {...a} value={d.category} onChange={(e) => set({ category: e.target.value as ProgramCategory | '' })}>
                <option value="">{t('programs.settings.categoryChoose')}</option>
                {PROGRAM_CATEGORIES.map((c) => <option key={c} value={c}>{t(`programs.categories.${c}`)}</option>)}
              </select>
            )}</Field>
            <Field id="ps-status" label={t('programs.settings.status')}>{(id) => (
              <select id={id} value={d.status} aria-describedby="ps-status-h" onChange={(e) => set({ status: e.target.value as ProgramStatus })}>
                {PROGRAM_STATUSES.map((s) => <option key={s} value={s}>{t(`programs.statuses.${s}`)}</option>)}
              </select>
            )}</Field>
            <Field id="ps-pub-en" label={t('programs.settings.publicEn')}>{(id) => <TextInput id={id} aria-describedby="ps-pub-h" maxLength={200} value={d.publicNameEn} onValueChange={(v) => set({ publicNameEn: v })} />}</Field>
            <Field id="ps-pub-ar" label={t('programs.settings.publicAr')}>{(id) => <TextInput id={id} aria-describedby="ps-pub-h" maxLength={200} value={d.publicNameAr} onValueChange={(v) => set({ publicNameAr: v })} />}</Field>
          </div>
          <span className="ps-hint" id="ps-pub-h">{t('programs.settings.publicHelp')}</span>
          <span className="ps-hint" id="ps-status-h">{t('programs.settings.statusHelp')}</span>

          <div className="ps-tiles">
            <div className="ps-tile"><span>{t('programs.settings.country')}</span><strong>{countryName}</strong></div>
            <div className="ps-tile"><span>{t('programs.settings.frequency')}</span><strong>{t(`programs.frequencies.${d.frequency}`)}</strong></div>
            <div className="ps-tile"><span>{t('programs.settings.amounts')}</span><strong>{amountText(t, shown, d.aidUnit, lang)}</strong></div>
            <label className="ps-tile"><span>{t('programs.settings.slots')}</span><input dir="ltr" inputMode="numeric" placeholder={t('programs.settings.slotsHint')} value={d.slots} onChange={(e) => set({ slots: e.target.value })} /></label>
            {monthSelect('startMonth', t('programs.settings.start'))}
            {monthSelect('endMonth', t('programs.settings.end'))}
            <label className="ps-tile"><span>{t('programs.settings.type')}</span>
              <select value={d.aidKind} onChange={(e) => set({ aidKind: e.target.value as AidKind })}>{AID_KINDS.map((k) => <option key={k} value={k}>{t(`distributions.kinds.${k}`)}</option>)}</select>
            </label>
          </div>

          <div className="ps-box info">
            <div className="ps-funded">
              <div>
                <h3>{t('programs.fundedBy')}</h3>
                <span className="ps-funder">✓ {t('programs.fundedDefault')}</span>
                {partnerList.length > 0 && (
                  <>
                    <span className="ps-sub" id="ps-partners">{t('programs.fundedPartners')}</span>
                    <div role="group" aria-labelledby="ps-partners" className="pg-pills">
                      {partnerList.map((x) => { const on = d.partnerIds.includes(x.id); return (
                        <button key={x.id} type="button" className="pill" aria-pressed={on} onClick={() => set({ partnerIds: on ? d.partnerIds.filter((y) => y !== x.id) : [...d.partnerIds, x.id] })}><span dir="auto">{on ? '✓ ' : ''}{x.name}</span></button>
                      ); })}
                    </div>
                  </>
                )}
                <span className="ps-hint">{t(partnerList.length === 0 ? 'programs.fundedNoPartners' : d.partnerIds.length ? 'programs.fundedSome' : 'programs.fundedNone')}</span>
              </div>
              <div className="ps-dup">
                <button type="button" className="ps-outline" disabled={dirty || duplicate.isPending} onClick={() => duplicate.mutate()}>{t('programs.settings.duplicate')}</button>
                {dirty && <span className="ps-hint">{t('programs.settings.duplicateSaveFirst')}</span>}
              </div>
            </div>
            <span className="ps-hint">{t('programs.fundedCounted')}</span>
          </div>

          <fieldset className="ps-box">
            <legend>{t('programs.settings.colour')}</legend>
            <div className="ps-swatches">
              {LABEL_COLOURS.map((c) => (
                <label key={c} className="ps-swatch" data-colour={c}>
                  <input type="radio" name="ps-colour" value={c} aria-label={t(`programs.settings.colours.${c}`)} checked={d.labelColour === c} onChange={() => set({ labelColour: c })} />
                </label>
              ))}
            </div>
            <span className="ps-preview">{t('programs.settings.preview')} <ProgramTag colour={d.labelColour}>{name}</ProgramTag></span>
            <span className="ps-hint">{t('programs.settings.colourHelp')}</span>
          </fieldset>

          <div className="ps-box info">
            <PillGroup name="ps-unit" legend={t('programs.settings.givenTo')} value={d.aidUnit} onChange={(v) => set({ aidUnit: v === 'person' ? 'person' : 'household' })}
              options={[['household', t('programs.settings.household')], ['person', t('programs.settings.person')]]} />
            <span className="ps-hint">{t(d.aidUnit === 'person' ? 'programs.settings.personNote' : 'programs.settings.householdNote')}</span>
          </div>

          <fieldset className="ps-box">
            <legend>{t('programs.fitSettings')}</legend>
            {(['chooseChildren', ...(d.chooseChildren ? ['chooseAnyMember' as const] : []), 'extraCashDetails'] as const).map((k) => (
              <div key={k}>
                <label className="pg-check"><input type="checkbox" checked={d[k]} aria-describedby={`ps-${k}`} onChange={(e) => set({ [k]: e.target.checked })} /> <span>{t(`programs.${k}`)}</span></label>
                <span className="ps-hint" id={`ps-${k}`}>{t(`programs.${k}Help`)}</span>
              </div>
            ))}
          </fieldset>
        </section>

        <ScheduleCard d={d} set={set} locations={locations} localCurrency={localCurrency} name={name} today={nextRunDay(Date.now())} createdMonths={settings.schedule?.createdMonths ?? []} pay={samePay ? settings.pay : null} />

        <section className="card tg-card" aria-labelledby="pr-h">
          <div className="tg-card-head">
            <h2 id="pr-h">{t('programs.rules.title')}</h2>
            <span className="tg-note">{t('programs.rules.intro')}</span>
          </div>
          {d.rules.length === 0 && <p className="tg-empty">{t('programs.rules.none')}</p>}
          <RuleEditor scope="household" idPrefix="pr-c" conds={d.rules} onChange={(rules) => set({ rules })} results={result?.results.map((x) => x.met)}
            tagChoices={Object.entries(tagNames).map(([value, x]) => ({ value, label: (lang === 'ar' && x.nameAr) || x.nameEn }))}
            programChoices={programs.map((p) => ({ value: p.id, label: nameFor(p, lang) }))} />
          {hasPermission(me, 'tags') && <Link className="pr-link" to="/tags">{t('programs.rules.editTags')}</Link>}
        </section>
      </div>

      <aside className="tg-aside">
        <TestResult result={result} hasRules={d.rules.length > 0}>
          {canTest ? <FamilySelect countryId={countryId} value={family} idPrefix="pr-t" onChange={(h) => { setFamily(h); runTest(h); }} /> : <span>{t('programs.rules.testNoAccess')}</span>}
          {family !== '' && !result && <button type="button" className="neutral compact" disabled={test.isPending} onClick={() => runTest(family)}>{t('tags.runTest')}</button>}
        </TestResult>
        {result?.facts && <SampleFamily facts={result.facts} countryName={countryName} names={names} />}
        <button type="button" className="primary tg-save" disabled={save.isPending} onClick={submit}>{t('programs.settings.save')}</button>
        {note && <Notice kind={note.kind}>{note.text}</Notice>}
      </aside>
    </div>
  );
}

/** What stopped a save, and whether something before it was already saved. */
class SaveError extends Error {
  constructor(override readonly cause: unknown, readonly partly: boolean) {
    super('save failed');
  }
}

/** The mockup's four outcomes, by Program fit's own rule: nothing fails and something is unknown is only a possible match. */
function TestResult({ result, hasRules, children }: { result: RuleTestResult | null; hasRules: boolean; children: React.ReactNode }) {
  const { t } = useTranslation();
  const outcome = !result ? null : !hasRules ? 'byHand' : result.ok ? 'suggested' : result.results.some((r) => r.met === false) ? 'notSuggested' : 'possible';
  return (
    <section className="ps-test" data-outcome={outcome ?? undefined} aria-labelledby="pr-test-h">
      <h3 id="pr-test-h">{t('programs.rules.testTitle')}</h3>
      {children}
      <div role="status">
        {outcome ? <><strong>{t(`programs.rules.${outcome}`)}</strong><span>{t(`programs.rules.${outcome}Note`)}</span></> : <span>{t('programs.rules.testStart')}</span>}
      </div>
    </section>
  );
}

/** "Sample family": what the rules read about the chosen family. A medical answer this user may not see is said to be hidden, never guessed. */
function SampleFamily({ facts, countryName, names }: { facts: Record<string, unknown>; countryName: string; names: RuleNames }) {
  const { t, i18n } = useTranslation();
  const lang = (i18n.language === 'ar' ? 'ar' : 'en') as Lang;
  const text = (id: string): string => {
    const v = facts[id];
    if (v === null || v === undefined || v === '') return t('programs.rules.notKnown');
    if (Array.isArray(v)) return v.length ? v.map((x) => ruleValue(t, id, x, names)).join(lang === 'ar' ? '، ' : ', ') : '—';
    return typeof v === 'number' ? formatNumber(v, lang) : ruleValue(t, id, v, names);
  };
  return (
    <section className="card ps-sample" aria-labelledby="ps-sample-h">
      <h3 id="ps-sample-h">{t('programs.rules.sample')}</h3>
      <dl>
        <div><dt>{t('programs.settings.country')}</dt><dd>{countryName}</dd></div>
        {HOUSEHOLD_FIELDS.map((f) => <div key={f.id}><dt>{lang === 'ar' ? f.labelAr : f.labelEn}</dt><dd dir="auto">{text(f.id)}</dd></div>)}
      </dl>
      {facts.anyCondition === null && <span className="ps-hint">{t('programs.rules.medicalHidden')}</span>}
    </section>
  );
}
