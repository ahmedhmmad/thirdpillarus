import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { EMAIL_TEMPLATE_NAME_MAX, type EmailTemplate } from '@bms/shared/src/messaging/family-email-texts';
import { api } from '../../api/client';
import { apiErrorText } from '../../api/error-text';
import { Notice } from '../../ui/Field';
import { messageHeaders } from './messages-api';
import { TEMPLATES_PATH } from './email-templates-api';

/** The name of an email staff send by hand: a new one (`template` null), or another name for one that exists. Families never see it. */
export function EmailTemplateName({ template, countryId, onDone, onCancel }: { template: EmailTemplate | null; countryId: string; onDone: (id: string) => void; onCancel: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [name, setName] = useState(template?.name ?? '');
  const save = useMutation({
    mutationFn: async (x: string) => {
      if (!template) return (await api<EmailTemplate>(TEMPLATES_PATH, { json: { name: x }, headers: messageHeaders(countryId) })).id;
      await api(`${TEMPLATES_PATH}/${template.id}`, { method: 'PATCH', json: { name: x, hidden: template.hidden }, headers: messageHeaders(countryId) });
      return template.id;
    },
    onSuccess: async (id) => { await qc.invalidateQueries({ queryKey: ['email-templates'] }); onDone(id); },
  });
  return (
    <form className="card tp-card tp-name" noValidate aria-label={t(template ? 'emailTemplates.own.rename' : 'emailTemplates.own.new')} onSubmit={(e) => { e.preventDefault(); if (name.trim()) save.mutate(name.trim()); }}>
      <div className="field">
        <label className="label" htmlFor="tp-name">{t('emailTemplates.own.name')}</label>
        <input id="tp-name" type="text" dir="auto" autoFocus maxLength={EMAIL_TEMPLATE_NAME_MAX} value={name} aria-describedby="tp-name-help" onChange={(e) => { setName(e.target.value); save.reset(); }} />
        <span id="tp-name-help" className="tp-can">{t('emailTemplates.own.nameHelp')}</span>
      </div>
      {save.isError && <Notice kind="error">{apiErrorText(save.error, t)}</Notice>}
      <div className="msg-actions">
        <button type="submit" disabled={!name.trim() || save.isPending}>{t(template ? 'emailTemplates.own.saveName' : 'emailTemplates.own.create')}</button>
        <button type="button" className="neutral" onClick={onCancel}>{t('common.cancel')}</button>
      </div>
    </form>
  );
}
