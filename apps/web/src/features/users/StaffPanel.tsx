import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { PermissionName } from '@bms/shared';
import { api, ApiError } from '../../api/client';
import { nameFor, type CountryRow } from '../../api/hooks';
import { Field, Notice } from '../../ui/Field';
import { TextInput } from '../../ui/inputs';
import { lostWith } from './access-model';
import { ORDER } from './EditUser';
import { userErrorKey } from './errors';
import { HeldFamilies, Question, useAccessWords, useUserActions, type UserRow } from './user-actions';

/** Their permission was taken away while the request ran. The text for this code is about adding someone, so say the general one here. */
const errorKey = (e: unknown): string =>
  e instanceof ApiError && (e.body as { error?: string } | null)?.error === 'staff_country_not_allowed' ? 'users.err.needsAdmin' : userErrorKey(e);

/**
 * One of their own staff, for a Country Manager who may register staff (`staff_accounts`): take permissions away, send the invitation
 * again, deactivate. Roles, giving permissions, passwords and reactivating are for a System Admin.
 */
export function StaffPanel({ user, countries, onClose }: { user: UserRow; countries: CountryRow[]; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const [reason, setReason] = useState('');
  const [ask, setAsk] = useState<'resend' | 'deactivate' | { countryId: string; permission: PermissionName } | null>(null);
  const a = useUserActions(user, reason);
  const { cname, join, roleLine } = useAccessWords(countries);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  const id = (s: string) => `sp-${s}-${user.id}`;
  const label = (p: PermissionName) => t(`users.perms.${p}.label`);
  const open = (q: typeof ask) => { a.setDone(null); a.setHeld(null); setAsk(q); };
  const yes = (fn: () => Promise<unknown>) => { setAsk(null); a.guarded(fn); };
  const cancel = () => setAsk(null);
  const remove = async (countryId: string, permission: PermissionName) => {
    await api(`${a.base}/overrides`, { json: { countryId, permission, effect: 'revoke', reason } });
    return t('users.removePermDone', { permission: label(permission) });
  };

  return (
    <div className="manage">
      <div className="us-edit">
        <h2 ref={heading} tabIndex={-1}>{t('users.editTitle')}</h2>
        <div className="grid">
          <Field id={id('name')} label={t('users.fullName')}>{(x) => <input id={x} readOnly dir="auto" value={nameFor(user, i18n.language)} />}</Field>
          <Field id={id('email')} label={t('users.workEmail')}>{(x) => <input id={x} readOnly dir="ltr" value={user.email} />}</Field>
        </div>
        {(user.access ?? []).map((c) => {
          const held = ORDER.filter((p) => c.permissions.includes(p));
          const asked = ask !== null && typeof ask === 'object' && ask.countryId === c.countryId ? ask.permission : null;
          const also = asked ? lostWith(c, asked) : [];
          return (
            <div key={c.countryId} role="group" aria-labelledby={id(c.countryId)} className="us-block">
              <div className="us-perms-head">
                <span id={id(c.countryId)} className="label">{`${cname(c.countryId)} · ${roleLine({ ...c, countryIds: [c.countryId] })}`}</span>
                <span className="us-hint">{t(held.length ? 'users.staffPermsHelp' : 'users.staffNoPerms')}</span>
              </div>
              {asked && (
                <Question key={asked} id={id(`q-${c.countryId}`)} opener={id(`rm-${c.countryId}-${asked}`)} text={t('users.removePermConfirm', { permission: label(asked), country: cname(c.countryId), email: user.email })}
                  yes={t('users.removePermYes')} danger busy={a.run.isPending} onYes={() => yes(() => remove(c.countryId, asked))} onCancel={cancel}>
                  {also.length > 0 ? <p className="us-hint">{t('users.removePermAlso', { permissions: join(also.map(label)) })}</p> : null}
                </Question>
              )}
              <div className="us-perms">
                {held.map((p) => (
                  <div key={p} className="us-perm us-perm-held">
                    <span>
                      <span className="us-perm-name">{label(p)}</span>
                      <span className="us-perm-note">{t(`users.perms.${p}.note`)}</span>
                    </span>
                    <button id={id(`rm-${c.countryId}-${p}`)} type="button" className="compact" disabled={a.run.isPending} aria-label={t('users.removePermAria', { permission: label(p), country: cname(c.countryId) })}
                      onClick={() => open({ countryId: c.countryId, permission: p })}>{t('users.removeGrant')}</button>
                  </div>
                ))}
              </div>
            </div>
          );
        })}
        <Field id={id('reason')} label={t('common.reasonOptional')}>{(x) => <TextInput id={x} value={reason} onValueChange={setReason} />}</Field>
      </div>

      {user.deactivatedAt && <p className="us-hint">{t('users.reactivateWho')}</p>}
      <div className="us-actions">
        {!user.deactivatedAt && a.pending && ask !== 'resend' && <button id={id('resend')} type="button" disabled={a.run.isPending} onClick={() => open('resend')}>{t('users.resendInvite')}</button>}
        {!user.deactivatedAt && ask !== 'deactivate' && !a.held && <button id={id('off')} type="button" className="danger" disabled={a.run.isPending} onClick={() => open('deactivate')}>{t('users.deactivate')}</button>}
        <button type="button" onClick={onClose}>{t('users.close')}</button>
      </div>
      {ask === 'resend' && a.pending && (
        <Question id={id('resend-q')} opener={id('resend')} text={t('users.resendInviteConfirm', { email: user.email })} yes={t('users.resendInviteYes')} busy={a.run.isPending} onYes={() => yes(a.credential)} onCancel={cancel} />
      )}
      {ask === 'deactivate' && !user.deactivatedAt && (
        <Question id={id('off-q')} opener={id('off')} text={t('users.deactivateConfirm', { email: user.email })} yes={t('users.deactivateYes')} danger busy={a.run.isPending} onYes={() => yes(() => a.deactivate(false))} onCancel={cancel}>
          <p className="us-hint">{t('users.deactivateUndo')}</p>
        </Question>
      )}
      {!user.deactivatedAt && <HeldFamilies user={user} opener={id('off')} actions={a} cname={cname}><p className="us-hint">{t('users.deactivateUndo')}</p></HeldFamilies>}
      {a.run.isError && <Notice kind="error">{t(errorKey(a.run.error))}</Notice>}
      {a.done && !a.run.isError && <Notice kind="ok">{a.done}</Notice>}
    </div>
  );
}
