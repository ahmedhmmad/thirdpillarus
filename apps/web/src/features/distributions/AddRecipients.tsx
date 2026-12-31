import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api/client';
import { CashAmount } from './CashAmount';
import { apiErrorText, refusalText } from '../../api/error-text';
import { isCountryLocked } from '../../api/locked';
import type { Page } from '../../api/hooks';
import { Notice } from '../../ui/Field';
import { Ltr } from '../../ui/Ltr';
import { nameOf, type HouseholdRow, type Member } from '../beneficiaries/types';
import { newIdempotencyKey, ownAmount } from './distribution-model';
import { useCashChoices } from './useCashChoices';
import type { DistView } from './detail-model';

const SEARCH_DEBOUNCE_MS = 300;
interface Refused { id: string; error: string; params?: Record<string, unknown> }

/**
 * "+ Add beneficiaries": search families and add them to a distribution that has not closed. A household distribution adds
 * the family; a per-person one (orphan stipends) opens the family and adds the child. The API refuses each family or person
 * on its own, with the reason, so the ones that were not added are listed under the search.
 */
export function AddRecipients({ dist, countryId, lang, onAdded, onClose }: { dist: DistView; countryId: string; lang: string; onAdded: () => void; onClose: () => void }) {
  const { t } = useTranslation();
  const headers = { 'x-country-id': countryId };
  const person = dist.unit === 'person';
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<HouseholdRow | null>(null);
  const [refused, setRefused] = useState<{ name: string; text: string }[]>([]);
  const [added, setAdded] = useState(0);
  // the cash of whoever is added next; undefined is the distribution's amount
  const [own, setOwn] = useState<string | undefined>(undefined);
  const cash = dist.items.find((i) => i.kind === 'cash');
  const choices = useCashChoices(dist, countryId, cash !== undefined);
  const amount = ownAmount(own, dist.currency);
  useEffect(() => {
    const id = setTimeout(() => setQ(text.trim()), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(id);
  }, [text]);

  const found = useQuery({
    queryKey: ['households', countryId, { q, limit: 20 }],
    queryFn: () => api<Page<HouseholdRow>>(`/api/households?${new URLSearchParams({ q, limit: '20' })}`, { headers }),
    enabled: q.length > 0, retry: false,
  });
  const members = useQuery({
    queryKey: ['household-members', countryId, open?.id],
    queryFn: () => api<{ members: Member[] }>(`/api/households/${open!.id}`, { headers }),
    enabled: person && open !== null, retry: false,
  });

  const add = useMutation({
    mutationFn: async (v: { id: string; name: string }) => {
      const r = await api<{ added: number; refused: Refused[] }>(`/api/distributions/${dist.id}/recipients`, { headers: { ...headers, 'Idempotency-Key': newIdempotencyKey() }, json: { ids: [v.id], ...(amount ? { amounts: { [v.id]: amount } } : {}) } });
      return { ...v, ...r };
    },
    onSuccess: (r) => {
      setAdded((n) => n + r.added);
      setRefused(r.refused.map((x) => ({ name: r.name, text: refusalText(x.error, x.params, t) })));
      if (r.added > 0) onAdded();
    },
  });

  const rowFor = (id: string, name: string, ref: string | null, sub?: string) => (
    <div key={id} className="dl-fam" role="listitem">
      <span className="dl-fam-main">
        <span className="dl-fam-name" dir="auto">{name}</span>
        <span className="dl-fam-ref">{ref && <Ltr>{ref}</Ltr>}{sub ? ` ${sub}` : ''}</span>
      </span>
      <button type="button" className="primary compact" disabled={add.isPending || amount === undefined} aria-label={`${t('distributions.form.add')} · ${name}`} onClick={() => add.mutate({ id, name })}>{t('distributions.form.add')}</button>
    </div>
  );

  return (
    <div className="dd-addpanel" role="region" aria-label={t('distributions.detail.add.title')}>
      <div className="dd-card-head">
        <strong>{t('distributions.detail.add.title')}</strong>
        <button type="button" className="neutral compact" onClick={onClose}>{t('distributions.detail.add.done')}</button>
      </div>
      <span className="dl-hint">{t(person ? 'distributions.detail.add.helpPerson' : 'distributions.detail.add.help')}</span>
      {cash && (
        <div className="dd-own">
          <CashAmount name={t('distributions.detail.add.cash')} value={own ?? ''} choices={choices} usual={cash.money.amount} currency={dist.currency} onChange={(v, other) => setOwn(v === '' && !other ? undefined : v)} />
          {amount === undefined && <span className="dl-hint" role="status">{t('distributions.detail.row.badAmount')}</span>}
        </div>
      )}
      <input type="search" aria-label={t('distributions.form.searchFamilies')} placeholder={t('distributions.form.searchPlaceholder')} value={text} onChange={(e) => { setText(e.target.value); setOpen(null); }} />
      {q && found.isPending && <p className="dl-hint">{t('common.loading')}</p>}
      {found.isError && !isCountryLocked(found.error) && <Notice kind="error">{apiErrorText(found.error, t)}</Notice>}
      {found.data && !open && (
        <div className="dl-list" role="list" aria-label={t('distributions.form.results')}>
          {found.data.items.map((r) => (person
            ? (
              <div key={r.id} className="dl-fam" role="listitem">
                <span className="dl-fam-main"><span className="dl-fam-name" dir="auto">{nameOf(r.head, lang)}</span><span className="dl-fam-ref">{r.refCode && <Ltr>{r.refCode}</Ltr>}</span></span>
                <button type="button" className="neutral compact" aria-label={`${t('distributions.detail.add.choose')} · ${nameOf(r.head, lang)}`} onClick={() => setOpen(r)}>{t('distributions.detail.add.choose')}</button>
              </div>
            )
            : rowFor(r.id, nameOf(r.head, lang), r.refCode)))}
          {found.data.items.length === 0 && <p className="dl-empty">{t('distributions.form.noMatch')}</p>}
        </div>
      )}
      {open && (
        <div className="dl-list" role="list" aria-label={t('distributions.detail.add.members', { name: nameOf(open.head, lang) })}>
          {members.isPending && <p className="dl-empty">{t('common.loading')}</p>}
          {members.isError && !isCountryLocked(members.error) && <Notice kind="error">{apiErrorText(members.error, t)}</Notice>}
          {members.data?.members.filter((m) => !m.deceased).map((m) => rowFor(m.id, nameOf(m, lang), open.refCode, m.dob ?? ''))}
          <button type="button" className="quiet compact" onClick={() => setOpen(null)}>{t('distributions.detail.add.back')}</button>
        </div>
      )}
      {added > 0 && <Notice kind="ok">{t('distributions.detail.add.added', { count: added })}</Notice>}
      {refused.length > 0 && (
        <div className="dl-refused" role="alert">
          <ul>{refused.map((r, i) => <li key={i}><span dir="auto">{r.name}</span>: {r.text}</li>)}</ul>
        </div>
      )}
      {add.isError && !isCountryLocked(add.error) && <Notice kind="error">{apiErrorText(add.error, t)}</Notice>}
    </div>
  );
}
