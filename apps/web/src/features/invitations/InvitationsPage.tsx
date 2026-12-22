import { useDeferredValue, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { apiErrorText } from '../../api/error-text';
import { useCountries } from '../../api/hooks';
import { useWorkspace } from '../../app/workspace';
import { BeneficiaryGate, BeneficiaryHeader } from '../../app/BeneficiaryHeader';
import { screenCountry } from '../../app/workspace-model';
import type { Lang } from '../../i18n/format';
import { Badge } from '../../ui/Badge';
import { EmptyState } from '../../ui/EmptyState';
import { Notice } from '../../ui/Field';
import { DateText, Ltr } from '../../ui/Ltr';
import { TableWrap } from '../../ui/TableWrap';
import { useMe } from '../auth/me';
import { InvitePanel } from './InvitePanel';
import { canCopy, channelText, detailText, resendKey } from './invitation-text';
import { cancelInvitation, dayText, fetchLink, resendInvitation, statusTone, STATUSES, useAction, useInvitationCounts, useInvitations, useRefreshInvitations, type InvitationRow } from './invitations-api';
import './invitations.css';

/** The mockup's pills. Queued and Delivered are steps between Sent and Opened: their rows show under All. */
const PILLS = STATUSES.filter((s) => s !== 'queued' && s !== 'delivered');

/** Invitations (Invitations.dc.html): who was invited to apply, what became of each link, and the actions on it. */
export function InvitationsPage() {
  const me = useMe().data;
  const allowed = (me?.countries ?? []).filter((c) => c.permissions.includes('invitations'));
  const at = screenCountry(useWorkspace().value, allowed);
  if (at.kind !== 'ok') return <BeneficiaryGate className="page inv-page" kind={at.kind} />;
  return <Screen key={at.country.countryId} countryId={at.country.countryId} />;
}

function Screen({ countryId }: { countryId: string }) {
  const { t, i18n } = useTranslation();
  const lang: Lang = i18n.language === 'ar' ? 'ar' : 'en';
  const country = useCountries().data?.items.find((c) => c.id === countryId);
  const open = country?.settings.applicationsOpen === true;
  const [status, setStatus] = useState('');
  const [text, setText] = useState('');
  const q = useDeferredValue(text);
  const [panel, setPanel] = useState(false);
  const [cancelling, setCancelling] = useState<InvitationRow | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const counts = useInvitationCounts(countryId).data ?? {};
  const list = useInvitations(countryId, status, q);
  const rows = useMemo(() => list.data?.pages.flatMap((p) => p.items) ?? [], [list.data]);
  const refresh = useRefreshInvitations(countryId);
  const total = STATUSES.reduce((n, s) => n + (counts[s] ?? 0), 0);

  return (
    <section className="page inv-page">
      <BeneficiaryHeader
        subtitle={t('invitations.intro')}
        actions={<button type="button" className="primary" disabled={!open} aria-expanded={panel} onClick={() => setPanel(!panel)}>{`＋ ${t('invitations.invite')}`}</button>}
      >
        {panel && <InvitePanel countryIds={[countryId]} onClose={() => setPanel(false)} />}
      </BeneficiaryHeader>
      {!open && <Notice kind="error">{t('invitations.closedBanner')}</Notice>}
      {notice && <Notice kind="ok">{notice}</Notice>}
      {cancelling && (
        <CancelPanel
          key={cancelling.id}
          row={cancelling}
          countryId={countryId}
          onClose={() => setCancelling(null)}
          onDone={() => { setNotice(t('invitations.cancelled', { name: cancelling.name })); setCancelling(null); void refresh(); }}
        />
      )}
      <div className="inv-filters">
        <div role="group" aria-label={t('invitations.statusLabel')} className="inv-pills">
          <button type="button" className="pill" aria-pressed={status === ''} onClick={() => setStatus('')}>{`${t('invitations.all')} · ${total}`}</button>
          {PILLS.map((s) => (
            <button key={s} type="button" className="pill" aria-pressed={status === s} onClick={() => setStatus(s)}>{`${t(`invitations.status.${s}`)} · ${counts[s] ?? 0}`}</button>
          ))}
        </div>
        <input type="search" className="inv-search" aria-label={t('invitations.searchLabel')} placeholder={t('invitations.search')} value={text} onChange={(e) => setText(e.target.value)} />
      </div>
      {list.isPending ? <p aria-busy="true">{t('common.loading')}</p>
        : list.isError ? <Notice kind="error">{apiErrorText(list.error, t)}</Notice>
        : rows.length === 0 ? <EmptyState>{status || q.trim() ? t('invitations.emptyFiltered') : t('invitations.empty')}</EmptyState>
        : (
          <div className="card inv-card">
            <TableWrap label={t('invitations.title')}>
              <table className="table inv-table">
                <thead>
                  <tr>
                    <th scope="col">{t('invitations.cols.invited')}</th>
                    <th scope="col">{t('invitations.cols.sent')}</th>
                    <th scope="col">{t('invitations.cols.status')}</th>
                    <th scope="col">{t('invitations.cols.expires')}</th>
                    <th scope="col"><span className="inv-sr">{t('invitations.cols.actions')}</span></th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <Row key={r.id} row={r} countryId={countryId} lang={lang} onCancel={() => setCancelling(r)} onDone={(m) => { setNotice(m); void refresh(); }} />
                  ))}
                </tbody>
              </table>
            </TableWrap>
            {list.hasNextPage && (
              <div className="inv-more"><button type="button" className="neutral" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>{t('invitations.loadMore')}</button></div>
            )}
          </div>
        )}
      <p className="inv-help">{t('invitations.footnote')}</p>
    </section>
  );
}

