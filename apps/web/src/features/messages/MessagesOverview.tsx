import { useTranslation } from 'react-i18next';
import { apiErrorText } from '../../api/error-text';
import { formatNumber, type Lang } from '../../i18n/format';
import { Notice } from '../../ui/Field';
import { MessageTypes } from './MessageTypes';
import { dollarsText, percentText, useMessagesSummary, type MessagesSummary } from './messages-api';

/**
 * The top of the Messages page (Communications.dc.html): this month's four figures, then the message types beside Safeguards and Providers.
 * The types are shown to whoever may change them; everyone else sees the two cards side by side.
 */
export function MessagesOverview({ countryId, canTypes, lang }: { countryId: string; canTypes: boolean; lang: Lang }) {
  const { t } = useTranslation();
  const q = useMessagesSummary(countryId);
  const s = q.data;
  return (
    <>
      {q.isError && <Notice kind="error">{apiErrorText(q.error, t)}</Notice>}
      <Figures s={s} lang={lang} />
      <div className="msg-columns">
        {canTypes && <MessageTypes countryId={countryId} sent={s?.sentByPurpose} />}
        <div className="msg-aside">
          <section className="msg-safeguards" aria-labelledby="msg-safeguards">
            <h2 id="msg-safeguards">{t('messages.safeguards.title')}</h2>
            {s && <p>{t('messages.safeguards.quiet', { from: s.quietStart, to: s.quietEnd })}</p>}
            <p>{t('messages.safeguards.stop')}</p>
            <p>{t('messages.safeguards.content')}</p>
            <p>{t('messages.safeguards.twice')}</p>
          </section>
          {s && (
            <section className="card msg-providers" aria-labelledby="msg-providers">
              <h2 id="msg-providers">{t('messages.providers.title')}</h2>
              <dl>
                {(['whatsapp', 'sms'] as const).map((c) => (
                  <div key={c}><dt>{t(`messages.providers.${c}`)}</dt><dd data-state={s.providers[c]}>{t(`messages.providers.state.${s.providers[c]}`)}</dd></div>
                ))}
              </dl>
              {s.countryLocked && <p className="msg-paused">{t('messages.providers.locked')}</p>}
              {s.paused && <p className="msg-paused">{t('messages.providers.paused')}</p>}
            </section>
          )}
        </div>
      </div>
    </>
  );
}

function Figures({ s, lang }: { s: MessagesSummary | undefined; lang: Lang }) {
  const { t } = useTranslation();
  const phone = s ? s.whatsapp + s.sms : 0;
  const cards: Array<[key: string, value: string, sub: string]> = [
    ['sent', s ? formatNumber(s.sent, lang) : '—', t('messages.month.sentSub')],
    ['delivered', s ? percentText(s.delivered, s.sent, lang) : '—', s ? t('messages.month.deliveredSub', { n: formatNumber(s.failed, lang) }) : ''],
    ['whatsapp', s ? percentText(s.whatsapp, phone, lang) : '—', s ? t('messages.month.whatsappSub', { p: percentText(s.sms, phone, lang) }) : ''],
    ['cost', s ? dollarsText(s.costMicros, lang) : '—', t('messages.month.costSub')],
  ];
  return (
    <section aria-label={t('messages.month.label')} className="msg-kpis">
      {cards.map(([k, value, sub]) => (
        <div key={k} className="card msg-kpi">
          <span className="msg-kpi-label">{t(`messages.month.${k}`)}</span>
          <span className="msg-kpi-value">{value}</span>
          <span className="msg-kpi-sub">{sub}</span>
        </div>
      ))}
    </section>
  );
}
