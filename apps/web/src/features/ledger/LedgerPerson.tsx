import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router-dom';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { Money, type CurrencyCode } from '@bms/shared';
import { api, ApiError, readCookie } from '../../api/client';
import { apiErrorText } from '../../api/error-text';
import { isCountryLocked } from '../../api/locked';
import { useExport } from '../dashboard/use-export';
import { useCountries, type Page } from '../../api/hooks';
import { screenCountry } from '../../app/workspace-model';
import { useWorkspace } from '../../app/workspace';
import { WorkspaceGate } from '../../app/WorkspaceGate';
import { formatDay, formatMoney, type Lang } from '../../i18n/format';
import { Badge } from '../../ui/Badge';
import { Notice } from '../../ui/Field';
import { Chevron } from '../../ui/icons';
import { DateText, Ltr } from '../../ui/Ltr';
import { PageHeader } from '../../ui/PageHeader';
import { TableWrap } from '../../ui/TableWrap';
import { useMe } from '../auth/me';
import { ConvertForm } from './ConvertForm';
import { OpeningBalanceForm } from './OpeningBalanceForm';
import { ReceiptForm } from './ReceiptForm';
import { PayoutDueDialog, RevokePayoutDialog } from './RevokePayoutDialog';
import { SpendForm } from './SpendForm';
import {
  allClosed, dueBalances, holderName, ledgerCountries, ledgerErrorText, ledgerRows, todayIn, type Holder, type JournalEntry,
} from './ledger-model';
import type { PanelProps } from './panel';
import './ledger.css';

type PanelName = 'spend' | 'receipt' | 'opening' | 'convert' | 'revoke' | 'payoutDue';

/** One person's held-zakat ledger (WakalahLedger.dc.html, lower card) with Finance's actions on it. */
export function LedgerPerson() {
  const { t } = useTranslation();
  const me = useMe().data;
  const { personId = '' } = useParams();
  const at = screenCountry(useWorkspace().value, ledgerCountries(me?.countries));
  if (at.kind !== 'ok') return <WorkspaceGate className="page lg-page" eyebrow={t('ledger.eyebrow')} title={t('ledger.title')} kind={at.kind} />;
  return <PersonScreen key={`${at.country.countryId}:${personId}`} countryId={at.country.countryId} personId={personId} />;
}