function Row({ row: r, countryId, lang, onCancel, onDone }: { row: InvitationRow; countryId: string; lang: Lang; onCancel: () => void; onDone: (message: string) => void }) {
  const { t } = useTranslation();
  const [link, setLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const resend = useAction(() => resendInvitation(countryId, r.id), () => onDone(t('invitations.resent', { name: r.name })));
  const copy = useAction(() => fetchLink(countryId, r.id), async (res) => {
    try {
      await navigator.clipboard.writeText(res.link);
      setCopied(true);
      setLink(null);
    } catch {
      setLink(res.link); // no clipboard (an insecure page, a refused permission): the link is shown to copy by hand
    }
  });
  const failure = resend.error ?? copy.error;
  return (
    <>
      <tr className="inv-row">
        <td><span className="inv-who" dir="auto">{r.name}</span><div className="inv-sub">{r.phone ? <Ltr>{r.phone}</Ltr> : r.email ? <Ltr>{r.email}</Ltr> : '—'}</div></td>
        <td><DateText>{dayText(r.createdAt, lang)}</DateText><div className="inv-sub">{`${r.sentBy?.name ?? '—'} · ${channelText(r, t)}`}</div></td>
        <td><Badge tone={statusTone(r.status)} compact>{t(`invitations.status.${r.status}`)}</Badge><div className="inv-sub">{detailText(r, t)}</div></td>
        <td className="inv-nowrap">{r.canAct ? <DateText>{dayText(r.expiresAt, lang)}</DateText> : '—'}</td>
        <td className="inv-actions">
          {r.status === 'submitted' && r.householdId && <Link className="inv-view" to={`/beneficiaries/${r.householdId}`}>{t('invitations.viewApplication')}</Link>}
          {r.canAct && (
            <>
              <button type="button" className="compact" disabled={resend.isPending} onClick={() => resend.mutate()}>{t(resendKey(r))}</button>
              {canCopy(r) && <button type="button" className="inv-linkbtn" disabled={copy.isPending} onClick={() => copy.mutate()}>{copied ? `${t('invitations.copied')} ✓` : t('invitations.copy')}</button>}
              {canCopy(r) && <button type="button" className="inv-linkbtn inv-danger" onClick={onCancel}>{t('invitations.cancel')}</button>}
            </>
          )}
        </td>
      </tr>
      {(failure || link) && (
        <tr className="inv-row-extra">
          <td colSpan={5}>
            {failure && <Notice kind="error">{apiErrorText(failure, t)}</Notice>}
            {link && (
              <label className="inv-copybox">
                <span>{t('invitations.copyFailed')}</span>
                <input readOnly dir="ltr" value={link} onFocus={(e) => e.currentTarget.select()} />
              </label>
            )}
          </td>
        </tr>
      )}
    </>
  );
}

function CancelPanel({ row, countryId, onClose, onDone }: { row: InvitationRow; countryId: string; onClose: () => void; onDone: () => void }) {
  const { t } = useTranslation();
  const [reason, setReason] = useState('');
  const [short, setShort] = useState(false);
  const cancel = useAction(() => cancelInvitation(countryId, row.id, reason.trim()), onDone);
  return (
    <form className="card inv-cancel" noValidate aria-labelledby="inv-cancel-h" onSubmit={(e) => { e.preventDefault(); if (!reason.trim()) { setShort(true); return; } setShort(false); cancel.mutate(); }}>
      <h2 id="inv-cancel-h">{t('invitations.cancelTitle', { name: row.name })}</h2>
      <div className="field">
        <label className="label" htmlFor="inv-cancel-reason">{t('invitations.cancelReason')}</label>
        <textarea id="inv-cancel-reason" dir="auto" rows={2} value={reason} aria-invalid={short || undefined} aria-describedby={short ? 'inv-cancel-err' : undefined} onChange={(e) => setReason(e.target.value)} />
        {short && <span id="inv-cancel-err" role="alert" className="field-error">{t('invitations.cancelReasonRequired')}</span>}
      </div>
      {cancel.isError && <Notice kind="error">{apiErrorText(cancel.error, t)}</Notice>}
      <div className="inv-buttons">
        <button type="submit" className="primary" disabled={cancel.isPending}>{t('invitations.cancelConfirm')}</button>
        <button type="button" className="neutral" onClick={onClose}>{t('invitations.cancelKeep')}</button>
      </div>
    </form>
  );
}
