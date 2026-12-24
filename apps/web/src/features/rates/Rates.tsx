import { useMutation, useQuery } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CURRENCY_CODES, metalToUsdPerGram24k } from '@bms/shared';
import { api } from '../../api/client';
import { apiErrorText, refusal } from '../../api/error-text';
import { formatDay, type Lang } from '../../i18n/format';
import { Field, Notice } from '../../ui/Field';
import { Ltr } from '../../ui/Ltr';
import { PageHeader } from '../../ui/PageHeader';
import { NumberInput, TextInput } from '../../ui/inputs';
import { initialScope } from '../../app/workspace-model';
import { useWorkspace } from '../../app/workspace';
import { countriesWith, useMe } from '../auth/me';
import './rates.css';

const today = () => new Date().toISOString().slice(0, 10);

/** Half-up rounding of a non-negative decimal string to `dp` places, without floats. */
export function roundDecimal(s: string, dp: number): string {
  const [int = '0', frac = ''] = s.split('.');
  const padded = frac.padEnd(dp + 1, '0');
  const n = BigInt(int + padded.slice(0, dp)) + (padded.charCodeAt(dp) >= 53 ? 1n : 0n);
  const digits = n.toString().padStart(dp + 1, '0');
  return dp === 0 ? digits : `${digits.slice(0, -dp)}.${digits.slice(-dp)}`;
}

/** The params each refusal text (rates.err.<code>) needs. */
const ERROR_PARAMS: Record<string, string[]> = {
  large_change: ['currency', 'percent', 'since'],
  ratio_warning: ['ratio'],
  ratio_blocked: ['ratio'],
  out_of_range: ['currency', 'value', 'min', 'max'],
  metal_missing: ['currency'],
  missing_fx: ['currency'],
  invalid_rate: [],
};

const rateName = (code: string, t: TFunction): string => (code === 'XAU' ? t('rates.gold') : code === 'XAG' ? t('rates.silver') : code);

/** Why a rate was not saved or the day not confirmed. An older API sends no params: then the general text for the status. */
function rateErrorText(e: unknown, t: TFunction, lang: Lang): string {
  const { code, vars } = refusal(e);
  const needs = code ? ERROR_PARAMS[code] : undefined;
  if (!needs?.every((p) => vars[p])) return apiErrorText(e, t);
  return t(`rates.err.${code}`, { ...vars, name: rateName(vars.currency ?? '', t), since: vars.since ? formatDay(vars.since, lang) : '' });
}

const NON_USD = CURRENCY_CODES.filter((c) => c !== 'USD');

