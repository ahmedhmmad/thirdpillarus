import { useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../../api/client';
import { apiErrorText } from '../../api/error-text';
import { Badge } from '../../ui/Badge';
import { Notice } from '../../ui/Field';
import { Ltr } from '../../ui/Ltr';
import { TextInput } from '../../ui/inputs';
import { NotSent } from './MessagingBlock';
import { messageTone, personName, reachKey } from './reach-api';
import type { HouseholdReach, ReachDigitalId, ReachPerson } from './types';

interface Sent { message: { status: 'queued' | 'suppressed'; reason?: string }; email: { status: 'queued' | 'suppressed' } | null }

/** The people who can hold a digital ID: the living head, and the living spouse where the country issues spouse cards. */
export function holdersOf(reach: HouseholdReach): ReachPerson[] {
  return reach.persons.filter((p) => !p.deceased && (p.role === 'head' || (p.role === 'spouse' && reach.spouseCards)));
}

/**
 * "Digital ID" of Profile.dc.html: one card per holder with its state, how the link was sent, and staff's actions. The link is never shown
 * here and never leaves the server except in the family's own message. Send again uses the same link; replacing revokes the old one at once.
 * A family that is not `active` gets no new ID (the server refuses it): the block says what makes it active.
 */
export function DigitalIdBlock({ active, reach, householdId, countryId, canEdit }: { active: boolean; reach: HouseholdReach; householdId: string; countryId: string; canEdit: boolean }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const qc = useQueryClient();
  const holders = holdersOf(reach);
  const live = reach.digitalIds.filter((d) => d.revokedAt === null);
  const [done, setDone] = useState<{ holder: string; result: Sent } | null>(null);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [reasonErr, setReasonErr] = useState(false);
  // One id per click still unanswered: a retry after a dropped connection is the same request.
  const key = useRef(crypto.randomUUID());
  const base = `/api/households/${encodeURIComponent(householdId)}/digital-id`;
  const headers = (idem: boolean) => ({ 'x-country-id': countryId, ...(idem ? { 'Idempotency-Key': key.current } : {}) });
  const refresh = () => qc.invalidateQueries({ queryKey: reachKey(householdId) });

  const act = useMutation({
    mutationFn: async (a: { kind: 'resend' | 'reissue' | 'revoke'; holder: string; reason?: string }) => {
      if (a.kind === 'revoke') return { holder: a.holder, result: null as Sent | null, ...(await api<{ revoked: number }>(`${base}/revoke`, { headers: headers(false), json: { holderPersonId: a.holder, reason: a.reason } })) };
      const r = await api<{ sent: Sent[] | Sent }>(`${base}/${a.kind}`, { headers: headers(true), json: { holderPersonId: a.holder } });
      const first = Array.isArray(r.sent) ? r.sent[0] : r.sent;
      return { holder: a.holder, result: first ?? null };
    },
    onError: () => { key.current = crypto.randomUUID(); },
    onSuccess: async (r) => {
      key.current = crypto.randomUUID();
      setDone(r.result ? { holder: r.holder, result: r.result } : null);
      setRevoking(null);
      setReason('');
      await refresh();
    },
  });

  const submitRevoke = (holder: string) => {
    if (!reason.trim()) { setReasonErr(true); return; }
    setReasonErr(false);
    act.mutate({ kind: 'revoke', holder, reason: reason.trim() });
  };
  const noHead = !reach.persons.some((p) => p.role === 'head' && !p.deceased);

  return (
    <section className="card reach-block" aria-labelledby="reach-id-h">
      <div className="reach-head">
        <h2 id="reach-id-h">{t('reach.id.title')}</h2>
        <p className="hh-muted">{t(reach.digitalIdOnApproval ? 'reach.id.helpOn' : 'reach.id.helpOff')}</p>
      </div>
      {!active && <p className="hh-muted" role="status">{t('reach.id.notActive')}</p>}
      {active && noHead && <p className="hh-muted" role="status">{t('reach.id.noHead')}</p>}
      {holders.length === 0 && <p className="hh-muted">{t('reach.id.noHolders')}</p>}
      <ul className="reach-ids">
        {holders.map((p) => {
          const current: ReachDigitalId | undefined = live.find((d) => d.holderPersonId === p.id);
          const last = current?.lastMessage ?? null;
          const justNow = done?.holder === p.id ? done.result : null;
          return (
            <li key={p.id} className="tile reach-id" data-holder={p.id}>
              <div className="reach-id-head">
                <strong dir="auto">{personName(p, lang)}</strong>
                <span className="hh-meta">{t(`beneficiaries.roles.${p.role}`, { defaultValue: t('beneficiaries.other') })}</span>
                <Badge tone={current ? 'solid' : 'muted'}>{t(current ? 'reach.id.active' : 'reach.id.none')}</Badge>
              </div>
              {current && (
                <p className="hh-meta">
                  {t('reach.id.issued')} <Ltr>{current.issuedAt.slice(0, 10)}</Ltr>
                  {last ? <> · {t(`messages.channel.${last.channel}`)}: <Badge tone={messageTone(last.status)} compact>{t(`messages.status.${last.status}`, { defaultValue: last.status })}</Badge></> : <> · {t('reach.id.neverSent')}</>}
                  {last?.status === 'suppressed' && last.suppressReason ? <> <NotSent reason={last.suppressReason} /></> : null}
                </p>
              )}
              {justNow && (
                <p className="hh-meta" role="status">
                  {justNow.message.status === 'queued' ? t('reach.id.queued') : <NotSent reason={justNow.message.reason ?? 'no_consent'} />}
                </p>
              )}
              {canEdit && (
                <div className="hh-actions">
                  {current && <button type="button" className="neutral" disabled={act.isPending} onClick={() => act.mutate({ kind: 'resend', holder: p.id })}>{t('reach.id.resend')}</button>}
                  {current && active && <button type="button" className="neutral" disabled={act.isPending} onClick={() => act.mutate({ kind: 'reissue', holder: p.id })}>{t('reach.id.reissue')}</button>}
                  {current && <button type="button" className="neutral" disabled={act.isPending} onClick={() => { setRevoking(revoking === p.id ? null : p.id); setReasonErr(false); }}>{t('reach.id.revoke')}</button>}
                  {!current && active && <button type="button" disabled={act.isPending} onClick={() => act.mutate({ kind: 'reissue', holder: p.id })}>{t('reach.id.issue')}</button>}
                </div>
              )}
              {canEdit && revoking === p.id && (
                <form className="reach-revoke" noValidate onSubmit={(e) => { e.preventDefault(); submitRevoke(p.id); }}>
                  <label htmlFor={`rv-${p.id}`}>{t('reach.id.revokeReason')}</label>
                  <TextInput id={`rv-${p.id}`} value={reason} onValueChange={setReason} aria-invalid={reasonErr || undefined} />
                  {reasonErr && <p role="alert" className="error">{t('reach.id.reasonRequired')}</p>}
                  <div className="hh-actions"><button type="submit" className="danger" disabled={act.isPending}>{t('reach.id.revokeConfirm')}</button></div>
                </form>
              )}
            </li>
          );
        })}
      </ul>
      {act.isError && <Notice kind="error">{apiErrorText(act.error, t)}</Notice>}
    </section>
  );
}
