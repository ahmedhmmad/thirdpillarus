import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { Money } from '@bms/shared';
import { api, ApiError } from '../../api/client';
import { nameFor, useCountries, type Page } from '../../api/hooks';
import { screenCountry } from '../../app/workspace-model';
import { useWorkspace } from '../../app/workspace';
import { WorkspaceGate } from '../../app/WorkspaceGate';
import { formatDay, formatMoney, formatNumber, type Lang } from '../../i18n/format';
import { Badge } from '../../ui/Badge';
import { Field, Notice } from '../../ui/Field';
import { DateText, Ltr } from '../../ui/Ltr';
import { PageHeader } from '../../ui/PageHeader';
import { TableWrap } from '../../ui/TableWrap';
import { dollars } from '../assistance/money-model';
import { hasPermission, useMe } from '../auth/me';
import { dayIn, holderName, holderStatus, lastRevokedAt, ledgerCountries, ledgerErrorText, todayIn, type Counters, type Holder } from './ledger-model';
import './ledger.css';

const SEARCH_DEBOUNCE_MS = 300;

/** Wakalah & held zakat (WakalahLedger.dc.html): the four counters and the holders table. Needs a ledger permission. */
export function Ledger() {
  const { t } = useTranslation();
  const me = useMe().data;
  const at = screenCountry(useWorkspace().value, ledgerCountries(me?.countries));
  if (at.kind !== 'ok') return <WorkspaceGate className="page lg-page" eyebrow={t('ledger.eyebrow')} title={t('ledger.title')} kind={at.kind} />;
  // Keyed by country: a workspace switch starts the list afresh.
  return <LedgerScreen key={at.country.countryId} countryId={at.country.countryId} />;
}

