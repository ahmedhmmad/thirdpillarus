import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { RETENTION_KEYS, RETENTION_LIMITS, retentionSettings, type RetentionKey } from '@bms/shared';
import { api } from '../../api/client';
import { apiErrorText, refusal } from '../../api/error-text';
import type { CountryRow } from '../../api/hooks';
import { Field, Notice } from '../../ui/Field';
import { NumberInput } from '../../ui/inputs';
import { Ltr } from '../../ui/Ltr';

/** How long this country keeps the data of rejected applications and of unfinished ones (`country_settings`). The nightly job deletes what is older. */
export function RetentionSettings({ country }: { country: CountryRow }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [form, setForm] = useState<Record<RetentionKey, string>>(() => {
    const saved = retentionSettings(country.settings);
    return { purgeDeniedMonths: String(saved.purgeDeniedMonths), purgeDraftDays: String(saved.purgeDraftDays) };
  });
  const save = useMutation({
    // anything that is not a number goes as typed, so the refusal names the setting
    mutationFn: () => api(`/api/countries/${country.id}/settings`, {
      method: 'PATCH',
      json: { settings: Object.fromEntries(RETENTION_KEYS.map((k) => [k, form[k].trim() !== '' && Number.isFinite(Number(form[k])) ? Number(form[k]) : form[k]])) },
    }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['countries'] }),
  });
  const id = (k: string) => `cr-${country.id}-${k}`;
  const refused = save.isError ? refusal(save.error).vars.setting : undefined;
  return (
    <form className="ct-reach" aria-label={t('countries.retention.title')} onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      <h3>{t('countries.retention.title')}</h3>
      <p className="ct-hint">{t('countries.retention.intro')}</p>
      <div className="grid">
        {RETENTION_KEYS.map((k) => (
          <Field key={k} id={id(k)} label={t(`countries.retention.${k}`)}>
            {(i) => (
              <>
                <NumberInput id={i} value={form[k]} aria-describedby={id(`${k}-hint`)} onValueChange={(v) => { save.reset(); setForm((f) => ({ ...f, [k]: v })); }} />
                <small id={id(`${k}-hint`)} className="ct-hint">{t('countries.alerts.default', { value: '' })}<Ltr>{RETENTION_LIMITS[k].default}</Ltr></small>
              </>
            )}
          </Field>
        ))}
      </div>
      <div className="ct-actions"><button type="submit" className="primary" disabled={save.isPending}>{t('countries.retention.save')}</button></div>
      {save.isError && <Notice kind="error">{apiErrorText(save.error, t, refused ? { setting: t(`countries.retention.${refused}`, { defaultValue: refused }) } : {})}</Notice>}
      {save.isSuccess && <Notice kind="ok">{t('countries.retention.saved')}</Notice>}
    </form>
  );
}
