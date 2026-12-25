import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ALERT_LIMIT_KEYS, MisuseSettingsSchema, misuseSettings, type MisuseSettings } from '@bms/shared';
import { api } from '../../api/client';
import { apiErrorText, refusal } from '../../api/error-text';
import type { CountryRow } from '../../api/hooks';
import { Field, Notice } from '../../ui/Field';
import { NumberInput } from '../../ui/inputs';
import { Ltr } from '../../ui/Ltr';

const DEFAULTS = MisuseSettingsSchema.parse({});
const HOURS = ['workStart', 'workEnd'] as const;
type Key = keyof MisuseSettings;

/** When System Admins are told that one person opened, exported or showed unusually much in this country (`country_settings`). One save writes every value. */
export function AlertSettings({ country }: { country: CountryRow }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [form, setForm] = useState<Record<Key, string>>(() => Object.fromEntries(Object.entries(misuseSettings(country.settings)).map(([k, v]) => [k, String(v)])) as Record<Key, string>);
  const set = (k: Key, v: string) => { save.reset(); setForm((f) => ({ ...f, [k]: v })); };
  const save = useMutation({
    // anything that is not a number goes as typed, so the refusal names the setting
    mutationFn: () => api(`/api/countries/${country.id}/settings`, {
      method: 'PATCH',
      json: { settings: { ...form, ...Object.fromEntries(ALERT_LIMIT_KEYS.map((k) => [k, form[k].trim() !== '' && Number.isFinite(Number(form[k])) ? Number(form[k]) : form[k]])) } },
    }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['countries'] }),
  });
  const id = (k: string) => `ca-${country.id}-${k}`;
  const hint = (k: Key) => <small id={id(`${k}-hint`)} className="ct-hint">{t('countries.alerts.default', { value: '' })}<Ltr>{DEFAULTS[k]}</Ltr></small>;
  const refused = save.isError ? refusal(save.error).vars.setting : undefined;
  return (
    <form className="ct-reach" aria-label={t('countries.alerts.title')} onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      <h3>{t('countries.alerts.title')}</h3>
      <p className="ct-hint">{t('countries.alerts.intro')}</p>
      <div className="grid">
        {ALERT_LIMIT_KEYS.map((k) => (
          <Field key={k} id={id(k)} label={t(`countries.alerts.${k}`)}>
            {(i) => <><NumberInput id={i} value={form[k]} aria-describedby={id(`${k}-hint`)} onValueChange={(v) => set(k, v)} />{hint(k)}</>}
          </Field>
        ))}
        {HOURS.map((k) => (
          <Field key={k} id={id(k)} label={t(`countries.alerts.${k}`)}>
            {(i) => <><input id={i} type="time" dir="ltr" value={form[k]} aria-describedby={id(`${k}-hint`)} onChange={(e) => set(k, e.target.value)} />{hint(k)}</>}
          </Field>
        ))}
      </div>
      <p className="ct-hint">{t('countries.alerts.hoursHint')}</p>
      <div className="ct-actions"><button type="submit" className="primary" disabled={save.isPending}>{t('countries.alerts.save')}</button></div>
      {save.isError && <Notice kind="error">{apiErrorText(save.error, t, refused ? { setting: t(`countries.alerts.${refused}`, { defaultValue: refused }) } : {})}</Notice>}
      {save.isSuccess && <Notice kind="ok">{t('countries.alerts.saved')}</Notice>}
    </form>
  );
}
