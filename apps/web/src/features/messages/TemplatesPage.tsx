import { useTranslation } from 'react-i18next';
import { apiErrorText } from '../../api/error-text';
import { Badge, type Tone } from '../../ui/Badge';
import { EmptyState } from '../../ui/EmptyState';
import { Notice } from '../../ui/Field';
import { Ltr } from '../../ui/Ltr';
import { TableWrap } from '../../ui/TableWrap';
import { EmailTemplates } from './EmailTemplates';
import { TWILIO_TEMPLATES_URL, useTemplates } from './messages-api';

const stateTone = (s: string): Tone => (s === 'approved' ? 'success' : s === 'pending' ? 'warn' : s === 'rejected' || s === 'missing' || s === 'disabled' ? 'danger' : 'neutral');

/** Message templates (TemplateEditor.dc.html), read-only: the emails as families see them, then the templates kept in Twilio. */
export function TemplatesPage({ countryId }: { countryId: string }) {
  const { t } = useTranslation();
  return (
    <div className="msg-templates">
      <EmailTemplates countryId={countryId} />
      <section className="msg-stack" aria-labelledby="msg-twilio">
        <h2 id="msg-twilio">{t('messages.templates.twilio.title')}</h2>
        <p className="msg-help">{t('messages.templates.twilio.help')}</p>
        <TwilioTemplates countryId={countryId} />
      </section>
    </div>
  );
}

/** The synced Twilio templates: language, approval state, what this country uses it for, and where to edit it. */
function TwilioTemplates({ countryId }: { countryId: string }) {
  const { t } = useTranslation();
  const q = useTemplates(countryId, true);
  if (q.isPending) return <p aria-busy="true">{t('common.loading')}</p>;
  if (q.isError) return <Notice kind="error">{apiErrorText(q.error, t)}</Notice>;
  return (
    <>
      {q.data.length === 0 ? <EmptyState>{t('messages.templates.empty')}</EmptyState> : (
        <div className="card msg-card"><TableWrap label={t('messages.templates.title')}>
          <table className="table msg-table">
            <thead>
              <tr>
                <th scope="col">{t('messages.templates.name')}</th><th scope="col">{t('messages.templates.language')}</th><th scope="col">{t('messages.templates.state')}</th>
                <th scope="col">{t('messages.templates.usedFor')}</th><th scope="col"><span className="msg-sr">{t('messages.templates.edit')}</span></th>
              </tr>
            </thead>
            <tbody>
              {q.data.map((x) => (
                <tr key={x.contentSid}>
                  <td><Ltr>{x.name}</Ltr></td>
                  <td>{t(`messages.language.${x.language.slice(0, 2)}`, { defaultValue: x.language })}</td>
                  <td><Badge tone={stateTone(x.whatsappState)} compact>{t(`messages.templates.states.${x.whatsappState}`, { defaultValue: x.whatsappState })}</Badge></td>
                  <td>{x.usedFor.length === 0 ? '—' : x.usedFor.map((u) => <div key={`${u.purpose}-${u.language}`}>{t(`messages.purpose.${u.purpose}`, { defaultValue: u.purpose })} ({t(`messages.language.${u.language}`, { defaultValue: u.language })})</div>)}</td>
                  <td><a href={TWILIO_TEMPLATES_URL} target="_blank" rel="noopener noreferrer">{t('messages.templates.edit')}</a></td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap></div>
      )}
    </>
  );
}
