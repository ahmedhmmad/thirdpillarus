import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CountryReachSettingsSchema, type CountrySettingsNotice } from '@bms/shared';
import { api } from '../../api/client';
import { apiErrorText } from '../../api/error-text';
import { type CountryRow } from '../../api/hooks';
import { Field, Notice } from '../../ui/Field';
import { NumberInput } from '../../ui/inputs';

const ID_DISPLAY = ['photo', 'coveredMembers', 'programs', 'distributionDates', 'distributionLocations', 'beneficiarySince'] as const;
type IdKey = (typeof ID_DISPLAY)[number];

interface Form {
  applicationsOpen: boolean; pausedEn: string; pausedAr: string; invitationExpiryDays: string; quietStart: string; quietEnd: string; fallbackHours: string;
  monthlyBudgetUsd: string; warnPercent: string; hourlyCap: string; messagingPaused: boolean; digitalIdOnApproval: boolean; spouseCards: boolean;
  familyEmailAllowed: boolean; familyEmailWordingApproved: boolean; helpline: string; postalAddress: string; contactEmail: string; privacyUrl: string; termsUrl: string; idDisplay: Record<IdKey, boolean>;
}

const toForm = (settings: Record<string, unknown>): Form => {
  const parsed = CountryReachSettingsSchema.safeParse(settings);
  const s = parsed.success ? parsed.data : CountryReachSettingsSchema.parse({});
  return {
    applicationsOpen: s.applicationsOpen, pausedEn: s.applicationsPausedMessage.en, pausedAr: s.applicationsPausedMessage.ar,
    invitationExpiryDays: String(s.invitationExpiryDays), quietStart: s.quietStart, quietEnd: s.quietEnd, fallbackHours: String(s.fallbackHours),
    monthlyBudgetUsd: s.monthlyBudgetUsd === null ? '' : String(s.monthlyBudgetUsd), warnPercent: String(s.warnPercent), hourlyCap: String(s.hourlyCap),
    messagingPaused: s.messagingPaused, digitalIdOnApproval: s.digitalIdOnApproval, spouseCards: s.spouseCards, familyEmailAllowed: s.familyEmailAllowed,
    familyEmailWordingApproved: s.familyEmailWordingApproved, postalAddress: s.postalAddress, contactEmail: s.contactEmail, privacyUrl: s.privacyUrl, termsUrl: s.termsUrl,
    helpline: s.helpline, idDisplay: { ...s.idDisplay },
  };
};

/** Typed text to a number; anything that is not a number goes to the server as typed, so the refusal names the setting. */
const num = (v: string): number | string => (v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : v);