function LedgerScreen({ countryId }: { countryId: string }) {
  const { t, i18n } = useTranslation();
  const lang = (i18n.language === 'ar' ? 'ar' : 'en') as Lang;
  const me = useMe().data;
  const country = useCountries().data?.items.find((c) => c.id === countryId);
  const today = todayIn(country?.timeZone ?? 'UTC');
  const headers = { 'x-country-id': countryId };

  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => {
    const id = setTimeout(() => setQ(text.trim()), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(id);
  }, [text]);

  // The two screen calls: the counters (cached 5 minutes by the API) and the first page of holders.
  const counters = useQuery({
    queryKey: ['ledger-counters', countryId],
    queryFn: () => api<Counters>('/api/ledger/counters', { headers }),
    staleTime: 60_000, retry: false,
  });
  const holders = useInfiniteQuery({
    queryKey: ['ledger-holders', countryId, q],
    queryFn: ({ pageParam }) => {
      const p = new URLSearchParams({ limit: '50' });
      if (q) p.set('q', q);
      if (pageParam) p.set('cursor', pageParam);
      return api<Page<Holder>>(`/api/ledger/holders?${p}`, { headers });
    },
    initialPageParam: '',
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    retry: false,
  });
  const rows = holders.data?.pages.flatMap((p) => p.items) ?? [];
  const failed = counters.error ?? holders.error;
  const failure = failed ? ledgerErrorText(failed, 'load', lang, t) : null;
  const stale = failed instanceof ApiError && failed.status === 422;

  const c = counters.data;
  const heldList = c ? c.held.map((h) => formatMoney(Money.parse(h.amount, h.currency), lang)) : [];
  const kpis = [
    { id: 'active', label: t('ledger.kpi.active'), value: c ? formatNumber(c.activeWakalahs, lang) : '—', sub: t('ledger.kpi.activeSub', { country: country ? nameFor(country, lang) : '' }) },
    {
      id: 'held', label: t('ledger.kpi.held'),
      value: c ? (c.heldUsdApprox !== null ? `≈ ${dollars(c.heldUsdApprox)}` : heldList.length ? heldList.join(' + ') : dollars('0.00')) : '—',
      sub: c && c.heldUsdApprox !== null && heldList.length ? `${heldList.join(' + ')} · ${t('ledger.kpi.heldSub')}` : t('ledger.kpi.heldSub'),
    },
    { id: 'expiring', label: t('ledger.kpi.expiring'), value: c ? formatNumber(c.expiringIn30Days, lang) : '—', sub: t('ledger.kpi.expiringSub') },
    { id: 'missing', label: t('ledger.kpi.missing'), value: c ? formatNumber(c.missingNeeded, lang) : '—', sub: t('ledger.kpi.missingSub') },
  ];

  return (
    <section className="page lg-page">
      <PageHeader
        eyebrow={t('ledger.eyebrow')}
        title={t('ledger.title')}
        actions={hasPermission(me, 'intake') ? <Link to="/intake" className="lg-header-link">{t('ledger.authorize')}</Link> : undefined}
      />
      <p className="lg-sub">{t('ledger.intro')}</p>
      {failure && (
        <Notice kind="error">
          {t(failure.key, failure.vars)}{' '}
          {stale && <button type="button" className="neutral compact" onClick={() => { setText(''); setQ(''); void holders.refetch(); }}>{t('ledger.reload')}</button>}
        </Notice>
      )}

      <section className="lg-kpis" aria-label={t('ledger.kpi.label')}>
        {kpis.map((k) => (
          <div key={k.id} className="lg-kpi" data-testid={`kpi-${k.id}`}>
            <span className="lg-kpi-label">{k.label}</span>
            <span className="lg-kpi-value"><Ltr>{k.value}</Ltr></span>
            <span className="lg-kpi-sub">{k.sub}</span>
          </div>
        ))}
      </section>

      <section className="card lg-card" aria-labelledby="lg-auth-h">
        <h2 id="lg-auth-h">{t('ledger.authorizations')}</h2>
        <div className="lg-search">
          <Field id="lg-search" label={t('ledger.search')}>
            {(id, a) => <input id={id} {...a} type="search" dir="auto" placeholder={t('ledger.searchPlaceholder')} value={text} onChange={(e) => setText(e.target.value)} />}
          </Field>
        </div>
        <TableWrap label={t('ledger.authorizations')}>
          <table className="table lg-table">
            <thead>
              <tr>
                <th scope="col">{t('ledger.col.beneficiary')}</th>
                <th scope="col">{t('ledger.col.covers')}</th>
                <th scope="col">{t('ledger.col.status')}</th>
                <th scope="col">{t('ledger.col.until')}</th>
                <th scope="col" className="num">{t('ledger.col.held')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((h) => {
                const s = holderStatus(h, today);
                return (
                  <tr key={h.personId}>
                    <td>
                      <Link to={`/ledger/${h.personId}`} className="lg-name" dir="auto">{holderName(h, lang)}</Link>
                      {h.householdRefCode && <span className="lg-ref"><Ltr>{h.householdRefCode}</Ltr></span>}
                    </td>
                    <td>
                      <div className="lg-scopes">
                        {h.scopes.map((sc) => <Badge key={sc} tone="tag" compact>{t(`intake.wakalah.scope.${sc}`)}</Badge>)}
                      </div>
                    </td>
                    <td><Badge tone={s.tone}>{t(`ledger.status.${s.key}`)}</Badge></td>
                    <td className="lg-until">{h.status === 'revoked' && lastRevokedAt(h) ? t('ledger.revokedOn', { date: dayIn(lastRevokedAt(h)!, country?.timeZone ?? 'UTC', lang) }) : h.validUntil ? <DateText>{formatDay(h.validUntil, lang)}</DateText> : h.status === 'active' ? t('ledger.noEnd') : '—'}</td>
                    <td className="num lg-strong"><HeldCell held={h.held} lang={lang} /></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </TableWrap>
        {holders.isPending && <p className="lg-empty">{t('common.loading')}</p>}
        {holders.isSuccess && rows.length === 0 && <p className="lg-empty">{t(q ? 'ledger.noMatches' : 'ledger.none')}</p>}
        {holders.hasNextPage && (
          <button type="button" className="neutral lg-more" disabled={holders.isFetchingNextPage} onClick={() => void holders.fetchNextPage()}>
            {t('common.loadMore')}
          </button>
        )}
      </section>
    </section>
  );
}

/** The held balance of a row: one line per currency, "0.00 ILS (paid out)" for a closed account, a dash with none. */
function HeldCell({ held, lang }: { held: Holder['held']; lang: Lang }) {
  const { t } = useTranslation();
  if (held.length === 0) return <>—</>;
  return (
    <>
      {held.map((b) => (
        <span key={b.currency} className="lg-held-line">
          <Ltr>{formatMoney(Money.parse(b.held, b.currency), lang)}</Ltr>
          {b.closed && <> <span className="lg-paid">{t('ledger.paidOut')}</span></>}
        </span>
      ))}
    </>
  );
}
