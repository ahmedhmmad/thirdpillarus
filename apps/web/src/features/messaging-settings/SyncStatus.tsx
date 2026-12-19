import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api/client';
import { Badge, type Tone } from '../../ui/Badge';
import { Notice } from '../../ui/Field';
import { DateText, Ltr } from '../../ui/Ltr';
import { TableWrap } from '../../ui/TableWrap';
import { BASE, SETTINGS_KEY, useErrorText, whenText, type Settings, type SyncResult } from './messaging-api';

const stateTone = (state: string): Tone => (state === 'available' || state === 'approved' ? 'success' : state === 'pending' ? 'warn' : state === 'missing' || state === 'rejected' || state === 'disabled' ? 'danger' : 'neutral');

/** When the credentials were last checked and the senders and templates last read, a Sync now button, and what was read. */
export function SyncStatus({ data }: { data: Settings }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language === 'ar' ? 'ar' : 'en';
  const qc = useQueryClient();
  const errText = useErrorText();
  const [result, setResult] = useState<SyncResult | null>(null);
  const sync = useMutation({
    mutationFn: () => api<SyncResult>(`${BASE}/sync`, { method: 'POST' }),
    onSuccess: async (r) => { setResult(r); await qc.invalidateQueries({ queryKey: SETTINGS_KEY }); },
  });
  const never = t('messaging.sync.never');
  const state = (s: string) => <Badge tone={stateTone(s)} compact>{t(`messaging.states.${s}`, { defaultValue: s })}</Badge>;
  return (
    <div className="ms-stack">
      <section className="card" aria-labelledby="ms-sync-h">
        <h2 id="ms-sync-h">{t('messaging.sync.title')}</h2>
        <p className="ms-help">{t('messaging.sync.help')}</p>
        <dl className="ms-pairs">
          <div><dt>{t('messaging.sync.lastSynced')}</dt><dd><DateText>{whenText(data.lastSyncedAt, lang, never)}</DateText></dd></div>
          <div><dt>{t('messaging.sync.lastValidated')}</dt><dd><DateText>{whenText(data.lastValidatedAt, lang, never)}</DateText></dd></div>
        </dl>
        {data.lastError && <Notice kind="error">{t('messaging.sync.lastError')}: <Ltr>{data.lastError}</Ltr></Notice>}
        {sync.isError && <Notice kind="error">{errText(sync.error)}</Notice>}
        {result?.ok && !sync.isPending && <Notice kind="ok">{t('messaging.sync.done', { senders: result.senders, templates: result.templates })}</Notice>}
        <div className="ms-actions">
          <button type="button" className="primary" disabled={sync.isPending || !data.apiKeySid} onClick={() => { setResult(null); sync.mutate(); }}>{sync.isPending ? t('messaging.sync.running') : t('messaging.sync.run')}</button>
        </div>
      </section>
      <section className="card" aria-labelledby="ms-senders-h">
        <h2 id="ms-senders-h">{t('messaging.sync.sendersTitle')}</h2>
        {data.senders.length === 0 ? <p className="ms-help">{t('messaging.sync.noSenders')}</p> : (
          <TableWrap>
            <table className="table">
              <thead><tr><th scope="col">{t('messaging.sync.colSid')}</th><th scope="col">{t('messaging.sync.colKind')}</th><th scope="col">{t('messaging.sync.colAddress')}</th><th scope="col">{t('messaging.sync.colState')}</th></tr></thead>
              <tbody>{data.senders.map((s) => (
                <tr key={s.sid}><td><Ltr>{s.sid}</Ltr></td><td>{t(`messaging.kinds.${s.kind}`, { defaultValue: s.kind })}</td><td>{s.address ? <Ltr>{s.address}</Ltr> : '—'}</td><td>{state(s.state)}</td></tr>
              ))}</tbody>
            </table>
          </TableWrap>
        )}
      </section>
      <section className="card" aria-labelledby="ms-templates-h">
        <h2 id="ms-templates-h">{t('messaging.sync.templatesTitle')}</h2>
        {data.templates.length === 0 ? <p className="ms-help">{t('messaging.sync.noTemplates')}</p> : (
          <TableWrap>
            <table className="table">
              <thead><tr><th scope="col">{t('messaging.sync.colName')}</th><th scope="col">{t('messaging.sync.colLanguage')}</th><th scope="col">{t('messaging.sync.colSid')}</th><th scope="col">{t('messaging.sync.colState')}</th></tr></thead>
              <tbody>{data.templates.map((x) => (
                <tr key={x.contentSid}><td><Ltr>{x.name}</Ltr></td><td>{t(`messaging.languages.${x.language.slice(0, 2)}`, { defaultValue: x.language })}</td><td><Ltr>{x.contentSid}</Ltr></td><td>{state(x.whatsappState)}</td></tr>
              ))}</tbody>
            </table>
          </TableWrap>
        )}
      </section>
    </div>
  );
}