/** The Messaging & public section of a country's settings (System Admin: `country_settings`). One save writes every key below. */
export function CountryMessagingSettings({ country }: { country: CountryRow }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [f, setF] = useState<Form>(() => toForm(country.settings));
  const [notices, setNotices] = useState<CountrySettingsNotice[] | null>(null);
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((p) => ({ ...p, [k]: v }));
  const save = useMutation({
    mutationFn: () => api<{ notices: CountrySettingsNotice[] }>(`/api/countries/${country.id}/settings`, {
      method: 'PATCH',
      json: {
        settings: {
          applicationsOpen: f.applicationsOpen, applicationsPausedMessage: { en: f.pausedEn, ar: f.pausedAr }, invitationExpiryDays: num(f.invitationExpiryDays),
          quietStart: f.quietStart, quietEnd: f.quietEnd, fallbackHours: num(f.fallbackHours), monthlyBudgetUsd: f.monthlyBudgetUsd.trim() === '' ? null : num(f.monthlyBudgetUsd),
          warnPercent: num(f.warnPercent), hourlyCap: num(f.hourlyCap), messagingPaused: f.messagingPaused, digitalIdOnApproval: f.digitalIdOnApproval,
          spouseCards: f.spouseCards, familyEmailAllowed: f.familyEmailAllowed, familyEmailWordingApproved: f.familyEmailWordingApproved, helpline: f.helpline.trim(),
          postalAddress: f.postalAddress.trim(), contactEmail: f.contactEmail.trim(), privacyUrl: f.privacyUrl.trim(), termsUrl: f.termsUrl.trim(), idDisplay: f.idDisplay,
        },
      },
    }),
    onSuccess: async (r) => {
      setNotices(r.notices ?? []);
      await qc.invalidateQueries({ queryKey: ['countries'] });
    },
  });
  const submit = () => {
    setNotices(null);
    save.mutate();
  };
  const id = (k: string) => `cm-${country.id}-${k}`;
  const check = (k: 'applicationsOpen' | 'messagingPaused' | 'digitalIdOnApproval' | 'spouseCards' | 'familyEmailAllowed' | 'familyEmailWordingApproved', label: string, hint?: string) => (
    <div className="ct-check-row">
      <label className="ct-check">
        <input type="checkbox" checked={f[k]} aria-describedby={hint ? id(`${k}-hint`) : undefined} onChange={(e) => set(k, e.target.checked)} />
        <span>{label}</span>
      </label>
      {hint && <small id={id(`${k}-hint`)} className="ct-hint">{hint}</small>}
    </div>
  );
  return (
    <form className="ct-reach" aria-label={t('countries.reach.title')} onSubmit={(e) => { e.preventDefault(); submit(); }}>
      <h3>{t('countries.reach.title')}</h3>
      <p className="ct-hint">{t('countries.reach.intro')}</p>

      <fieldset className="ct-group">
        <legend>{t('countries.reach.publicApply')}</legend>
        {check('applicationsOpen', t('countries.reach.applicationsOpen'))}
        <div className="grid">
          <Field id={id('pausedEn')} label={t('countries.reach.pausedEn')}>{(i) => <input id={i} dir="ltr" value={f.pausedEn} onChange={(e) => set('pausedEn', e.target.value)} />}</Field>
          <Field id={id('pausedAr')} label={t('countries.reach.pausedAr')}>{(i) => <input id={i} dir="rtl" value={f.pausedAr} onChange={(e) => set('pausedAr', e.target.value)} />}</Field>
        </div>
        <div className="grid">
          <Field id={id('expiry')} label={t('countries.reach.invitationExpiryDays')}>{(i) => <NumberInput id={i} value={f.invitationExpiryDays} onValueChange={(v) => set('invitationExpiryDays', v)} />}</Field>
          <Field id={id('helpline')} label={t('countries.reach.helpline')}>{(i) => <input id={i} dir="ltr" value={f.helpline} onChange={(e) => set('helpline', e.target.value)} />}</Field>
        </div>
        <p className="ct-hint">{t('countries.reach.helplineHint')}</p>
      </fieldset>

      <fieldset className="ct-group">
        <legend>{t('countries.reach.sending')}</legend>
        {check('messagingPaused', t('countries.reach.messagingPaused'), t('countries.reach.messagingPausedHint'))}
        <div className="grid">
          <Field id={id('quietStart')} label={t('countries.reach.quietStart')}>{(i) => <input id={i} type="time" dir="ltr" value={f.quietStart} onChange={(e) => set('quietStart', e.target.value)} />}</Field>
          <Field id={id('quietEnd')} label={t('countries.reach.quietEnd')}>{(i) => <input id={i} type="time" dir="ltr" value={f.quietEnd} onChange={(e) => set('quietEnd', e.target.value)} />}</Field>
          <Field id={id('fallback')} label={t('countries.reach.fallbackHours')}>{(i) => <NumberInput id={i} value={f.fallbackHours} onValueChange={(v) => set('fallbackHours', v)} />}</Field>
          <Field id={id('cap')} label={t('countries.reach.hourlyCap')}>{(i) => <NumberInput id={i} value={f.hourlyCap} onValueChange={(v) => set('hourlyCap', v)} />}</Field>
        </div>
        <p className="ct-hint">{t('countries.reach.quietHint')}</p>
        <div className="grid">
          <Field id={id('budget')} label={t('countries.reach.monthlyBudgetUsd')}>{(i) => <NumberInput id={i} value={f.monthlyBudgetUsd} onValueChange={(v) => set('monthlyBudgetUsd', v)} />}</Field>
          <Field id={id('warn')} label={t('countries.reach.warnPercent')}>{(i) => <NumberInput id={i} value={f.warnPercent} onValueChange={(v) => set('warnPercent', v)} />}</Field>
        </div>
      </fieldset>

      <fieldset className="ct-group">
        <legend>{t('countries.reach.familyEmail')}</legend>
        {check('familyEmailAllowed', t('countries.reach.familyEmailAllowed'))}
        {check('familyEmailWordingApproved', t('countries.reach.familyEmailWordingApproved'), t('countries.reach.familyEmailWordingApprovedHint'))}
        <div className="grid">
          <Field id={id('postal')} label={t('countries.reach.postalAddress')}>{(i) => <input id={i} dir="auto" value={f.postalAddress} onChange={(e) => set('postalAddress', e.target.value)} />}</Field>
          <Field id={id('email')} label={t('countries.reach.contactEmail')}>{(i) => <input id={i} type="email" dir="ltr" value={f.contactEmail} onChange={(e) => set('contactEmail', e.target.value)} />}</Field>
          <Field id={id('privacy')} label={t('countries.reach.privacyUrl')}>{(i) => <input id={i} type="url" dir="ltr" placeholder="https://" value={f.privacyUrl} onChange={(e) => set('privacyUrl', e.target.value)} />}</Field>
          <Field id={id('terms')} label={t('countries.reach.termsUrl')}>{(i) => <input id={i} type="url" dir="ltr" placeholder="https://" value={f.termsUrl} onChange={(e) => set('termsUrl', e.target.value)} />}</Field>
        </div>
        <p className="ct-hint">{t('countries.reach.familyEmailHint')}</p>
      </fieldset>

      <fieldset className="ct-group">
        <legend>{t('countries.reach.digitalId')}</legend>
        {check('digitalIdOnApproval', t('countries.reach.digitalIdOnApproval'))}
        {check('spouseCards', t('countries.reach.spouseCards'), t('countries.reach.spouseCardsHint'))}
        <p className="ct-hint">{t('countries.reach.idDisplay')}</p>
        {ID_DISPLAY.map((k) => (
          <label key={k} className="ct-check">
            <input type="checkbox" checked={f.idDisplay[k]} onChange={(e) => setF((p) => ({ ...p, idDisplay: { ...p.idDisplay, [k]: e.target.checked } }))} />
            <span>{t(`countries.reach.idShow.${k}`)}</span>
          </label>
        ))}
      </fieldset>

      <div className="ct-actions"><button type="submit" className="primary" disabled={save.isPending}>{t('countries.reach.save')}</button></div>
      {save.isError && <Notice kind="error">{apiErrorText(save.error, t)}</Notice>}
      {notices && <Notice kind="ok">{t('countries.reach.saved')}</Notice>}
      {notices?.map((n) => <Notice key={n.code} kind="ok">{t(`countries.reach.notices.${n.code}`, n.params)}</Notice>)}
    </form>
  );
}
