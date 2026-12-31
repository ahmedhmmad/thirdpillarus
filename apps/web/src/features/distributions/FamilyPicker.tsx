import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { CurrencyCode, FundRule } from '@bms/shared';
import { api } from '../../api/client';
import { apiErrorText } from '../../api/error-text';
import { isCountryLocked } from '../../api/locked';
import type { Page } from '../../api/hooks';
import { Badge } from '../../ui/Badge';
import { Notice } from '../../ui/Field';
import { Ltr } from '../../ui/Ltr';
import { nameOf, type HouseholdRow } from '../beneficiaries/types';
import { CashAmount } from './CashAmount';
import { rowFundBadge, type FundBadge } from './distribution-model';

const SEARCH_DEBOUNCE_MS = 300;

/** A family chosen on this screen, not yet saved. */
export interface Picked { id: string; name: string; refCode: string | null; dependents: number; zakat: string | null; /** Its own cash as typed; left out: the distribution's amount. */ own?: string | undefined }

/** A family already on the distribution (Edit). */
export interface Listed { id: string; name: string; refCode: string | null; size: number; status: string; fund: 'zakat' | 'sadaqah' | null; /** Its own cash, ready to show. */ own?: string | null }

export const toPicked = (r: HouseholdRow, lang: string): Picked => ({ id: r.id, name: nameOf(r.head, lang), refCode: r.refCode, dependents: r.dependents, zakat: r.zakat });

/** The note under a family's name, from the fund rule (the mockup's three notes). */
export function FundNote({ badge }: { badge: FundBadge }) {
  const { t } = useTranslation();
  if (!badge) return null;
  return <span role="note" className={`dl-fund-note ${badge === 'sadaqah' ? 'info' : 'warn'}`}>{t(`distributions.form.fundBadge.${badge}`)}</span>;
}

/**
 * Section 3, Beneficiaries (NewDistribution.dc.html): "In this distribution", then "Add families" by search. The mockup's
 * "suggested by program rule" block needs tags (Phase 5) and is not drawn. Candidates read their zakat status from the
 * household list; the API decides again when the family is added.
 */
