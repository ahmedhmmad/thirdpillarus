import { WithLanguages } from '../../i18n/WithLanguages';
import { useInfiniteQuery, useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router-dom';
import { api } from '../../api/client';
import { apiErrorText } from '../../api/error-text';
import { isCountryLocked } from '../../api/locked';
import type { Page } from '../../api/hooks';
import { useWorkspace } from '../../app/workspace';
import { WorkspaceGate } from '../../app/WorkspaceGate';
import { screenCountry } from '../../app/workspace-model';
import { formatDay } from '../../i18n/format';
import { Notice } from '../../ui/Field';
import { Ltr } from '../../ui/Ltr';
import { PageHeader } from '../../ui/PageHeader';
import { useMe } from '../auth/me';
import { isOpen, type DistView, type RecipientData } from '../distributions/detail-model';
import { issueOutcome, tokenCards, type TokenCardData } from '../distributions/print-model';
import '../distributions/print.css';
import { CardFront, type CardFaceData } from './IdCardPrint';
import { preloadQr, qrDataUrl } from './qr';

/**
 * Distribution cards for the families on a distribution (the card of IDCard.dc.html, one per family). Bulk issue returns the
 * plaintext once: the page draws the QR images from it in memory and keeps nothing else. A reload, or a replay of the request,
 * shows "Tokens were shown once" and offers a new issue (which revokes the earlier tokens of this distribution).
 */
export function TokenBatchPrint() {
  const { t } = useTranslation();
  const { id = '' } = useParams();
  const me = useMe().data;
  const allowed = (me?.countries ?? []).filter((c) => c.permissions.includes('distributions'));
  const ws = useWorkspace().value;
  const at = screenCountry(ws, allowed);
  if (at.kind !== 'ok') return <WorkspaceGate className="page pr-page" title={t('tokens.title')} kind={at.kind} />;
  return <WithLanguages langs={['en', 'ar']}><Screen key={`${at.country.countryId}:${id}`} id={id} countryId={at.country.countryId} /></WithLanguages>;
}

interface Printable { card: CardFaceData; key: string }

function Screen({ id, countryId }: { id: string; countryId: string }) {
  const { t, i18n } = useTranslation();
  const en = i18n.getFixedT('en');
  const headers = { 'x-country-id': countryId };
  const view = useQuery({ queryKey: ['dist', countryId, id, 'view'], retry: false, queryFn: () => api<DistView>(`/api/distributions/${id}`, { headers }) });
  // Names come before the issue: if they cannot be read, nothing is issued and no plaintext is lost.
  const recipients = useInfiniteQuery({
    queryKey: ['dist', countryId, id, 'recipients'], initialPageParam: '', enabled: view.isSuccess,
    queryFn: ({ pageParam }) => api<Page<RecipientData>>(`/api/distributions/${id}/recipients?${new URLSearchParams({ limit: '200', ...(pageParam ? { cursor: pageParam } : {}) })}`, { headers }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  useEffect(() => { if (recipients.hasNextPage && !recipients.isFetchingNextPage) void recipients.fetchNextPage(); }, [recipients]);

  const [confirming, setConfirming] = useState(false);
  const [cards, setCards] = useState<Printable[] | null>(null);
  const [shownOnce, setShownOnce] = useState(false);
  const [none, setNone] = useState(false);
  // One key per attempt: a retry of a lost response replays (and gets no plaintext); a deliberate new issue makes a new key.
  const key = useRef(crypto.randomUUID());
  const issue = useMutation({
    mutationFn: async (rows: RecipientData[]) => {
      await preloadQr();
      const res = await api<{ items?: { recipientId: string; householdId: string; token: string }[]; tokensShownOnce?: boolean }>(`/api/distributions/${id}/tokens`, {
        method: 'POST', headers: { ...headers, 'Idempotency-Key': key.current }, json: {},
      });
      const out = issueOutcome(res);
      if (out.kind !== 'cards') return out;
      const list: TokenCardData[] = tokenCards(out.items, rows);
      const qrs = await Promise.all(list.map((c) => qrDataUrl(c.token)));
      return { kind: 'printable' as const, cards: list.map((c, i): Printable => ({ key: c.recipientId, card: { ref: c.ref, nameEn: c.name, nameAr: '', line: '', qr: qrs[i]! } })) };
    },
    onSuccess: (r) => {
      setConfirming(false);
      if (r.kind === 'printable') { setCards(r.cards); setShownOnce(false); key.current = crypto.randomUUID(); } else { setCards(null); setShownOnce(r.kind === 'shown_once'); setNone(r.kind === 'none'); key.current = crypto.randomUUID(); }
    },
    onError: () => setConfirming(false),
  });

  const back = <Link to={`/distributions/${id}`} className="dl-link noprint">{t('tokens.back')}</Link>;
  if (view.isPending) return <section className="page pr-page"><p>{t('common.loading')}</p></section>;
  if (view.isError) return <section className="page pr-page">{back}{!isCountryLocked(view.error) && <Notice kind="error">{apiErrorText(view.error, t)}</Notice>}</section>;
  const d = view.data;
  const rows = recipients.data?.pages.flatMap((p) => p.items) ?? [];
  const loading = recipients.isPending || recipients.hasNextPage;
  const open = isOpen(d);
  const line2 = `${formatDay(d.date, 'en')}${d.locationName ? ` · ${d.locationName}` : ''}`;
  const printable = (cards ?? []).map((c) => ({ ...c, card: { ...c.card, line: d.title, line2, ...(c.card.nameEn === '' ? { nameEn: en('tokens.noName') } : /[\u0600-\u06FF]/.test(c.card.nameEn) ? { nameEn: '', nameAr: c.card.nameEn } : {}) } }));

  return (
    <section className="page pr-page">
      {back}
      <div className="noprint">
        <PageHeader eyebrow={`${d.refCode}`} title={t('tokens.title')} titleDir="auto"
          actions={cards ? <button type="button" className="primary" onClick={() => window.print()}>{t('tokens.print')}</button> : undefined} />
      </div>
      <p className="pr-note noprint"><span dir="auto">{d.title}</span> · <Ltr>{d.refCode}</Ltr>. {t('tokens.intro')}</p>
      {recipients.isError && !isCountryLocked(recipients.error) && <Notice kind="error">{apiErrorText(recipients.error, t)}</Notice>}
      {issue.isError && !isCountryLocked(issue.error) && <Notice kind="error">{apiErrorText(issue.error, t)}</Notice>}
      {!open && <Notice kind="error">{t(d.status === 'closed' ? 'errors.token_reissue_closed' : 'errors.distribution_cancelled', { distributionRef: d.refCode })}</Notice>}
      {none && <Notice kind="error">{t('tokens.none')}</Notice>}
      {shownOnce && <Notice kind="error">{t('tokens.shownOnce')}</Notice>}
      {!cards && open && !confirming && (
        <>
          <div className="pr-actions noprint">
            <button type="button" className="primary" disabled={loading || rows.length === 0} onClick={() => { issue.reset(); setShownOnce(false); setNone(false); setConfirming(true); }}>{t(loading ? 'common.loading' : 'tokens.issue')}</button>
          </div>
          <p className="pr-note-small noprint">{rows.length === 0 && !loading ? t('tokens.noRecipients') : t('tokens.reloadNote')}</p>
        </>
      )}
      {!cards && open && confirming && (
        <div className="card pr-confirm noprint" role="alertdialog" aria-labelledby="tk-confirm-h">
          <h2 id="tk-confirm-h">{t('tokens.confirmTitle')}</h2>
          <p>{t('tokens.confirmBody', { count: rows.filter((r) => r.status !== 'removed').length })}</p>
          <div className="pr-actions">
            <button type="button" className="primary" disabled={issue.isPending} onClick={() => issue.mutate(rows)}>{t(issue.isPending ? 'tokens.issuing' : 'tokens.confirm')}</button>
            <button type="button" disabled={issue.isPending} onClick={() => setConfirming(false)}>{t('tokens.cancel')}</button>
          </div>
        </div>
      )}
      {cards && (
        <div className="idc-sheet">
          <p className="pr-note-small noprint">{t('tokens.printHint', { count: cards.length })}</p>
          <div className="idc-batch" data-testid="token-cards">
            {printable.map((c) => <div key={c.key} className="idc-cell"><CardFront card={c.card} /></div>)}
          </div>
        </div>
      )}
    </section>
  );
}
