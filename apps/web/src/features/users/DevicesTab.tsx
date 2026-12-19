import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api/client';
import { apiErrorText } from '../../api/error-text';
import { isCountryLocked } from '../../api/locked';
import { formatDate, type Lang } from '../../i18n/format';
import { Badge, type Tone } from '../../ui/Badge';
import { Field, Notice } from '../../ui/Field';
import { Ltr } from '../../ui/Ltr';
import { TableWrap } from '../../ui/TableWrap';
import { TextInput } from '../../ui/inputs';
import { useMe } from '../auth/me';
import { canOrderWipe, canRevoke, deviceState, type DeviceRow, type DeviceState } from './devices-model';

const TONE: Record<DeviceState, Tone> = { active: 'success', revoked: 'neutral', wipeOrdered: 'warn', wiped: 'neutral' };
type Action = { id: string; kind: 'revoke' | 'wipe' };

/**
 * The phones a user signed in on (a mockup gap: the Users table and button classes only). Revoke and Order wipe each ask for a
 * reason first; the API records it in the audit log and refuses with `device_scope` for a user outside the caller's countries.
 */
export function DevicesTab({ userId }: { userId: string }) {
  const { t, i18n } = useTranslation();
  const lang = (i18n.language === 'ar' ? 'ar' : 'en') as Lang;
  const qc = useQueryClient();
  const myId = useMe().data?.id;
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const key = ['user-devices', userId] as const;
  const list = useQuery({ queryKey: key, queryFn: () => api<{ items: DeviceRow[] }>(`/api/users/${userId}/devices`), retry: false });
  const [action, setAction] = useState<Action | null>(null);
  const [reason, setReason] = useState('');
  const [missing, setMissing] = useState(false);
  const [done, setDone] = useState(false);

  const run = useMutation({
    mutationFn: (a: Action) => api(`/api/devices/${a.id}/${a.kind}`, { json: { reason: reason.trim() } }),
    onSuccess: async () => {
      setAction(null); setReason(''); setMissing(false); setDone(true);
      await qc.invalidateQueries({ queryKey: key });
    },
  });
  const open = (a: Action) => { run.reset(); setDone(false); setMissing(false); setReason(''); setAction(a); };
  const confirm = () => {
    if (!action) return;
    if (!reason.trim()) return setMissing(true);
    setMissing(false);
    run.mutate(action);
  };

  if (list.isPending) return <p>{t('common.loading')}</p>;
  if (list.isError) return isCountryLocked(list.error) ? null : <Notice kind="error">{apiErrorText(list.error, t)}</Notice>;
  const items = list.data.items;
  return (
    <div className="card us-devices">
      <h3>{t('users.devices.title')}</h3>
      <p className="us-hint">{t('users.devices.intro')}</p>
      {items.length === 0 ? <p>{t('users.devices.none')}</p> : (
        <TableWrap>
          <table className="table us-table">
            <thead><tr><th>{t('users.devices.model')}</th><th>{t('users.devices.platform')}</th><th>{t('users.devices.appVersion')}</th><th>{t('users.devices.lastSeen')}</th><th>{t('users.devices.status')}</th><th /></tr></thead>
            <tbody>
              {items.map((d) => {
                const s = deviceState(d);
                return (
                    <tr key={d.id}>
                      <td><span className="us-user-name" dir="auto">{d.model}</span><span className="us-user-email"><Ltr>{d.osVersion}</Ltr></span></td>
                      <td>{t(`users.devices.${d.platform}`)}</td>
                      <td><Ltr>{d.appVersion}</Ltr></td>
                      <td>{formatDate(new Date(d.lastSeenAt), tz, tz, lang)}</td>
                      <td><Badge tone={TONE[s]}>{t(`users.devices.state.${s}`)}</Badge></td>
                      <td className="us-manage-cell">
                        <span className="us-actions">
                          {canRevoke(s) && <button type="button" className="compact" aria-label={t('users.devices.revokeAria', { model: d.model })} onClick={() => open({ id: d.id, kind: 'revoke' })}>{t('users.devices.revoke')}</button>}
                          {canOrderWipe(s) && <button type="button" className="compact danger" aria-label={t('users.devices.wipeAria', { model: d.model })} onClick={() => open({ id: d.id, kind: 'wipe' })}>{t('users.devices.wipe')}</button>}
                        </span>
                      </td>
                    </tr>
                );
              })}
            </tbody>
          </table>
        </TableWrap>
      )}
      {action && (() => {
        const d = items.find((x) => x.id === action.id);
        if (!d) return null;
        return (
          <form className="us-confirm" onSubmit={(e) => { e.preventDefault(); confirm(); }}>
            <p className="us-hint">{t(action.kind === 'revoke' ? 'users.devices.revokeQuestion' : 'users.devices.wipeQuestion', { model: d.model })}</p>
            {myId && d.userId === myId && <p className="us-hint">{t('users.devices.ownPhone')}</p>}
            <Field id={`dev-reason-${d.id}`} label={t('users.devices.reasonLabel')} error={missing ? t('users.devices.reasonRequired') : undefined}>
              {(id, a11y) => <TextInput id={id} value={reason} onValueChange={setReason} {...a11y} />}
            </Field>
            <div className="us-actions">
              <button type="submit" className="danger" disabled={run.isPending}>{t(action.kind === 'revoke' ? 'users.devices.revokeConfirm' : 'users.devices.wipeConfirm')}</button>
              <button type="button" onClick={() => { setAction(null); setMissing(false); }}>{t('common.cancel')}</button>
            </div>
          </form>
        );
      })()}
      {run.isError && !isCountryLocked(run.error) && <Notice kind="error">{apiErrorText(run.error, t)}</Notice>}
      {done && !run.isError && <Notice kind="ok">{t('users.devices.done')}</Notice>}
    </div>
  );
}
