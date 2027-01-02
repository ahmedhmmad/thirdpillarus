import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { countryForms, CountryReachSettingsSchema, CURRENCY_CODES, type CountrySettingsNotice, type CurrencyCode } from '@bms/shared';
import { api } from '../../api/client';
import { nameFor, type CountryRow, type Page } from '../../api/hooks';
import { Field, Notice } from '../../ui/Field';
import { Ltr } from '../../ui/Ltr';
import { PillGroup } from '../../ui/PillGroup';
import { NumberInput } from '../../ui/inputs';
import { countriesWith, useMe } from '../auth/me';
import { settingsIn, type ProgramRow } from '../programs/program-model';
import { num, PHONE_CODE, settingErrorText } from './setting-values';

/** For a person who may not change them. */
export function CountryFacts({ country }: { country: CountryRow }) {
  const { t } = useTranslation();
  return (
    <dl className="ct-pairs">
      <div><dt>{t('countries.one.localCurrency')}</dt><dd><Ltr>{country.currency}</Ltr></dd></div>
      <ExchangeRate country={country} />
      <div><dt>{t('countries.phoneCode')}</dt><dd><Ltr>{country.phoneCode}</Ltr></dd></div>
      <div><dt>{t('countries.timeZone')}</dt><dd><Ltr>{country.timeZone}</Ltr></dd></div>
    </dl>
  );
}

interface Rate { perUsd: string; date: string }
/** Today's rate, read-only, for Finance and System Admins of this country; null: there is none yet. Finance changes it on the Rates page. */
function useRate(country: CountryRow, currency: string): Rate | null | undefined {
  const me = useMe().data;
  const may = currency !== 'USD' && (['rates', 'country_settings'] as const).some((p) => countriesWith(me, p).some((c) => c.countryId === country.id));
  const date = new Date().toISOString().slice(0, 10);
  const q = useQuery({
    queryKey: ['rate-for', country.id, currency, date], enabled: may, retry: false,
    queryFn: () => api<{ usdPerUnit: string; rateDate: string } | null>(`/api/rates/for?currency=${currency}&date=${date}&countryId=${country.id}`, { headers: { 'x-country-id': country.id } }),
  });
  if (!may || q.isPending) return undefined;
  const perUsd = q.data ? 1 / Number(q.data.usdPerUnit) : NaN;
  return Number.isFinite(perUsd) ? { perUsd: perUsd.toFixed(2), date: q.data!.rateDate } : null;
}

function ExchangeRate({ country, currency = country.currency }: { country: CountryRow; currency?: string }) {
  const { t } = useTranslation();
  const rate = useRate(country, currency);
  if (rate === undefined) return null;
  return (
    <div>
      <dt>{t('countries.one.rate')}</dt>
      <dd>{rate ? <Ltr>{`${rate.perUsd} ${currency}`}</Ltr> : t('countries.one.rateMissing')}</dd>
      <dd className="ct-hint">{rate ? t('countries.one.rateNote', { date: rate.date }) : t('countries.one.rateNone')}</dd>
    </div>
  );
}

/** The programs that were changed after the settings were saved: which one the server refused, and whether it was being added. */
class ProgramRefused extends Error {
  constructor(readonly program: ProgramRow, readonly adding: boolean, readonly why: unknown) { super('program not changed'); }
}