export function FamilyPicker({ countryId, rule, picked, listed, removed, canAdd, people, onAdd, onRemove, onToggleListed, onClear, cash, onOwn }: {
  countryId: string; rule: FundRule; picked: Picked[]; listed: Listed[]; removed: ReadonlySet<string>; canAdd: boolean; /** The distribution lists people, who are added from its page. */ people: boolean;
  onAdd: (p: Picked) => void; onRemove: (id: string) => void; onToggleListed: (id: string) => void; onClear: () => void;
  /** Set when cash is given: each family can then have its own amount. */
  cash: { choices: readonly string[]; usual: string; currency: CurrencyCode } | null; onOwn: (id: string, own: string | undefined) => void;
}) {
  const { t, i18n } = useTranslation();
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => {
    const id = setTimeout(() => setQ(text.trim()), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(id);
  }, [text]);
  const found = useQuery({
    queryKey: ['households', countryId, { q, limit: 20 }],
    queryFn: () => api<Page<HouseholdRow>>(`/api/households?${new URLSearchParams({ q, limit: '20' })}`, { headers: { 'x-country-id': countryId } }),
    enabled: canAdd && q.length > 0, retry: false,
  });
  const taken = new Set([...picked.map((p) => p.id), ...listed.map((l) => l.id)]);
  const available = (found.data?.items ?? []).filter((r) => !taken.has(r.id));
  const count = picked.length + listed.filter((l) => !removed.has(l.id)).length;

  return (
    <section className="card dl-section" aria-labelledby="dl-h-families">
      <div className="dl-section-head">
        <h2 id="dl-h-families">{t('distributions.form.s3')}</h2>
        {picked.length > 0 && <button type="button" className="neutral compact" onClick={onClear}>{t('distributions.form.clear')}</button>}
      </div>
      <div className="dl-list">
        <span className="dl-list-head">{t('distributions.form.inList', { count })}</span>
        {listed.map((l) => {
          const off = removed.has(l.id);
          return (
            <div key={l.id} className={`dl-fam${off ? ' off' : ''}`}>
              <span className="dl-fam-main">
                <span className="dl-fam-name" dir="auto">{l.name}</span>
                {rule === 'zakat_and_sadaqah' && l.fund === 'sadaqah' && <FundNote badge="sadaqah" />}
                {l.refCode && <span className="dl-fam-ref"><Ltr>{l.refCode}</Ltr></span>}
                {l.own && <span className="dl-fam-ref">{t('distributions.form.own.listed', { amount: l.own })}</span>}
              </span>
              {l.status !== 'waiting' && <Badge tone="info" compact>{t(`distributions.form.recipientStatus.${l.status}`, { defaultValue: l.status })}</Badge>}
              {l.status === 'waiting' && <button type="button" className="neutral compact" onClick={() => onToggleListed(l.id)}>{t(off ? 'distributions.form.undoRemove' : 'distributions.form.remove')}</button>}
            </div>
          );
        })}
        {picked.map((p) => {
          const badge = rowFundBadge(p, rule);
          return (
            <div key={p.id} className="dl-fam">
              <span className="dl-fam-main">
                <span className="dl-fam-name" dir="auto">{p.name}</span>
                <FundNote badge={badge} />
                {p.refCode && <span className="dl-fam-ref"><Ltr>{p.refCode}</Ltr></span>}
              </span>
              {cash && <CashAmount name={p.name} value={p.own ?? ''} choices={cash.choices} usual={cash.usual} currency={cash.currency} onChange={(v, other) => onOwn(p.id, v === '' && !other ? undefined : v)} />}
              <button type="button" className="neutral compact" onClick={() => onRemove(p.id)} aria-label={`${t('distributions.form.remove')} · ${p.name}`}>{t('distributions.form.remove')}</button>
            </div>
          );
        })}
        {count === 0 && <p className="dl-empty">{t('distributions.form.noneIn')}</p>}
      </div>
      {cash && picked.length > 0 && <span className="dl-hint">{t('distributions.form.own.hint')}</span>}
      {canAdd ? (
        <div className="dl-add">
          <span className="dl-list-head">{t('distributions.form.addFamilies')}</span>
          <span className="dl-hint">{t('distributions.form.addHelp')}</span>
          <input type="search" aria-label={t('distributions.form.searchFamilies')} placeholder={t('distributions.form.searchPlaceholder')} value={text} onChange={(e) => setText(e.target.value)} />
          {q && found.isPending && <p className="dl-hint">{t('common.loading')}</p>}
          {found.isError && !isCountryLocked(found.error) && <Notice kind="error">{apiErrorText(found.error, t)}</Notice>}
          {found.data && (
            <div className="dl-list" role="list" aria-label={t('distributions.form.results')}>
              {available.map((r) => {
                const row = toPicked(r, i18n.language);
                const badge = rowFundBadge(row, rule);
                const blocked = badge === 'blocked' || badge === 'unconfirmed';
                return (
                  <div key={r.id} className="dl-fam" role="listitem">
                    <span className="dl-fam-main">
                      <span className="dl-fam-name" dir="auto">{row.name}</span>
                      <FundNote badge={badge} />
                      {r.refCode && <span className="dl-fam-ref"><Ltr>{r.refCode}</Ltr></span>}
                    </span>
                    <button type="button" className="primary compact" disabled={blocked} onClick={() => onAdd(row)} aria-label={`${t('distributions.form.add')} · ${row.name}`}>{t('distributions.form.add')}</button>
                  </div>
                );
              })}
              {available.length === 0 && <p className="dl-empty">{t('distributions.form.noMatch')}</p>}
            </div>
          )}
        </div>
      ) : people && <p className="dl-hint">{t('distributions.form.addElsewhere')}</p>}
    </section>
  );
}
