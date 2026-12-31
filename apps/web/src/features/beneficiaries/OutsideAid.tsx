import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { choiceLabel, CURRENCY_CODES, CreateOutsideAidSchema, INTAKE_CHOICES, Money, type CurrencyCode, type OutsideAidEntry } from '@bms/shared';
import { api } from '../../api/client';
import { formatMoney, type Lang } from '../../i18n/format';
import { Ltr } from '../../ui/Ltr';
import { TableWrap } from '../../ui/TableWrap';
import { NumberInput, TextInput } from '../../ui/inputs';
import { check, EField, errorKey, Problem } from './errors';

interface Form { organisation: string; aidType: string; amount: string; currency: string; fromDate: string; toDate: string; note: string }
const EMPTY = (currency: string): Form => ({ organisation: '', aidType: '', amount: '', currency, fromDate: '', toDate: '', note: '' });

const money = (e: OutsideAidEntry, lang: Lang): string => {
  if (e.amount === null || e.currency === null) return '';
  try { return formatMoney(Money.parse(e.amount, e.currency as CurrencyCode), lang); } catch { return `${e.amount} ${e.currency}`; }
};

/** The profile's "Outside aid" tab: what the family already receives from other organisations. Read with `records`, written with `records_edit`. */
export function OutsideAid({ householdId, countryId, currency, canEdit, lang }: { householdId: string; countryId: string; currency: string; canEdit: boolean; lang: Lang }) {
  const { t } = useTranslation();
  const path = `/api/households/${encodeURIComponent(householdId)}/outside-aid`;
  const headers = { 'x-country-id': countryId };
  const q = useQuery({ queryKey: ['outside-aid', householdId], queryFn: () => api<{ items: OutsideAidEntry[] }>(path, { headers }) });
  const [f, setF] = useState<Form>(EMPTY(currency));
  const [editing, setEditing] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<string | null>(null);
  const set = (p: Partial<Form>) => setF((x) => ({ ...x, ...p }));
  const reset = () => { setF(EMPTY(currency)); setEditing(null); setErrors({}); };

  const submit = async () => {
    setFailure(null);
    const payload = {
      organisation: f.organisation, aidType: f.aidType, fromDate: f.fromDate,
      amount: f.amount.trim() || null, currency: f.amount.trim() ? f.currency : null,
      toDate: f.toDate || null, note: f.note.trim() || null,
    };
    const r = check(CreateOutsideAidSchema, payload);
    if (!r.ok) { setErrors(r.errors); return; }
    if (r.data.toDate && r.data.toDate < r.data.fromDate) { setErrors({ toDate: 'outsideAid.err.dates' }); return; }
    setErrors({});
    try {
      if (editing) await api(`${path}/${encodeURIComponent(editing)}`, { method: 'PATCH', headers, json: r.data });
      else await api(path, { headers, json: r.data });
      reset();
      await q.refetch();
    } catch (e) { setFailure(errorKey(e)); }
  };
  const remove = async (id: string) => {
    setFailure(null);
    try { await api(`${path}/${encodeURIComponent(id)}`, { method: 'DELETE', headers }); if (editing === id) reset(); await q.refetch(); } catch (e) { setFailure(errorKey(e)); }
  };
  const edit = (e: OutsideAidEntry) => {
    setEditing(e.id);
    setErrors({});
    setF({ organisation: e.organisation, aidType: e.aidType, amount: e.amount ?? '', currency: e.currency ?? currency, fromDate: e.fromDate, toDate: e.toDate ?? '', note: e.note ?? '' });
  };

  const items = q.data?.items ?? [];
  return (
    <div className="hh-stack">
      <section className="card" aria-labelledby="oa-title">
        <h2 id="oa-title">{t('outsideAid.title')}</h2>
        {q.isError ? <p role="alert" className="error">{t(errorKey(q.error))}</p>
          : items.length === 0 ? <p className="empty">{t('outsideAid.none')}</p> : (
            <TableWrap>
              <table className="table">
                <thead>
                  <tr>
                    <th>{t('outsideAid.organisation')}</th><th>{t('outsideAid.aidType')}</th><th>{t('outsideAid.amount')}</th>
                    <th>{t('outsideAid.fromDate')}</th><th>{t('outsideAid.toDate')}</th><th>{t('outsideAid.note')}</th>{canEdit && <th />}
                  </tr>
                </thead>
                <tbody>
                  {items.map((e) => (
                    <tr key={e.id}>
                      <td dir="auto" className="hh-name">{e.organisation}</td>
                      <td dir="auto">{choiceLabel('aidType', e.aidType, lang)}{e.givenToName ? ` · ${(lang === 'ar' ? e.givenToName.ar || e.givenToName.en : e.givenToName.en || e.givenToName.ar) ?? ''}` : ''}</td>
                      <td>{[money(e, lang), e.frequency && choiceLabel('frequency', e.frequency, lang)].filter(Boolean).join(' · ')}</td>
                      <td><Ltr>{e.fromDate}</Ltr></td>
                      <td>{e.toDate ? <Ltr>{e.toDate}</Ltr> : t('outsideAid.ongoing')}</td>
                      <td dir="auto">{e.note ?? ''}</td>
                      {canEdit && (
                        <td>
                          <div className="hh-actions">
                            <button type="button" className="compact" onClick={() => edit(e)}>{t('outsideAid.edit')}</button>
                            <button type="button" className="compact" onClick={() => void remove(e.id)}>{t('outsideAid.remove')}</button>
                          </div>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          )}
      </section>
      {canEdit && (
        <form className="card" noValidate aria-label={editing ? t('outsideAid.edit') : t('outsideAid.add')} onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          <h3>{editing ? t('outsideAid.edit') : t('outsideAid.add')}</h3>
          <div className="grid">
            <EField id="oa-org" label={t('outsideAid.organisation')} err={errors.organisation}>{(i, a) => <TextInput id={i} {...a} value={f.organisation} onValueChange={(v) => set({ organisation: v })} />}</EField>
            <EField id="oa-type" label={t('outsideAid.aidType')} err={errors.aidType}>{(i, a) => (
              <select id={i} {...a} value={f.aidType} onChange={(e) => set({ aidType: e.target.value })}>
                <option value="">{t('intake.choose')}</option>
                {/* a type written in words before the list existed stays as it is */}
                {f.aidType && !INTAKE_CHOICES.aidType![f.aidType] && <option value={f.aidType}>{f.aidType}</option>}
                {Object.entries(INTAKE_CHOICES.aidType!).map(([k, l]) => <option key={k} value={k}>{l[lang]}</option>)}
              </select>
            )}</EField>
            <EField id="oa-amount" label={t('outsideAid.amountOptional')} err={errors.amount ?? errors.currency}>{(i, a) => <NumberInput id={i} {...a} value={f.amount} onValueChange={(v) => set({ amount: v })} />}</EField>
            <EField id="oa-currency" label={t('outsideAid.currency')}>
              {(i) => <select id={i} value={f.currency} onChange={(e) => set({ currency: e.target.value })}>{CURRENCY_CODES.map((c) => <option key={c} value={c}>{c}</option>)}</select>}
            </EField>
            <EField id="oa-from" label={t('outsideAid.fromDate')} err={errors.fromDate}>{(i, a) => <input id={i} {...a} type="date" dir="ltr" value={f.fromDate} onChange={(e) => set({ fromDate: e.target.value })} />}</EField>
            <EField id="oa-to" label={t('outsideAid.toDateOptional')} err={errors.toDate}>{(i, a) => <input id={i} {...a} type="date" dir="ltr" value={f.toDate} onChange={(e) => set({ toDate: e.target.value })} />}</EField>
          </div>
          <EField id="oa-note" label={t('outsideAid.note')} err={errors.note}>{(i, a) => <textarea id={i} {...a} dir="auto" rows={2} value={f.note} onChange={(e) => set({ note: e.target.value })} />}</EField>
          <Problem k={failure} />
          <div className="hh-actions">
            <button type="submit" className="primary">{t('outsideAid.save')}</button>
            {editing && <button type="button" onClick={reset}>{t('outsideAid.cancel')}</button>}
          </div>
        </form>
      )}
      {!canEdit && <Problem k={failure} />}
    </div>
  );
}