/** General, currency and programs (CountrySettings.dc.html). One save writes the settings, then the programs that were ticked or un-ticked. */
export function GeneralSettings({ country, onEditForm }: { country: CountryRow; onEditForm?: (() => void) | undefined }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const name = nameFor(country, i18n.language);
  const [f, setF] = useState(() => {
    const parsed = CountryReachSettingsSchema.safeParse(country.settings);
    const s = parsed.success ? parsed.data : CountryReachSettingsSchema.parse({});
    const forms = countryForms(country.code, country.settings);
    return {
      staffIntakeOpen: forms.staffIntakeOpen, askGazaArrival: forms.gazaArrival, displacedHousing: forms.displacedHousing, allowUsd: forms.allowUsd,
      applicationsOpen: s.applicationsOpen, pausedEn: s.applicationsPausedMessage.en, pausedAr: s.applicationsPausedMessage.ar, formLanguage: s.formLanguage,
      invitationExpiryDays: String(s.invitationExpiryDays), helpline: s.helpline, spouseCards: s.spouseCards,
      currency: country.currency as CurrencyCode, phoneCode: country.phoneCode,
    };
  });
  const rate = useRate(country, f.currency);
  const phoneBad = !PHONE_CODE.test(f.phoneCode.trim());
  /** By program: ticked or un-ticked here, and not saved yet. */
  const [changed, setChanged] = useState<Record<string, boolean>>({});
  const mayPrograms = countriesWith(useMe().data, 'programs').some((c) => c.countryId === country.id);
  const programs = useQuery({ queryKey: ['programs'], queryFn: () => api<Page<ProgramRow>>('/api/programs?limit=200'), enabled: mayPrograms });
  const all = programs.data?.items ?? [];
  const offered = (p: ProgramRow) => Boolean(p.countryIds?.includes(country.id));
  const on = (p: ProgramRow) => changed[p.id] ?? offered(p);
  const ticked = all.filter(on);

  const save = useMutation({
    mutationFn: async () => {
      const r = await api<{ notices?: CountrySettingsNotice[] }>(`/api/countries/${country.id}/settings`, {
        method: 'PATCH',
        json: {
          ...(f.currency !== country.currency ? { currency: f.currency } : {}),
          ...(f.phoneCode.trim() !== country.phoneCode ? { phoneCode: f.phoneCode.trim() } : {}),
          settings: {
            staffIntakeOpen: f.staffIntakeOpen, applicationsOpen: f.applicationsOpen, applicationsPausedMessage: { en: f.pausedEn, ar: f.pausedAr },
            askGazaArrival: f.askGazaArrival, displacedHousing: f.displacedHousing, formLanguage: f.formLanguage, allowUsd: f.allowUsd,
            invitationExpiryDays: num(f.invitationExpiryDays), helpline: f.helpline.trim(), spouseCards: f.spouseCards,
          },
        },
      });
      for (const p of all.filter((x) => on(x) !== offered(x))) {
        try {
          if (on(p)) await api(`/api/programs/${p.id}/countries`, { json: { countryId: country.id } });
          else await api(`/api/programs/${p.id}/countries/${country.id}`, { method: 'DELETE' });
        } catch (e) {
          throw new ProgramRefused(p, on(p), e);
        }
      }
      return r.notices ?? [];
    },
    // Also after a refusal: the settings, or some of the programs, may have been saved before it.
    onSettled: () => Promise.all([qc.invalidateQueries({ queryKey: ['countries'] }), ...(Object.keys(changed).length ? [qc.invalidateQueries({ queryKey: ['programs'] })] : [])]),
  });
  const set = (patch: Partial<typeof f>) => { save.reset(); setF((p) => ({ ...p, ...patch })); };
  const toggle = (p: ProgramRow) => { save.reset(); setChanged((c) => ({ ...c, [p.id]: !on(p) })); };
  const id = (k: string) => `cg-${country.id}-${k}`;
  const refused = save.error instanceof ProgramRefused ? save.error : null;
  const error = refused
    ? t(refused.adding ? 'countries.one.programNotAdded' : 'countries.one.programNotRemoved', {
        name: nameFor(refused.program, i18n.language), why: settingErrorText(refused.why, t, { programName: nameFor(refused.program, i18n.language) }),
      })
    : save.error && settingErrorText(save.error, t);
  const onOff = (key: 'staffIntakeOpen' | 'applicationsOpen', legend: string) => (
    <PillGroup name={id(key)} legend={legend} hideLegend value={f[key] ? 'on' : 'off'}
      options={[['on', t('countries.one.on')], ['off', t('countries.one.off')]]} onChange={(v) => set({ [key]: v === 'on' })} />
  );
  const check = (key: 'askGazaArrival' | 'displacedHousing' | 'allowUsd' | 'spouseCards', label: string, hint?: string) => (
    <div className="ct-check-row">
      <label className="ct-check">
        <input type="checkbox" checked={f[key]} aria-describedby={hint ? id(`${key}-hint`) : undefined} onChange={(e) => set({ [key]: e.target.checked })} />
        <span>{label}</span>
      </label>
      {hint && <small id={id(`${key}-hint`)} className="ct-hint">{hint}</small>}
    </div>
  );

  return (
    <form className="ct-section" aria-label={t('countries.one.general')} noValidate onSubmit={(e) => { e.preventDefault(); if (!phoneBad) save.mutate(); }}>
      <div className="ct-grid">
        <section className="card">
          <h2>{t('countries.one.intakeForms')}</h2>
          <div className="ct-switch">
            <div>
              <strong>{t('countries.one.staffForm')}</strong>
              <span className="ct-hint">{t('countries.one.staffNote')}</span>
            </div>
            {onOff('staffIntakeOpen', t('countries.one.staffForm'))}
          </div>
          <div className="ct-switch">
            <div>
              <strong>{t('countries.one.externalLink')}</strong>
              <span className="ct-hint"><Ltr>{`/apply/${country.code}`}</Ltr> · {t('countries.one.externalNote')}</span>
            </div>
            {onOff('applicationsOpen', t('countries.one.externalLink'))}
          </div>
          {!f.applicationsOpen && (
            <>
              <Field id={id('pausedEn')} label={t('countries.reach.pausedEn')}>{(i) => <textarea id={i} rows={2} dir="ltr" value={f.pausedEn} onChange={(e) => set({ pausedEn: e.target.value })} />}</Field>
              <Field id={id('pausedAr')} label={t('countries.reach.pausedAr')}>{(i) => <textarea id={i} rows={2} dir="rtl" value={f.pausedAr} onChange={(e) => set({ pausedAr: e.target.value })} />}</Field>
            </>
          )}
          {check('askGazaArrival', t('countries.one.gazaArrival'), t('countries.one.gazaArrivalHint'))}
          {check('displacedHousing', t('countries.one.displaced'))}
          <Field id={id('helpline')} label={t('countries.reach.helpline')}>{(i) => (
            <>
              <input id={i} dir="ltr" value={f.helpline} aria-describedby={id('helpline-hint')} onChange={(e) => set({ helpline: e.target.value })} />
              <small id={id('helpline-hint')} className="ct-hint">{t('countries.reach.helplineHint')}</small>
            </>
          )}</Field>
          {onEditForm && <button type="button" className="ct-link" onClick={onEditForm}>{t('countries.one.editForm')}</button>}
        </section>

        <section className="card">
          <h2>{t('countries.one.defaults')}</h2>
          <div className="ct-fields">
            <Field id={id('currency')} label={t('countries.one.localCurrency')}>{(i) => (
              <select id={i} value={f.currency} onChange={(e) => set({ currency: e.target.value as CurrencyCode })}>
                {CURRENCY_CODES.map((c) => <option key={c} value={c}>{t(`assistance.currencies.${c}`)}</option>)}
              </select>
            )}</Field>
            <Field id={id('phone')} label={t('countries.phoneCode')} error={phoneBad ? t('countries.one.phoneCodeBad') : undefined}>{(i, a) => <input id={i} {...a} dir="ltr" value={f.phoneCode} onChange={(e) => set({ phoneCode: e.target.value })} />}</Field>
            <Field id={id('expiry')} label={t('countries.reach.invitationExpiryDays')}>{(i) => <NumberInput id={i} value={f.invitationExpiryDays} onValueChange={(v) => set({ invitationExpiryDays: v })} />}</Field>
            <Field id={id('language')} label={t('countries.one.formLanguage')}>{(i) => (
              <select id={i} value={f.formLanguage} onChange={(e) => set({ formLanguage: e.target.value as 'ar' | 'en' })}>
                {(['ar', 'en'] as const).map((l) => <option key={l} value={l}>{t(`messages.language.${l}`)}</option>)}
              </select>
            )}</Field>
          </div>
          <dl className="ct-pairs">
            <ExchangeRate country={country} currency={f.currency} />
            <div><dt>{t('countries.timeZone')}</dt><dd><Ltr>{country.timeZone}</Ltr></dd></div>
          </dl>
          {f.currency !== 'USD' && check('allowUsd', t('countries.one.allowUsd'))}
          {check('spouseCards', t('countries.one.spouse'), t('countries.one.spouseHint'))}
          <p className="ct-preview">
            {t(f.currency === 'USD' ? 'countries.one.preview' : f.allowUsd ? 'countries.one.previewUsd' : 'countries.one.previewNoUsd', { currency: f.currency, country: name })}
            {rate && <> · <Ltr>{`1 USD = ${rate.perUsd} ${f.currency}`}</Ltr></>}
          </p>
        </section>
      </div>

      {mayPrograms && (programs.isPending ? <p>{t('common.loading')}</p> : !programs.data ? <Notice kind="error">{t('countries.one.programsFailed')}</Notice> : (
        <section className="card">
          <div className="ct-head">
            <h2>{t('countries.one.programs', { country: name, on: ticked.length, all: all.length })}</h2>
            <span className="ct-hint">{t('countries.one.programsHint')}</span>
          </div>
          <p className="ct-hint">{t('countries.one.programsFixed')}</p>
          <div className="ct-programs">
            {all.map((p) => {
              const s = settingsIn(p, country.id);
              return (
                <label key={p.id} className="ct-program">
                  <input type="checkbox" checked={ticked.includes(p)} onChange={() => toggle(p)} />
                  <span>
                    <strong>{nameFor(p, i18n.language)}</strong>
                    <span className="ct-hint">{[...(s ? [t(`programs.frequencies.${s.frequency}`)] : []), t(`programs.categories.${p.category ?? 'none'}`), ...(p.active ? [] : [t('common.inactive')])].join(' · ')}</span>
                  </span>
                </label>
              );
            })}
          </div>
        </section>
      ))}

      {error && <Notice kind="error">{error}</Notice>}
      {save.isSuccess && <Notice kind="ok">{t('countries.one.saved', { country: name })}</Notice>}
      {save.data?.map((n) => <Notice key={n.code} kind="ok">{t(`countries.reach.notices.${n.code}`, n.params)}</Notice>)}
      <div className="ct-save">
        <span className="ct-hint">{t('countries.one.audited')}</span>
        <button type="submit" className="primary" disabled={save.isPending}>{t('countries.one.save', { country: name })}</button>
      </div>
    </form>
  );
}