function RateForm({ countryIds }: { countryIds: Array<{ countryId: string; code: string }> }) {
  const { t, i18n } = useTranslation();
  const lang: Lang = i18n.language === 'ar' ? 'ar' : 'en';
  // 'global' stores country_id = null; otherwise a country-specific metal rate. Permission scope is always a country the user holds `rates` in.
  // It starts at the workspace country only as ruling A allows (initialScope); otherwise 'global'.
  const me = useMe().data;
  const ws = useWorkspace().value;
  const [scope, setScope] = useState<string>(() => initialScope(me, ws, countryIds));
  const countryId = scope === 'global' ? countryIds[0]!.countryId : scope;
  const [type, setType] = useState<'metal' | 'currency'>('metal');
  const [date, setDate] = useState(today());
  const [metal, setMetal] = useState<'XAU' | 'XAG'>('XAU');
  const [karatChoice, setKarat] = useState<24 | 21 | 18>(21);
  const karat = metal === 'XAG' ? 24 : karatChoice; // silver has no karat
  const [unit, setUnit] = useState<'gram' | 'troy_ounce'>('gram');
  const [price, setPrice] = useState('');
  const [priceCurrency, setPriceCurrency] = useState<string>('EGP');
  const [currency, setCurrency] = useState<string>(NON_USD[0]!);
  const [usdPerUnit, setUsdPerUnit] = useState('');
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  // The reasons the server asked for: 'ratio' or a currency code. It names one problem at a time, so they add up.
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const headers = { 'x-country-id': countryId };

  // The latest confirmed rate for the quote currency converts the local price to USD for the preview.
  const fx = useQuery({
    queryKey: ['rate-for', priceCurrency, date, countryId],
    enabled: type === 'metal',
    queryFn: () => api<{ usdPerUnit: string } | null>(`/api/rates/for?currency=${priceCurrency}&date=${date}`, { headers }),
  });
  const preview = useMemo(() => {
    if (type !== 'metal' || !/^\d+(\.\d+)?$/.test(price) || Number(price) === 0) return null;
    if (!fx.data) return null;
    try {
      return metalToUsdPerGram24k({ price, currency: priceCurrency as never, unit, karat, usdPerUnit: fx.data.usdPerUnit });
    } catch {
      return null;
    }
  }, [type, price, priceCurrency, unit, karat, fx.data]);

  const save = useMutation({
    mutationFn: () =>
      api('/api/rates', {
        headers,
        json: type === 'metal'
          ? { rateDate: date, currency: metal, source: 'manual', ...(scope !== 'global' ? { countryId: scope } : {}), metal: { price, priceCurrency, unit, karat } }
          : { rateDate: date, currency, source: 'manual', usdPerUnit },
      }),
    onSuccess: () => {
      setReasons({}); // written for the old price
      setMsg({ kind: 'ok', text: t('rates.saved') });
    },
  });
  const confirmScope = type === 'metal' && scope !== 'global' ? scope : null;
  const confirm = useMutation({
    mutationFn: () => api<{ ok: true; confirmed?: number }>('/api/rates/confirm-day', {
      headers,
      json: { date, ...(confirmScope ? { countryId: confirmScope } : {}), ...(Object.keys(reasons).length ? { reasons } : {}) },
    }),
    onSuccess: (res) => {
      setReasons({});
      const scopeName = countryIds.find((c) => c.countryId === confirmScope)?.code ?? t('rates.global');
      setMsg(res.confirmed === 0
        ? { kind: 'error', text: t('rates.nothingToConfirm', { date: formatDay(date, lang), scope: scopeName }) }
        : { kind: 'ok', text: t('rates.confirmed') });
    },
    onError: (e) => {
      const r = refusal(e);
      const key = r.code === 'ratio_warning' ? 'ratio' : r.code === 'large_change' ? r.vars.currency : undefined;
      if (key) setReasons((x) => ({ ...x, [key]: x[key] ?? '' }));
    },
  });
  const canSave = type === 'metal' ? Boolean(price) : Boolean(usdPerUnit);
  // Locked while a request runs, so a late answer is never about another day or scope.
  const busy = save.isPending || confirm.isPending;
  const canConfirm = !busy && Object.values(reasons).every((r) => r.trim());
  const runConfirm = () => { setMsg(null); save.reset(); confirm.mutate(); };
  /** Another day or scope: what was said about the last one no longer applies. */
  const startOver = () => { setReasons({}); setMsg(null); save.reset(); confirm.reset(); };

  return (
    <form className="card rt-form" onSubmit={(e) => { e.preventDefault(); setMsg(null); confirm.reset(); save.mutate(); }}>
      <div className="grid">
        <Field id="r-type" label={t('rates.type')}>
          {(id) => (
            <select id={id} value={type} disabled={busy} onChange={(e) => { setType(e.target.value as 'metal' | 'currency'); startOver(); }}>
              <option value="metal">{t('rates.typeMetal')}</option>
              <option value="currency">{t('rates.typeCurrency')}</option>
            </select>
          )}
        </Field>
        {type === 'metal' && (
          <Field id="r-scope" label={t('rates.scope')}>
            {(id) => (
              <select id={id} value={scope} disabled={busy} onChange={(e) => { setScope(e.target.value); startOver(); }}>
                <option value="global">{t('rates.global')}</option>
                {countryIds.map((c) => <option key={c.countryId} value={c.countryId}>{c.code}</option>)}
              </select>
            )}
          </Field>
        )}
        <Field id="r-date" label={t('rates.date')}>{(id) => <input id={id} type="date" dir="ltr" value={date} disabled={busy} onChange={(e) => { setDate(e.target.value); startOver(); }} />}</Field>
        {type === 'metal' ? (
          <>
            <Field id="r-metal" label={t('rates.metal')}>
              {(id) => <select id={id} value={metal} onChange={(e) => setMetal(e.target.value as 'XAU' | 'XAG')}><option value="XAU">{t('rates.gold')}</option><option value="XAG">{t('rates.silver')}</option></select>}
            </Field>
            {metal === 'XAU' && <Field id="r-karat" label={t('rates.karat')}>
              {(id) => <select id={id} dir="ltr" value={karat} onChange={(e) => setKarat(Number(e.target.value) as 24 | 21 | 18)}><option value={24}>24</option><option value={21}>21</option><option value={18}>18</option></select>}
            </Field>}
            <Field id="r-unit" label={t('rates.unit')}>
              {(id) => <select id={id} value={unit} onChange={(e) => setUnit(e.target.value as 'gram' | 'troy_ounce')}><option value="gram">{t('rates.perGram')}</option><option value="troy_ounce">{t('rates.perOunce')}</option></select>}
            </Field>
            <Field id="r-price" label={metal === 'XAU'
              ? t('rates.priceLabel', { unit: t(unit === 'gram' ? 'rates.perGram' : 'rates.perOunce').toLowerCase(), karat })
              : t('rates.priceLabelSilver', { unit: t(unit === 'gram' ? 'rates.perGram' : 'rates.perOunce').toLowerCase() })}>
              {(id) => <NumberInput id={id} value={price} onValueChange={setPrice} />}
            </Field>
            <Field id="r-pc" label={t('rates.priceCurrency')}>
              {(id) => <select id={id} dir="ltr" value={priceCurrency} onChange={(e) => setPriceCurrency(e.target.value)}>{[...NON_USD, 'USD'].map((c) => <option key={c}>{c}</option>)}</select>}
            </Field>
          </>
        ) : (
          <>
            <Field id="r-cur" label={t('rates.currency')}>
              {(id) => <select id={id} dir="ltr" value={currency} onChange={(e) => setCurrency(e.target.value)}>{NON_USD.map((c) => <option key={c}>{c}</option>)}</select>}
            </Field>
            <Field id="r-usd" label={t('rates.usdPerUnit')}>{(id) => <NumberInput id={id} value={usdPerUnit} onValueChange={setUsdPerUnit} />}</Field>
          </>
        )}
      </div>

      {type === 'metal' && (
        <div className="tile rt-preview" aria-live="polite">
          <span className="label">{t('rates.preview')}</span>
          <p>{t(metal === 'XAU' ? 'rates.usdPerGram' : 'rates.usdPerGramSilver')}: <strong className="rt-figure" data-testid="usd-per-gram">{preview ? <Ltr>{roundDecimal(preview, 2)}</Ltr> : '-'}</strong></p>
          {priceCurrency !== 'USD' && fx.isSuccess && !fx.data && <Notice kind="error">{t('rates.noFx', { currency: priceCurrency })}</Notice>}
          <p data-testid="nisab-preview">{t('rates.nisab')}: {t('rates.nisabNotSet')}</p>
        </div>
      )}

      {Object.entries(reasons).map(([key, value]) => (
        <Field key={key} id={`r-reason-${key}`} label={key === 'ratio' ? t('rates.reasonRatio') : t('rates.reasonFor', { name: rateName(key, t) })} required>
          {(id, a11y) => (
            <TextInput
              id={id} {...a11y} value={value} disabled={confirm.isPending}
              onValueChange={(v) => setReasons((x) => ({ ...x, [key]: v }))}
              onKeyDown={(e) => {
                if (e.key !== 'Enter') return;
                e.preventDefault(); // Enter would submit the form, which saves a rate
                if (canConfirm) runConfirm();
              }}
            />
          )}
        </Field>
      ))}

      <div className="rt-actions">
      <button type="submit" className="primary" disabled={!canSave || busy}>{t('rates.save')}</button>
      <button type="button" className="neutral" disabled={!canConfirm} onClick={runConfirm}>{t('rates.confirmDay')}</button>
      </div>
      {(save.isError || confirm.isError) && <Notice kind="error">{rateErrorText(save.error ?? confirm.error, t, lang)}</Notice>}
      {msg && !save.isError && !confirm.isError && <Notice kind={msg.kind}>{msg.text}</Notice>}
    </form>
  );
}

export function Rates() {
  const { t } = useTranslation();
  const me = useMe().data;
  const allowed = countriesWith(me, 'rates');
  return (
    <section>
      <PageHeader eyebrow={t('nav.admin')} title={t('rates.title')} />
      {allowed.length === 0 ? <p>{t('rates.noPermission')}</p> : <RateForm countryIds={allowed} />}
    </section>
  );
}
