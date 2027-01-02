import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { CURRENCY_CODES } from '@bms/shared';
import { api } from '../../api/client';
import { apiErrorText } from '../../api/error-text';
import type { CountryRow } from '../../api/hooks';
import { Field, Notice } from '../../ui/Field';
import { PHONE_CODE } from './setting-values';

const ZONES = Intl.supportedValuesOf('timeZone');
const EMPTY = { nameEn: '', nameAr: '', code: '', currency: '', phoneCode: '', timeZone: '' };
type Form = typeof EMPTY;

/** What is wrong with each part, as the i18n key that says it. */
function problems(f: Form): Partial<Record<keyof Form, string>> {
  const out: Partial<Record<keyof Form, string>> = {};
  for (const k of Object.keys(EMPTY) as Array<keyof Form>) if (!f[k].trim()) out[k] = 'countries.add.required';
  if (!out.code && !/^[A-Za-z]{2}$/.test(f.code.trim())) out.code = 'countries.add.codeBad';
  if (!out.phoneCode && !PHONE_CODE.test(f.phoneCode.trim())) out.phoneCode = 'countries.one.phoneCodeBad';
  return out;
}

/** "Add country" (CountrySettings.dc.html has the button only). The rest of a country's settings start at their defaults. */
export function AddCountry({ onDone, onCancel }: { onDone: (id: string) => void; onCancel: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [f, setF] = useState(EMPTY);
  const [tried, setTried] = useState(false);
  const bad = problems(f);
  const add = useMutation({
    mutationFn: () => api<CountryRow>('/api/countries', { json: { ...f, code: f.code.trim().toUpperCase(), phoneCode: f.phoneCode.trim() } }),
    onSuccess: async (c) => {
      // what the person may do in it comes with /me
      await Promise.all([qc.invalidateQueries({ queryKey: ['countries'] }), qc.invalidateQueries({ queryKey: ['me'] })]);
      onDone(c.id);
    },
  });
  const submit = (e: FormEvent) => { e.preventDefault(); setTried(true); if (Object.keys(bad).length === 0) add.mutate(); };
  const field = (k: keyof Form) => ({ id: `ca-${k}`, required: true, error: tried && bad[k] ? t(bad[k]!) : undefined });
  const input = (k: keyof Form, dir: 'ltr' | 'rtl') => ({ value: f[k], dir, onChange: (e: { target: { value: string } }) => { add.reset(); setF((p) => ({ ...p, [k]: e.target.value })); } });
  return (
    <form className="card" aria-labelledby="ca-title" noValidate onSubmit={submit}>
      <h2 id="ca-title">{t('countries.add.title')}</h2>
      <p className="ct-hint">{t('countries.add.hint')}</p>
      <div className="ct-fields ct-fields-3">
        <Field {...field('nameAr')} label={t('countries.add.nameAr')}>{(i, a) => <input id={i} {...a} {...input('nameAr', 'rtl')} />}</Field>
        <Field {...field('nameEn')} label={t('countries.add.nameEn')}>{(i, a) => <input id={i} {...a} {...input('nameEn', 'ltr')} />}</Field>
        <Field {...field('code')} label={t('countries.add.code')}>{(i, a) => <input id={i} maxLength={2} placeholder="JO" {...a} {...input('code', 'ltr')} />}</Field>
        <Field {...field('phoneCode')} label={t('countries.phoneCode')}>{(i, a) => <input id={i} placeholder="+962" {...a} {...input('phoneCode', 'ltr')} />}</Field>
        <Field {...field('currency')} label={t('countries.one.localCurrency')}>{(i, a) => (
          <select id={i} {...a} value={f.currency} onChange={(e) => setF((p) => ({ ...p, currency: e.target.value }))}>
            <option value="">{t('intake.choose')}</option>
            {CURRENCY_CODES.map((c) => <option key={c} value={c}>{t(`assistance.currencies.${c}`)}</option>)}
          </select>
        )}</Field>
        <Field {...field('timeZone')} label={t('countries.timeZone')}>{(i, a) => (
          <select id={i} {...a} value={f.timeZone} onChange={(e) => setF((p) => ({ ...p, timeZone: e.target.value }))}>
            <option value="">{t('intake.choose')}</option>
            {ZONES.map((z) => <option key={z} value={z}>{z}</option>)}
          </select>
        )}</Field>
      </div>
      {add.error && <Notice kind="error">{apiErrorText(add.error, t)}</Notice>}
      <div className="ct-save">
        <button type="button" onClick={onCancel}>{t('common.cancel')}</button>
        <button type="submit" className="primary" disabled={add.isPending}>{t('countries.add.save')}</button>
      </div>
    </form>
  );
}
