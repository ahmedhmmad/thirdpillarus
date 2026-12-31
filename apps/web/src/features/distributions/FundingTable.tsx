import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Money, normalizeDigits } from '@bms/shared';
import { api } from '../../api/client';
import { apiErrorText } from '../../api/error-text';
import { isCountryLocked } from '../../api/locked';
import type { Page } from '../../api/hooks';
import { formatMoney, formatNumber, type Lang } from '../../i18n/format';
import { Notice } from '../../ui/Field';
import { Ltr } from '../../ui/Ltr';
import { isOpen, ltr, overBudget, perUnit, type DistView, type FundingSummaryData } from './detail-model';

interface PartnerRow { id: string; name: string; status: string; programIds: string[] }
interface Draft { partnerId: string; name: string; /** The share is an amount (`budget`) or a number of families. */ by: 'amount' | 'families'; budget: string; families: string; fund: 'zakat' | 'sadaqah' }

/**
 * Partner funding (the mockup's card): Funder, Budget, Fund, Covered, Unspent, then "Add a partner from this program". Each
 * partner's budget, or number of families, pays for whole families in the order they collect; Third Pillar covers the rest and has no budget. Budgets
 * are edited here until the distribution closes and saved together (the API replaces the set).
 */
export function FundingTable({ dist, summary, countryId, lang, onSaved, readOnly = false }: {
  dist: DistView; summary: FundingSummaryData; countryId: string; lang: Lang; onSaved: () => void; readOnly?: boolean;
}) {
  const { t } = useTranslation();
  const editable = isOpen(dist) && !readOnly;
  const fromSummary = (): Draft[] => summary.funders.filter((f) => f.partnerId !== null)
    .map((f) => ({ partnerId: f.partnerId!, name: f.name ?? '', by: f.familiesLimit ? 'families' as const : 'amount' as const, budget: f.budget?.amount ?? '0', families: f.familiesLimit ? String(f.familiesLimit) : '', fund: f.fund ?? 'sadaqah' }));
  const [rows, setRows] = useState<Draft[]>(fromSummary);
  const [dirty, setDirty] = useState(false);
  useEffect(() => { if (!dirty) setRows(fromSummary()); }, [summary]);
  const partners = useQuery({
    queryKey: ['partners-active', countryId],
    queryFn: () => api<Page<PartnerRow>>('/api/partners?status=active&limit=200', { headers: { 'x-country-id': countryId } }),
    enabled: editable,
  });
  const options = (partners.data?.items ?? []).filter((p) => p.programIds.includes(dist.programId) && !rows.some((r) => r.partnerId === p.id));

  const edit = (next: Draft[]) => { setRows(next); setDirty(true); };
  const familiesOf = (r: Draft): number | null => { const n = normalizeDigits(r.families.trim()); return /^[1-9]\d{0,5}$/.test(n) ? Number(n) : null; };
  const budgetOk = (r: Draft): boolean => { try { return Money.parse(normalizeDigits(r.budget.trim()), dist.currency).minor >= 0n; } catch { return false; } };
  const bad = rows.find((r) => (r.by === 'families' ? familiesOf(r) === null : !budgetOk(r)));
  const save = useMutation({
    mutationFn: () => api(`/api/distributions/${dist.id}/funding`, {
      method: 'PUT', headers: { 'x-country-id': countryId },
      json: { rows: rows.map((r) => ({ partnerId: r.partnerId, ...(r.by === 'families' ? { families: familiesOf(r) } : { budget: { amount: normalizeDigits(r.budget.trim()), currency: dist.currency } }), fund: r.fund })) },
    }),
    onSuccess: () => { setDirty(false); onSaved(); },
  });

  const units = dist.recipientsCollected > 0 ? dist.recipientsCollected : dist.recipientsTotal;
  const planned = dist.recipientsCollected === 0 && dist.status !== 'closed';
  const per = perUnit(dist.items, dist.currency);
  const parsed = (m: { amount: string; currency: Money['currency'] } | undefined, count: number) => (m ? Money.parse(m.amount, m.currency) : Money.fromMinor(per.minor * BigInt(count), dist.currency));
  const total = parsed(dist.listedValue, dist.recipientsTotal);
  const soFar = planned ? total : parsed(dist.givenValue, units);
  const money = (m: { amount: string; currency: Money['currency'] } | null) => (m ? formatMoney(Money.parse(m.amount, m.currency), lang) : '—');
  const covered = new Map(summary.funders.map((f) => [f.partnerId ?? 'tp', f]));
  const tp = summary.funders.find((f) => f.partnerId === null);
  const families = (n: number) => t(dist.unit === 'person' ? 'distributions.detail.funding.people' : 'distributions.detail.funding.families', { count: n, n: formatNumber(n, lang) });
  const coverHead = t(dist.status === 'closed' ? 'distributions.detail.funding.coveredClosed' : planned ? 'distributions.detail.funding.willCover' : 'distributions.detail.funding.coveredSoFar');
  const over = overBudget(rows.filter((r) => r.by === 'amount').map((r) => r.budget), total);
  const share = (c: FundingSummaryData['funders'][number] | undefined) => (c?.familiesLimit ? t('distributions.detail.funding.upTo', { families: families(c.familiesLimit) }) : money(c?.budget ?? null));

  return (
    <section className="card dd-card" aria-labelledby="dd-h-funding">
      <div className="dd-card-head">
        <span className="dd-card-title">
          <h2 id="dd-h-funding">{t('distributions.detail.funding.title')}</h2>
          <span className="dl-hint">{t('distributions.detail.funding.intro')}</span>
        </span>
        <strong className="dd-total">
          {t(`distributions.detail.funding.${planned ? 'planned' : 'soFar'}${dist.ownAmounts ? 'Own' : ''}`, { n: formatNumber(units, lang), each: ltr(formatMoney(per, lang)), total: ltr(formatMoney(soFar, lang)), unit: families(units) })}
        </strong>
      </div>
      <div className="table-wrap" tabIndex={0} role="region" aria-label={t('distributions.detail.funding.title')}>
        <table className="table dd-funding">
          <thead>
            <tr>
              <th scope="col">{t('distributions.detail.funding.funder')}</th>
              <th scope="col">{t('distributions.detail.funding.budget', { currency: dist.currency })}</th>
              <th scope="col">{t('distributions.detail.funding.fund')}</th>
              <th scope="col">{coverHead}</th>
              <th scope="col">{t('distributions.detail.funding.unspent')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => {
              const c = covered.get(r.partnerId);
              return (
                <tr key={r.partnerId}>
                  <td>
                    <strong dir="auto">{r.name}</strong>
                    {editable && <button type="button" className="quiet compact dd-remove" onClick={() => edit(rows.filter((_, j) => j !== i))} aria-label={`${t('distributions.detail.funding.remove')} · ${r.name}`}>{t('distributions.detail.funding.remove')}</button>}
                  </td>
                  <td>
                    {editable
                      ? (
                        <span className="dd-share">
                          <select aria-label={t('distributions.detail.funding.byFor', { name: r.name })} value={r.by} onChange={(e) => edit(rows.map((x, j) => (j === i ? { ...x, by: e.target.value as Draft['by'] } : x)))}>
                            <option value="amount">{t('distributions.detail.funding.byAmount')}</option>
                            <option value="families">{t('distributions.detail.funding.byFamilies')}</option>
                          </select>
                          {r.by === 'families'
                            ? <input inputMode="numeric" dir="ltr" aria-label={t('distributions.detail.funding.familiesFor', { name: r.name })} value={r.families} onChange={(e) => edit(rows.map((x, j) => (j === i ? { ...x, families: e.target.value } : x)))} />
                            : <input inputMode="decimal" dir="ltr" aria-label={t('distributions.detail.funding.budgetFor', { name: r.name })} value={r.budget} onChange={(e) => edit(rows.map((x, j) => (j === i ? { ...x, budget: e.target.value } : x)))} />}
                        </span>
                      )
                      : c?.familiesLimit ? share(c) : <Ltr>{share(c)}</Ltr>}
                  </td>
                  <td>
                    {editable
                      ? (
                        <select aria-label={t('distributions.detail.funding.fundFor', { name: r.name })} value={r.fund} onChange={(e) => edit(rows.map((x, j) => (j === i ? { ...x, fund: e.target.value as Draft['fund'] } : x)))}>
                          <option value="zakat">{t('distributions.detail.funding.zakat')}</option>
                          <option value="sadaqah">{t('distributions.detail.funding.sadaqah')}</option>
                        </select>
                      )
                      : t(`distributions.detail.funding.${r.fund}`)}
                  </td>
                  <td><strong><Ltr>{money(c?.covered ?? null)}</Ltr></strong><div className="dl-sub">{c ? families(c.families) : ''}</div></td>
                  <td className="dd-unspent"><Ltr>{money(c?.unspent ?? null)}</Ltr></td>
                </tr>
              );
            })}
            <tr className="dd-tp">
              <td><strong>{t('distributions.detail.funding.tp')}</strong><div className="dl-sub">{t('distributions.detail.funding.tpRest')}</div></td>
              <td>—</td>
              <td>{tp?.fund ? t(`distributions.detail.funding.${tp.fund}`) : '—'}</td>
              <td><strong><Ltr>{money(tp?.covered ?? null)}</Ltr></strong><div className="dl-sub">{tp ? families(tp.families) : ''}</div></td>
              <td />
            </tr>
          </tbody>
        </table>
      </div>
      {editable && (
        <div className="dd-add">
          <select aria-label={t('distributions.detail.funding.addLabel')} value="" onChange={(e) => {
            const p = options.find((o) => o.id === e.target.value);
            if (p) edit([...rows, { partnerId: p.id, name: p.name, by: 'amount', budget: '0', families: '', fund: 'sadaqah' }]);
          }}>
            <option value="">{t('distributions.detail.funding.add')}</option>
            {options.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </select>
          <span className="dl-hint">{t('distributions.detail.funding.note')}</span>
          {dirty && <button type="button" className="primary compact" disabled={save.isPending || bad !== undefined} onClick={() => save.mutate()}>{t(save.isPending ? 'distributions.detail.funding.saving' : 'distributions.detail.funding.save')}</button>}
        </div>
      )}
      {editable && dirty && bad && <p role="alert" className="dd-over">{t('distributions.detail.funding.badBudget', { name: bad.name })}</p>}
      {over && <p role="alert" className="dd-over">{t('distributions.detail.funding.over')}</p>}
      {save.isError && !isCountryLocked(save.error) && <Notice kind="error">{apiErrorText(save.error, t)}</Notice>}
    </section>
  );
}