function PersonScreen({ countryId, personId }: { countryId: string; personId: string }) {
  const { t, i18n } = useTranslation();
  const lang = (i18n.language === 'ar' ? 'ar' : 'en') as Lang;
  const me = useMe().data;
  const qc = useQueryClient();
  const country = useCountries().data?.items.find((c) => c.id === countryId);
  const tz = country?.timeZone ?? 'UTC';
  const today = todayIn(tz);
  const local = (country?.currency ?? 'USD') as CurrencyCode;
  const headers = { 'x-country-id': countryId };
  const perms = me?.countries.find((c) => c.countryId === countryId)?.permissions ?? [];
  const canRecord = perms.includes('ledger_record_spend');
  const canPayout = perms.includes('ledger_payout_revoke');
  // The statement PDF is authorised by the same permissions as the screen (LEDGER_ANY in this country), never by `export`.
  const canStatementPdf = canRecord || canPayout;

  const [panel, setPanel] = useState<PanelName | null>(null);
  const [saved, setSaved] = useState('');
  // Statement PDF: frozen on the server, made by the worker, then downloaded through the link when it is ready.
  const pdf = useExport();
  const pdfReady = pdf.state === 'ready';
  useEffect(() => { if (pdfReady) void pdf.download(); }, [pdfReady]);
  const [downloadFailure, setDownloadFailure] = useState<ReturnType<typeof ledgerErrorText> | null>(null);

  // The two screen calls: the person's holder row (wakalahs and balances) and the first page of the ledger.
  const holder = useQuery({
    queryKey: ['ledger-holder', countryId, personId],
    queryFn: async () => (await api<Page<Holder>>(`/api/ledger/holders?personId=${encodeURIComponent(personId)}&limit=1`, { headers })).items[0] ?? null,
    retry: false,
  });
  const journal = useInfiniteQuery({
    queryKey: ['ledger-journal', countryId, personId],
    queryFn: ({ pageParam }) => {
      const p = new URLSearchParams({ limit: '50' });
      if (pageParam) p.set('cursor', pageParam);
      return api<Page<JournalEntry>>(`/api/ledger/persons/${encodeURIComponent(personId)}/journal?${p}`, { headers });
    },
    initialPageParam: '',
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    retry: false,
  });

  const h = holder.data ?? null;
  const held = h?.held ?? [];
  const entries = journal.data?.pages.flatMap((pg) => pg.items) ?? [];
  const rows = ledgerRows(entries, tz, lang);
  const name = h ? holderName(h, lang) : '';
  const loadError = holder.error ?? journal.error;
  const failure = loadError ? ledgerErrorText(loadError, 'load', lang, t) : null;
  const stale = loadError instanceof ApiError && loadError.status === 422;

  const done = (message: string) => {
    setPanel(null);
    setSaved(message);
    void qc.invalidateQueries({ queryKey: ['ledger-holder', countryId, personId] });
    void qc.invalidateQueries({ queryKey: ['ledger-journal', countryId, personId] });
    void qc.invalidateQueries({ queryKey: ['ledger-holders', countryId] });
    void qc.invalidateQueries({ queryKey: ['ledger-counters', countryId] });
  };
  const panelProps: PanelProps = { countryId, personId, lang, local, today, held, onClose: () => setPanel(null), onDone: done };
  // The revoke confirm shows what leaves, so the holder row is read afresh when that dialog opens.
  const open = (p: PanelName) => {
    setSaved('');
    setPanel(panel === p ? null : p);
    if (p === 'revoke' && panel !== p) void holder.refetch();
  };

  // Statement: the CSV of the journal in the user's language (Accept-Language), saved as a file.
  const download = async () => {
    setDownloadFailure(null);
    try {
      const res = await fetch(`/api/ledger/persons/${encodeURIComponent(personId)}/statement.csv`, {
        credentials: 'include', headers: { ...headers, 'Accept-Language': lang, 'x-csrf-token': decodeURIComponent(readCookie('bms_csrf') ?? '') },
      });
      if (!res.ok) {
        let body: unknown;
        try { body = await res.json(); } catch { body = undefined; }
        throw new ApiError(res.status, body);
      }
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement('a');
      a.href = url;
      a.download = `statement-${personId}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (e) {
      setDownloadFailure(ledgerErrorText(e, 'load', lang, t));
    }
  };

  const notFound = loadError instanceof ApiError && loadError.status === 404;
  const noRecord = !notFound && holder.isSuccess && journal.isSuccess && h === null && entries.length === 0;
  const best = h?.wakalahs.find((w) => w.status === h.status) ?? null;
  const scopes = h?.scopes ?? [];
  const due = dueBalances(held);
  const closed = allClosed(held);
  const revocable = (h?.wakalahs ?? []).some((w) => w.status !== 'revoked');

  return (
    <section className="page lg-page">
      <Link to="/ledger" className="back-link lg-back"><Chevron back />{t('ledger.back')}</Link>
      <PageHeader eyebrow={t('ledger.eyebrow')} title={t('ledger.title')} />
      <p className="lg-sub">{t('ledger.intro')}</p>
      {noRecord && <Notice kind="error">{t('ledger.err.noRecord')}</Notice>}
      {failure && (
        <Notice kind="error">
          {t(failure.key, failure.vars)}{' '}
          {stale && <button type="button" className="neutral compact" onClick={() => void journal.refetch()}>{t('ledger.reload')}</button>}
        </Notice>
      )}

      {!notFound && !noRecord && (
      <section className="card emphasis lg-card lg-ledger" aria-labelledby="lg-ledger-h" data-testid="person-ledger">
        <div className="lg-ledger-head">
          <div className="lg-ledger-title">
            <h2 id="lg-ledger-h" dir="auto">{name ? t('ledger.ledgerTitle', { name }) : t('ledger.ledgerTitleNoName')}</h2>
            <span className="lg-ledger-meta">
              {best
                ? t('ledger.meta', { date: formatDay(best.validFrom, lang), scopes: scopes.map((s) => t(`intake.wakalah.scope.${s}`)).join(lang === 'ar' ? '، ' : ', ') })
                : t('ledger.metaNone')}
              {h?.householdRefCode && <> · <Ltr>{h.householdRefCode}</Ltr></>}
            </span>
          </div>
          <div className="lg-balance" data-testid="balance">
            <span className="lg-balance-label">{t('ledger.balanceLabel')}</span>
            {held.length === 0 ? <span className="lg-balance-figure">—</span> : held.map((b) => (
              <span key={b.currency} className="lg-balance-line">
                <span className="lg-balance-figure"><Ltr>{formatMoney(Money.parse(b.held, b.currency), lang)}</Ltr></span>
                {b.closed && <Badge tone="neutral">{t('ledger.closed')}</Badge>}
              </span>
            ))}
            {closed && <span className="lg-balance-label">{t('ledger.closedNote')}</span>}
            {due.map((b) => (
              <span key={b.currency} className="lg-balance-due">{t('profileMoney.payoutDue', { amount: Money.parse(b.payoutDue, b.currency).toString(), currency: b.currency })}</span>
            ))}
          </div>
        </div>

        <TableWrap label={t('ledger.ledgerTable')}>
          <table className="table lg-table">
            <thead>
              <tr>
                <th scope="col">{t('ledger.col.date')}</th>
                <th scope="col">{t('ledger.col.entry')}</th>
                <th scope="col">{t('ledger.col.scope')}</th>
                <th scope="col" className="num">{t('ledger.col.received')}</th>
                <th scope="col" className="num">{t('ledger.col.spent')}</th>
                <th scope="col" className="num">{t('ledger.col.balance')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} data-testid="ledger-row">
                  <td><DateText>{r.date}</DateText></td>
                  <td>
                    <span className="lg-strong">{t(`ledger.entry.${r.entryKind}`)}{r.account === 'payout_due' && ` · ${t('ledger.entry.dueAccount')}`}</span>
                    {r.notes.map((n) => <span key={n.key} className="lg-note">{t(n.key, n.vars)}</span>)}
                  </td>
                  <td>{r.scope ? t(`intake.wakalah.scope.${r.scope}`) : '—'}</td>
                  <td className="num lg-strong">{r.received ? <Ltr>{formatMoney(Money.parse(r.received.amount, r.received.currency), lang)}</Ltr> : ''}</td>
                  <td className="num lg-strong">{r.spent ? <Ltr>{formatMoney(Money.parse(r.spent.amount, r.spent.currency), lang)}</Ltr> : ''}</td>
                  <td className="num">
                    <Ltr>{formatMoney(Money.parse(r.balance.amount, r.balance.currency), lang)}</Ltr>
                    {r.due && <span className="lg-note">{t('profileMoney.payoutDue', { amount: Money.parse(r.due.amount, r.due.currency).toString(), currency: r.due.currency })}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
        {journal.isPending && <p className="lg-empty">{t('common.loading')}</p>}
        {journal.isSuccess && rows.length === 0 && <p className="lg-empty">{t('ledger.noEntries')}</p>}
        {journal.hasNextPage && (
          <button type="button" className="neutral lg-more" disabled={journal.isFetchingNextPage} onClick={() => void journal.fetchNextPage()}>{t('common.loadMore')}</button>
        )}

        {saved && <p role="status" className="lg-saved">{saved}</p>}
        {pdf.state === 'working' && <p role="status" className="lg-saved">{t('exports.statementWorking')}</p>}
        {pdf.state === 'slow' && <p role="status" className="lg-saved">{t('exports.statementSlow')}</p>}
        {pdf.state === 'ready' && pdf.exportRow && <p role="status" className="lg-saved">{t('exports.statementReady', { file: pdf.exportRow.fileName, time: formatDay(pdf.exportRow.dataAsOf.slice(0, 10), lang) })}{' '}<button type="button" className="compact" onClick={() => void pdf.download()}>{t('exports.download')}</button></p>}
        {pdf.error && !isCountryLocked(pdf.error) && pdf.state !== 'working' && <Notice kind="error">{apiErrorText(pdf.error, t)}</Notice>}
        {downloadFailure && <Notice kind="error">{t(downloadFailure.key, downloadFailure.vars)}</Notice>}
        <div className="lg-actions">
          {canRecord && <button type="button" className="primary" aria-expanded={panel === 'spend'} onClick={() => open('spend')}>{t('ledger.action.spend')}</button>}
          {canRecord && <button type="button" aria-expanded={panel === 'receipt'} onClick={() => open('receipt')}>{t('ledger.action.receipt')}</button>}
          {canRecord && <button type="button" aria-expanded={panel === 'opening'} onClick={() => open('opening')}>{t('ledger.action.opening')}</button>}
          {canRecord && <button type="button" aria-expanded={panel === 'convert'} onClick={() => open('convert')}>{t('ledger.action.convert')}</button>}
          <button type="button" onClick={() => void download()}>{t('ledger.action.statement')}</button>
          {canStatementPdf && <button type="button" disabled={pdf.state === 'working'} onClick={() => void pdf.start({ countryId, body: { kind: 'statement', personId, lang } })}>{t('ledger.action.statementPdf')}</button>}
          {canPayout && due.length > 0 && <button type="button" aria-expanded={panel === 'payoutDue'} onClick={() => open('payoutDue')}>{t('ledger.action.payoutDue')}</button>}
          {canPayout && h && revocable && <button type="button" className="lg-btn-danger" aria-expanded={panel === 'revoke'} onClick={() => open('revoke')}>{t('ledger.action.revoke')}</button>}
        </div>
      </section>
      )}

      {panel === 'spend' && <SpendForm {...panelProps} />}
      {panel === 'receipt' && <ReceiptForm {...panelProps} scopes={scopes.length ? scopes : (best?.scopes ?? [])} />}
      {panel === 'opening' && <OpeningBalanceForm {...panelProps} />}
      {panel === 'convert' && <ConvertForm {...panelProps} />}
      {panel === 'revoke' && h && <RevokePayoutDialog {...panelProps} holder={h} name={name} refreshing={holder.isFetching} />}
      {panel === 'payoutDue' && <PayoutDueDialog {...panelProps} />}
    </section>
  );
}
