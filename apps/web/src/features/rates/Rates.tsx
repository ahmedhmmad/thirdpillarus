import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CURRENCY_CODES, metalToUsdPerGram24k, Money, nisabUsdMinor } from '@bms/shared';
import { api } from '../../api/client';
import { nameFor, useCountries } from '../../api/hooks';
import { apiErrorText, refusal } from '../../api/error-text';
import { formatDay, formatMoney, type Lang } from '../../i18n/format';
import { Badge } from '../../ui/Badge';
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
  open_distributions: ['currencies', 'refs', 'handovers'],
  feed_off: [], feed_key: [], feed_limit: [], feed_unavailable: [],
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

interface NisabBasis { metal: 'XAU' | 'XAG'; grams: string; priceSource: 'global' | 'local'; usdPerGram: string | null }
interface CountryNisab { countryId: string; nisab: NisabBasis | null }

interface FetchedRates {
  date: string;
  rates: Array<{ currency: string; usdPerUnit: string; status: 'proposed' | 'confirmed'; inUse: string | null }>;
  missing: string[];
}

const isMetal = (code: string) => code === 'XAU' || code === 'XAG';

/** What the price service sent, next to what is in use now, and what confirming does. */
function FetchedPrices({ data, lang }: { data: FetchedRates; lang: Lang }) {
  const { t } = useTranslation();
  const figure = (code: string, v: string) => <Ltr>{roundDecimal(v, isMetal(code) ? 2 : 6)}</Ltr>;
  const unit = (code: string) => t(code === 'XAU' ? 'rates.fetch.perGram' : code === 'XAG' ? 'rates.fetch.perGramSilver' : 'rates.fetch.perUnit');
  return (
    <>
      <div className="table-wrap" tabIndex={0} role="region" aria-labelledby="rt-fetched">
        <table className="table">
          <caption id="rt-fetched" className="rt-caption">{t('rates.fetch.date', { date: formatDay(data.date, lang) })}</caption>
          <thead><tr>
            <th scope="col">{t('rates.fetch.item')}</th><th scope="col" className="num">{t('rates.fetch.fetched')}</th>
            <th scope="col" className="num">{t('rates.fetch.inUse')}</th><th scope="col">{t('rates.fetch.status')}</th>
          </tr></thead>
          <tbody>
            {data.rates.map((r) => (
              <tr key={r.currency}>
                <td>{rateName(r.currency, t)} <span className="rt-unit">{unit(r.currency)}</span></td>
                <td className="num">{figure(r.currency, r.usdPerUnit)}</td>
                <td className="num">{r.inUse ? figure(r.currency, r.inUse) : t('rates.fetch.none')}</td>
                <td><Badge tone={r.status === 'confirmed' ? 'success' : 'warn'} compact>{t(r.status === 'confirmed' ? 'rates.fetch.confirmed' : 'rates.fetch.waiting')}</Badge></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {data.missing.length > 0 && <Notice kind="error">{t('rates.fetch.missing', { names: data.missing.map((c) => rateName(c, t)).join(lang === 'ar' ? '، ' : ', ') })}</Notice>}
      {data.rates.some((r) => r.status === 'proposed') && <p className="rt-effect"><strong>{t('rates.fetch.effectTitle')}:</strong> {t('rates.fetch.effect')}</p>}
    </>
  );
}

/** The nisab in force in each of the user's countries: one line when it is the same everywhere. What is missing says who adds it, and where. */
function NisabNow({ rows, name, lang }: { rows: CountryNisab[]; name: (countryId: string) => string; lang: Lang }) {
  const { t } = useTranslation();
  const groups = new Map<string, CountryNisab[]>();
  for (const r of rows) groups.set(JSON.stringify(r.nisab), [...(groups.get(JSON.stringify(r.nisab)) ?? []), r]);
  return (
    <div className="tile rt-preview" data-testid="nisab-now">
      {[...groups.values()].map((g) => {
        const n = g[0]!.nisab;
        const label = groups.size === 1 ? t('rates.nisabNow') : t('rates.nisabFor', { countries: g.map((r) => name(r.countryId)).join(lang === 'ar' ? '، ' : ', ') });
        return (
          <p key={g[0]!.countryId}>
            {label}: {!n ? t('rates.nisabNotSet')
              : n.usdPerGram ? <NisabAmount basis={n} usdPerGram={n.usdPerGram} lang={lang} />
              : <>{t('rates.nisabNoPrice')} ({t('rates.nisabOf', { grams: n.grams, metal: rateName(n.metal, t) })}). {t(n.priceSource === 'local' ? 'rates.nisabLocal' : 'rates.nisabConfirm')}</>}
          </p>
        );
      })}
    </div>
  );
}

function NisabAmount({ basis, usdPerGram, lang }: { basis: NisabBasis; usdPerGram: string; lang: Lang }) {
  const { t } = useTranslation();
  return <><strong className="rt-figure"><Ltr>{formatMoney(Money.fromMinor(nisabUsdMinor(basis.grams, usdPerGram), 'USD'), lang)}</Ltr></strong> ({t('rates.nisabOf', { grams: basis.grams, metal: rateName(basis.metal, t) })})</>;
}

function RateForm({ countryIds }: { countryIds: Array<{ countryId: string; code: string }> }) {
  const { t, i18n } = useTranslation();
  const lang: Lang = i18n.language === 'ar' ? 'ar' : 'en';
  // 'global' stores country_id = null; otherwise a country-specific metal rate. Permission scope is always a country the user holds `rates` in.
  // It starts at the workspace country only as ruling A allows (initialScope); otherwise 'global'.
  const me = useMe().data;
  const ws = useWorkspace().value;
  const [scope, setScope] = useState<string>(() => initialScope(me, ws, countryIds));
  const countryId = scope === 'global' ? countryIds[0]!.countryId : scope;
  const countryRows = useCountries().data?.items ?? [];
  const countryName = (id: string): string => {
    const row = countryRows.find((c) => c.id === id);
    return row ? nameFor(row, lang) : countryIds.find((c) => c.countryId === id)?.code ?? '';
  };
  const [open, setOpen] = useState(false); // the form for a typed price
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
  const [fetched, setFetched] = useState<FetchedRates | null>(null);
  // What the server asked for: 'ratio' or a currency code (a written reason), or 'distributions' (the refs it named, once agreed).
  // It names one problem at a time, so they add up.
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const headers = { 'x-country-id': countryId };

  // The latest confirmed rate for the quote currency converts the local price to USD for the preview. Asked for once a price is typed: opening
  // the page needs only the nisab. A price in US dollars needs none.
  const fx = useQuery({
    queryKey: ['rate-for', priceCurrency, date, countryId],
    enabled: type === 'metal' && price !== '' && priceCurrency !== 'USD',
    queryFn: () => api<{ usdPerUnit: string } | null>(`/api/rates/for?currency=${priceCurrency}&date=${date}`, { headers }),
  });
  const preview = useMemo(() => {
    if (type !== 'metal' || !/^\d+(\.\d+)?$/.test(price) || Number(price) === 0) return null;
    if (priceCurrency !== 'USD' && !fx.data) return null;
    try {
      return metalToUsdPerGram24k({ price, currency: priceCurrency as never, unit, karat, ...(priceCurrency !== 'USD' && fx.data ? { usdPerUnit: fx.data.usdPerUnit } : {}) });
    } catch {
      return null;
    }
  }, [type, price, priceCurrency, unit, karat, fx.data]);

  // What the nisab is worked out from in each country. Confirming a day refreshes it.
  const qc = useQueryClient();
  const basis = useQuery({
    queryKey: ['nisab-basis'],
    queryFn: () => api<{ countries: CountryNisab[] }>('/api/rates/nisab', { headers }),
  });
  // A typed price moves the nisab only when it is the threshold metal's, in the scope the settings take prices from. One line per weight.
  const typedNisab = new Map((basis.data?.countries ?? []).flatMap(({ countryId: c, nisab: n }) =>
    n && n.metal === metal && (scope === 'global' ? n.priceSource === 'global' : n.priceSource === 'local' && c === scope) ? [[n.grams, n] as const] : []));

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
      setFetched(null); // the list may no longer be what is waiting
      setMsg({ kind: 'ok', text: t('rates.saved') });
    },
  });
  // With the form closed, its date and scope are not on the screen: then it is today, for all countries.
  const confirmScope = open && type === 'metal' && scope !== 'global' ? scope : null;
  const day = open || fetched ? date : today();
  const confirm = useMutation({
    mutationFn: () => api<{ ok: true; confirmed?: number }>('/api/rates/confirm-day', {
      headers,
      json: { date: day, ...(confirmScope ? { countryId: confirmScope } : {}), ...(Object.keys(reasons).length ? { reasons } : {}) },
    }),
    onSuccess: (res) => {
      setReasons({});
      void qc.invalidateQueries({ queryKey: ['nisab-basis'] });
      void qc.invalidateQueries({ queryKey: ['rate-for'] });
      if (confirmScope === null) setFetched((f) => f && f.date === day ? { ...f, rates: f.rates.map((r) => ({ ...r, status: 'confirmed', inUse: r.usdPerUnit })) } : f);
      const scopeName = confirmScope ? countryName(confirmScope) : t('rates.global');
      setMsg(res.confirmed === 0
        ? { kind: 'error', text: t('rates.nothingToConfirm', { date: formatDay(day, lang), scope: scopeName }) }
        : { kind: 'ok', text: t('rates.confirmed') });
    },
    onError: (e) => {
      const r = refusal(e);
      const key = r.code === 'ratio_warning' ? 'ratio' : r.code === 'large_change' ? r.vars.currency : undefined;
      if (key) setReasons((x) => ({ ...x, [key]: x[key] ?? '' }));
      // never kept: a new list needs a new agreement
      if (r.code === 'open_distributions') setReasons((x) => ({ ...x, distributions: '' }));
    },
  });
  const openRefs = refusal(confirm.error).code === 'open_distributions' ? refusal(confirm.error).vars.refs ?? '' : reasons.distributions ?? '';
  const pull = useMutation({
    mutationFn: () => api<FetchedRates>('/api/rates/fetch', { method: 'POST', headers }),
    onMutate: () => { setFetched(null); startOver(); },
    onSuccess: (r) => {
      setFetched(r);
      // "Confirm the day's rates" then confirms exactly these
      setDate(r.date);
      setScope('global');
    },
  });
  const canSave = type === 'metal' ? Boolean(price) : Boolean(usdPerUnit);
  // Locked while a request runs, so a late answer is never about another day or scope.
  const busy = save.isPending || confirm.isPending || pull.isPending;
  const canConfirm = !busy && Object.values(reasons).every((r) => r.trim());
  const runConfirm = () => { setMsg(null); save.reset(); confirm.mutate(); };
  /** Another day or scope: what was said about the last one no longer applies. */
  const startOver = () => { setReasons({}); setMsg(null); save.reset(); confirm.reset(); };

  // Confirming stands next to the form only while that is open and no fetched prices are shown.
  const inForm = open && !fetched;
  const openDistributions = confirm.isError && refusal(confirm.error).code === 'open_distributions';
  const confirmError = confirm.isError && <Notice kind="error">{rateErrorText(confirm.error, t, lang)}</Notice>;
  const asked = (
    <>
      {Object.entries(reasons).filter(([key]) => key !== 'distributions').map(([key, value]) => (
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
      {openDistributions && confirmError /* above the box it is about */}
      {reasons.distributions !== undefined && (
        <label className="rt-agree">
          <input type="checkbox" checked={reasons.distributions !== ''} disabled={confirm.isPending}
            onChange={(e) => { const agreed = e.target.checked ? openRefs : ''; setReasons((x) => ({ ...x, distributions: agreed })); }} />
          <span>{t('rates.fetch.agree', { refs: openRefs })}</span>
        </label>
      )}
    </>
  );
  const confirmButton = <button type="button" className={fetched ? 'primary' : 'neutral'} disabled={!canConfirm} onClick={runConfirm}>{t('rates.confirmDay')}</button>;
  const answer = (
    <>
      {!openDistributions && confirmError}
      {msg && !save.isError && !confirm.isError && <Notice kind={msg.kind}>{msg.text}</Notice>}
    </>
  );

  return (
    <>
    <section className="card rt-fetch" aria-labelledby="rt-fetch-h">
      <h2 id="rt-fetch-h">{t('rates.fetch.title')}</h2>
      <p className="rt-help">{t('rates.fetch.help')}</p>
      <div className="rt-actions">
        <button type="button" className={fetched ? 'neutral' : 'primary'} disabled={busy} onClick={() => pull.mutate()}>{pull.isPending ? t('rates.fetch.working') : t('rates.fetch.button')}</button>
      </div>
      {pull.isError && <Notice kind="error">{rateErrorText(pull.error, t, lang)}</Notice>}
      {fetched && (
        <>
          <FetchedPrices data={fetched} lang={lang} />
        </>
      )}
      {!inForm && (
        <>
          {asked}
          {!fetched && <p className="rt-help">{t('rates.confirmWhat', { date: formatDay(day, lang) })}</p>}
          {(!fetched || fetched.rates.some((r) => r.status === 'proposed')) && <div className="rt-actions">{confirmButton}</div>}
          {answer}
        </>
      )}
      {basis.isSuccess && <NisabNow rows={basis.data.countries} name={countryName} lang={lang} />}
      {basis.isError && <Notice kind="error">{apiErrorText(basis.error, t)}</Notice>}
    </section>
    <details className="card rt-form" open={open}>
    <summary onClick={(e) => { e.preventDefault(); if (busy) return; setOpen(!open); if (!fetched) startOver(); }}><h2>{t('rates.byHand')}</h2></summary>
    {open && <form onSubmit={(e) => { e.preventDefault(); setMsg(null); confirm.reset(); save.mutate(); }}>
      <p className="rt-help">{t('rates.byHandHelp')}</p>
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
              <select id={id} value={scope} disabled={busy} onChange={(e) => { setScope(e.target.value); setFetched(null); startOver(); }}>
                <option value="global">{t('rates.global')}</option>
                {countryIds.map((c) => <option key={c.countryId} value={c.countryId}>{countryName(c.countryId)}</option>)}
              </select>
            )}
          </Field>
        )}
        <Field id="r-date" label={t('rates.date')}>{(id) => <input id={id} type="date" dir="ltr" value={date} disabled={busy} onChange={(e) => { setDate(e.target.value); setFetched(null); startOver(); }} />}</Field>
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

      {type === 'metal' && price !== '' && (
        <div className="tile rt-preview" aria-live="polite">
          <span className="label">{t('rates.preview')}</span>
          {preview && <p>{t(metal === 'XAU' ? 'rates.usdPerGram' : 'rates.usdPerGramSilver')}: <strong className="rt-figure" data-testid="usd-per-gram"><Ltr>{roundDecimal(preview, 2)}</Ltr></strong></p>}
          {preview && [...typedNisab.values()].map((n) => <p key={n.grams} data-testid="nisab-preview">{t('rates.nisabWithPrice')}: <NisabAmount basis={n} usdPerGram={preview} lang={lang} /></p>)}
          {/[^\d.]|\..*\./.test(price) && <Notice kind="error">{t('rates.err.invalid_rate')}</Notice>}
          {priceCurrency !== 'USD' && fx.isSuccess && !fx.data && <Notice kind="error">{t('rates.err.missing_fx', { name: priceCurrency })}</Notice>}
          {priceCurrency !== 'USD' && fx.isError && <Notice kind="error">{apiErrorText(fx.error, t)}</Notice>}
        </div>
      )}

      {inForm && asked}
      <div className="rt-actions">
        <button type="submit" className="primary" disabled={!canSave || busy}>{t('rates.save')}</button>
        {inForm && confirmButton}
      </div>
      {save.isError && <Notice kind="error">{rateErrorText(save.error, t, lang)}</Notice>}
      {inForm && answer}
    </form>}
    </details>
    </>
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
