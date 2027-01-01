import { useMutation, useQueryClient } from '@tanstack/react-query';
import { REMINDER_REPEATS, purposeTimings, type MessagePurpose } from '@bms/shared';
import { useTranslation } from 'react-i18next';
import { apiErrorText } from '../../api/error-text';
import { formatNumber, type Lang } from '../../i18n/format';
import { Badge } from '../../ui/Badge';
import { Notice } from '../../ui/Field';
import { saveTypeSetting, useTypeSettings, type TypeChange, type TypeSetting } from './messages-api';

/** Mockup order: the automatic types, then the manual invitation apart. */
const ORDER = ['application_received', 'approval_digital_id', 'distribution_reminder', 'waiting_list', 'not_approved', 'additional_document'] as const;

/** What each message type does and when (Communications.dc.html, the rules list). System Admin only: the API refuses anyone else. */
export function MessageTypes({ countryId, sent }: { countryId: string; sent: Record<string, number> | undefined }) {
  const { t, i18n } = useTranslation();
  const lang: Lang = i18n.language === 'ar' ? 'ar' : 'en';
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
    <button type="button" role="switch" className="msg-switch" aria-checked={s.enabled} aria-label={name(s.purpose)} disabled={save.isPending || (!s.templateMapped && !s.byEmail && !s.enabled)} onClick={() => change(s, { enabled: !s.enabled })} />
  );
  const inv = by.get('invitation');
  const head = (s: TypeSetting) => (
    <div className="msg-type-head">
      <span className="msg-type-name"><strong>{name(s.purpose)}</strong>{sent && <span className="msg-type-note">{t('messages.types.sentMonth', { n: formatNumber(sent[s.purpose] ?? 0, lang) })}</span>}</span>
      {sw(s)}
    </div>
  );
  return (
    <section className="card msg-types-card" aria-labelledby="msg-types">
      <h2 id="msg-types">{t('messages.types.title')}</h2>
      {save.isError && <Notice kind="error">{apiErrorText(save.error, t)}</Notice>}
      <div>
        <h3 className="eyebrow">{t('messages.types.automated')}</h3>
        <p className="msg-help">{t('messages.types.automatedHelp')} {t('messages.types.help')}</p>
        <ul className="msg-types">
          {ORDER.map((p) => {
            const s = by.get(p);
            if (!s) return null;
            const id = `msg-type-${p}`;
            return (
              <li key={p} className="msg-type">
                {head(s)}
                <div className="msg-type-controls">
                  <span className="msg-type-when">{t(`messages.types.triggers.${p}`)}</span>
                  <span className="msg-type-when">{t('messages.types.send')}</span>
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
                  <span>{t('messages.types.by')}</span>
                </div>
                {p === 'distribution_reminder' && <span className="msg-type-note">{t('messages.types.appliesToNew')}</span>}
                {s.byEmail && <span className="msg-type-note">{t('messages.types.byEmail')}</span>}
                {!s.templateMapped && !s.byEmail && <span className="msg-type-note">{t('messages.types.noTemplate')}</span>}
              </li>
            );
          })}
        </ul>
      </div>
      {inv && (
        <div>
          <h3 className="eyebrow">{t('messages.types.manualTitle')}</h3>
          <p className="msg-help">{t('messages.types.manualHelp')}</p>
          <ul className="msg-types">
            <li className="msg-type">
              {head(inv)}
              <div className="msg-type-controls">
                <Badge tone="tag" compact>{t('messages.types.manualOnly')}</Badge>
                <span className="msg-type-when">{t('messages.types.manual')}</span>
              </div>
              {inv.byEmail && <span className="msg-type-note">{t('messages.types.byEmail')}</span>}
              {!inv.templateMapped && !inv.byEmail && <span className="msg-type-note">{t('messages.types.noTemplate')}</span>}
            </li>
          </ul>
        </div>
      )}
    </section>
  );
}
