import { useMutation, useQueryClient } from '@tanstack/react-query';
import { REMINDER_REPEATS, purposeTimings, type MessagePurpose } from '@bms/shared';
import { useTranslation } from 'react-i18next';
import { apiErrorText } from '../../api/error-text';
import { Notice } from '../../ui/Field';
import { saveTypeSetting, useTypeSettings, type TypeChange, type TypeSetting } from './messages-api';

/** Mockup order: the manual invitation is listed apart, then the automatic types. */
const ORDER = ['application_received', 'approval_digital_id', 'distribution_reminder', 'waiting_list', 'not_approved', 'additional_document'] as const;

/** What each message type does and when (Communications.dc.html, the rules list). System Admin only: the API refuses anyone else. */
export function MessageTypes({ countryId }: { countryId: string }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const q = useTypeSettings(countryId);
  const save = useMutation({
    mutationFn: (c: TypeChange) => saveTypeSetting(countryId, c),
    onSuccess: (list) => qc.setQueryData(['message-types', countryId], list),
  });
  if (q.isPending) return <p aria-busy="true">{t('common.loading')}</p>;
  if (q.isError) return <Notice kind="error">{apiErrorText(q.error, t)}</Notice>;
  const by = new Map(q.data.map((s) => [s.purpose, s]));
  const change = (s: TypeSetting, patch: Partial<TypeChange>) =>
    save.mutate({ purpose: s.purpose, enabled: s.enabled, timing: s.timing, ...(s.repeat ? { repeat: s.repeat } : {}), ...patch });
  const name = (p: string) => t(`messages.types.names.${p}`);
  const sw = (s: TypeSetting) => (
    <button type="button" role="switch" className="msg-switch" aria-checked={s.enabled} aria-label={name(s.purpose)} disabled={save.isPending || (!s.templateMapped && !s.enabled)} onClick={() => change(s, { enabled: !s.enabled })} />
  );
  const inv = by.get('invitation');
  return (
    <div className="msg-stack">
      <p className="msg-help">{t('messages.types.help')}</p>
      {save.isError && <Notice kind="error">{apiErrorText(save.error, t)}</Notice>}
      <div className="card">
        <ul className="msg-types">
          {inv && (
            <li className="msg-type">
              <div className="msg-type-head">
                <span className="msg-type-name"><strong>{name('invitation')}</strong></span>
                {sw(inv)}
              </div>
              <span className="msg-type-note">{t('messages.types.manual')}</span>
              {!inv.templateMapped && <span className="msg-type-note">{t('messages.types.noTemplate')}</span>}
            </li>
          )}
          {ORDER.map((p) => {
            const s = by.get(p);
            if (!s) return null;
            const id = `msg-type-${p}`;
            return (
              <li key={p} className="msg-type">
                <div className="msg-type-head">
                  <span className="msg-type-name"><strong>{name(p)}</strong><span className="msg-type-note">{t(`messages.types.triggers.${p}`)}</span></span>
                  {sw(s)}
                </div>
                <div className="msg-type-controls">
                  <label htmlFor={`${id}-timing`} className="msg-sr">{t('messages.types.timingLabel')}</label>
                  <select id={`${id}-timing`} value={s.timing} disabled={save.isPending} onChange={(e) => change(s, { timing: e.target.value })}>
                    {purposeTimings(p as MessagePurpose).map((o) => <option key={o} value={o}>{t(`messages.types.timing.${o}`)}</option>)}
                  </select>
                  {p === 'distribution_reminder' && (
                    <>
                      <label htmlFor={`${id}-repeat`}>{t('messages.types.repeatLabel')}</label>
                      <select id={`${id}-repeat`} value={s.repeat ?? 'none'} disabled={save.isPending} onChange={(e) => change(s, { repeat: e.target.value })}>
                        {REMINDER_REPEATS.map((o) => <option key={o} value={o}>{t(`messages.types.repeat.${o}`)}</option>)}
                      </select>
                    </>
                  )}
                </div>
                <span className="msg-type-note">{t('messages.types.appliesToNew')}</span>
                {!s.templateMapped && <span className="msg-type-note">{t('messages.types.noTemplate')}</span>}
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
