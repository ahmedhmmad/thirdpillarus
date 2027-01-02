import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CountryReachSettingsSchema, type CountrySettingsNotice } from '@bms/shared';
import { api } from '../../api/client';
import { nameFor, type CountryRow, type Page } from '../../api/hooks';
import { Field, Notice } from '../../ui/Field';
import { Ltr } from '../../ui/Ltr';
import { PillGroup } from '../../ui/PillGroup';
import { NumberInput } from '../../ui/inputs';
import { countriesWith, useMe } from '../auth/me';
import { settingsIn, type ProgramRow } from '../programs/program-model';
import { num, settingErrorText } from './setting-values';

/** What is fixed when a country is set up: shown, never edited here. */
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

/** Today's rate, for a person who may see rates in this country. Finance changes it on the Rates page. */
function ExchangeRate({ country }: { country: CountryRow }) {
  const { t } = useTranslation();
  const may = countriesWith(useMe().data, 'rates').some((c) => c.countryId === country.id) && country.currency !== 'USD';
  const date = new Date().toISOString().slice(0, 10);
  const q = useQuery({
    queryKey: ['rate-for', country.id, country.currency, date], enabled: may, retry: false,
    queryFn: () => api<{ usdPerUnit: string }>(`/api/rates/for?currency=${country.currency}&date=${date}&countryId=${country.id}`, { headers: { 'x-country-id': country.id } }),
  });
  if (!may || q.isPending) return null;
  const perUsd = q.data ? 1 / Number(q.data.usdPerUnit) : NaN;
  return (
    <div>
      <dt>{t('countries.one.rate')}</dt>
      <dd>{Number.isFinite(perUsd) ? <Ltr>{`${perUsd.toFixed(2)} ${country.currency}`}</Ltr> : t('countries.one.rateMissing')}</dd>
      <dd className="ct-hint">{t('countries.one.rateNote')}</dd>
    </div>
  );
}

class ProgramNotAdded extends Error {
  constructor(readonly program: ProgramRow, readonly why: unknown) { super('program not added'); }
}

/** General, currency and programs (CountrySettings.dc.html). One save writes the settings, then offers the newly ticked programs. */
export function GeneralSettings({ country, onEditForm }: { country: CountryRow; onEditForm?: (() => void) | undefined }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const name = nameFor(country, i18n.language);
  const [f, setF] = useState(() => {
    const parsed = CountryReachSettingsSchema.safeParse(country.settings);
    const s = parsed.success ? parsed.data : CountryReachSettingsSchema.parse({});
    return {
      applicationsOpen: s.applicationsOpen, pausedEn: s.applicationsPausedMessage.en, pausedAr: s.applicationsPausedMessage.ar,
      invitationExpiryDays: String(s.invitationExpiryDays), helpline: s.helpline, spouseCards: s.spouseCards,
    };
  });
  const [added, setAdded] = useState<string[]>([]);
  const mayPrograms = countriesWith(useMe().data, 'programs').some((c) => c.countryId === country.id);
  const programs = useQuery({ queryKey: ['programs'], queryFn: () => api<Page<ProgramRow>>('/api/programs?limit=200'), enabled: mayPrograms });
  const all = programs.data?.items ?? [];
  const offered = (p: ProgramRow) => Boolean(p.countryIds?.includes(country.id));
  const ticked = all.filter((p) => offered(p) || added.includes(p.id));

  const save = useMutation({
    mutationFn: async () => {
      const r = await api<{ notices?: CountrySettingsNotice[] }>(`/api/countries/${country.id}/settings`, {
        method: 'PATCH',
        json: {
          settings: {
            applicationsOpen: f.applicationsOpen, applicationsPausedMessage: { en: f.pausedEn, ar: f.pausedAr },
            invitationExpiryDays: num(f.invitationExpiryDays), helpline: f.helpline.trim(), spouseCards: f.spouseCards,
          },
        },
      });
      for (const p of all.filter((x) => added.includes(x.id) && !offered(x))) {
        try {
          await api(`/api/programs/${p.id}/countries`, { json: { countryId: country.id } });
        } catch (e) {
          throw new ProgramNotAdded(p, e);
        }
      }
      return r.notices ?? [];
    },
    // Also after a refusal: the settings, or some of the programs, may have been saved before it.
    onSettled: () => Promise.all([qc.invalidateQueries({ queryKey: ['countries'] }), ...(added.length ? [qc.invalidateQueries({ queryKey: ['programs'] })] : [])]),
  });
  const set = (patch: Partial<typeof f>) => { save.reset(); setF((p) => ({ ...p, ...patch })); };
  const toggle = (id: string) => { save.reset(); setAdded((a) => (a.includes(id) ? a.filter((x) => x !== id) : [...a, id])); };
  const id = (k: string) => `cg-${country.id}-${k}`;
  const error = save.error instanceof ProgramNotAdded
    ? t('countries.one.programNotAdded', { name: nameFor(save.error.program, i18n.language), why: settingErrorText(save.error.why, t) })
    : save.error && settingErrorText(save.error, t);

  return (
    <form className="ct-section" aria-label={t('countries.one.general')} noValidate onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      <div className="ct-grid">
        <section className="card">
          <h2>{t('countries.one.intakeForms')}</h2>
          <div className="ct-switch">
            <div>
              <strong>{t('countries.one.externalLink')}</strong>
              <span className="ct-hint"><Ltr>{`/apply/${country.code}`}</Ltr> · {t('countries.one.externalNote')}</span>
            </div>
            <PillGroup name={id('open')} legend={t('countries.one.externalLink')} hideLegend value={f.applicationsOpen ? 'on' : 'off'}
              options={[['on', t('countries.one.on')], ['off', t('countries.one.off')]]} onChange={(v) => set({ applicationsOpen: v === 'on' })} />
          </div>
          {!f.applicationsOpen && (
            <>
              <Field id={id('pausedEn')} label={t('countries.reach.pausedEn')}>{(i) => <textarea id={i} rows={2} dir="ltr" value={f.pausedEn} onChange={(e) => set({ pausedEn: e.target.value })} />}</Field>
              <Field id={id('pausedAr')} label={t('countries.reach.pausedAr')}>{(i) => <textarea id={i} rows={2} dir="rtl" value={f.pausedAr} onChange={(e) => set({ pausedAr: e.target.value })} />}</Field>
            </>
          )}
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
          <CountryFacts country={country} />
          <p className="ct-hint">{t('countries.one.fixed')}</p>
          <Field id={id('expiry')} label={t('countries.reach.invitationExpiryDays')}>{(i) => <NumberInput id={i} value={f.invitationExpiryDays} onValueChange={(v) => set({ invitationExpiryDays: v })} />}</Field>
          <div className="ct-check-row">
            <label className="ct-check">
              <input type="checkbox" checked={f.spouseCards} aria-describedby={id('spouse-hint')} onChange={(e) => set({ spouseCards: e.target.checked })} />
              <span>{t('countries.one.spouse')}</span>
            </label>
            <small id={id('spouse-hint')} className="ct-hint">{t('countries.one.spouseHint')}</small>
          </div>
          <p className="ct-preview">{t('countries.one.preview', { currency: country.currency, country: name })}</p>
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
                  <input type="checkbox" checked={ticked.includes(p)} disabled={offered(p)} onChange={() => toggle(p.id)} />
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
