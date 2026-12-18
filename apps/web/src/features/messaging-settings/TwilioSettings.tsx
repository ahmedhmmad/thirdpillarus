import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation } from '@tanstack/react-query';
import { api } from '../../api/client';
import { Badge } from '../../ui/Badge';
import { Notice } from '../../ui/Field';
import { PageHeader } from '../../ui/PageHeader';
import { Credentials } from './Credentials';
import { Mappings } from './Mappings';
import { SyncStatus } from './SyncStatus';
import { BASE, useApplyView, useErrorText, useSettings, type ConfigView, type Settings } from './messaging-api';
import './messaging-settings.css';

const TABS = ['credentials', 'mappings', 'sync'] as const;
type Tab = (typeof TABS)[number];

/** The global pause: a switch that is on while nothing is being sent. Resuming spends money, so it asks first. */
function PauseCard({ data, version, setVersion }: { data: Settings; version: number; setVersion: (v: number) => void }) {
  const { t } = useTranslation();
  const apply = useApplyView();
  const errText = useErrorText();
  const [asking, setAsking] = useState(false);
  const m = useMutation({
    mutationFn: (paused: boolean) => api<ConfigView>(`${BASE}/paused`, { method: 'PUT', json: { paused } }),
    onSuccess: async (view) => {
      setAsking(false);
      // Our own pause is the only change the page's version may follow; another admin's change in between keeps it behind.
      if (version === view.configVersion - 1) setVersion(view.configVersion);
      await apply(view);
    },
  });
  const paused = data.globalPaused;
  const flip = () => { m.reset(); if (paused) setAsking(true); else m.mutate(true); };
  return (
    <section className="card ms-pause" aria-labelledby="ms-pause-h">
      <h2 id="ms-pause-h">{t('messaging.pause.title')}</h2>
      <div className="ms-pause-row">
        <button type="button" role="switch" className="ms-switch" aria-checked={paused} aria-label={t('messaging.pause.switchLabel')} disabled={m.isPending} onClick={flip} />
        <Badge tone={paused ? 'warn' : 'success'}>{paused ? t('messaging.pause.paused') : t('messaging.pause.on')}</Badge>
        <p className="ms-help">{paused ? t('messaging.pause.pausedHelp') : t('messaging.pause.onHelp')}</p>
      </div>
      {asking && (
        <div className="ms-confirm">
          <p>{t('messaging.pause.resumeConfirm')}</p>
          <div className="ms-actions">
            <button type="button" className="primary" disabled={m.isPending} onClick={() => m.mutate(false)}>{t('messaging.pause.resumeYes')}</button>
            <button type="button" className="neutral" onClick={() => setAsking(false)}>{t('common.cancel')}</button>
          </div>
        </div>
      )}
      {m.isError && <Notice kind="error">{errText(m.error)}</Notice>}
    </section>
  );
}

/** System Admin's Twilio screen: pause switch, then Credentials, Senders and templates, and Sync status tabs. */
export function TwilioSettings() {
  const { t } = useTranslation();
  const q = useSettings();
  const [tab, setTab] = useState<Tab>('credentials');
  // The config version the page was opened at: saves carry it, so another admin's change is a 409 and never overwritten.
  const [version, setVersion] = useState<number | undefined>(undefined);
  if (version === undefined && q.data) setVersion(q.data.configVersion);
  return (
    <section className="page ms-page">
      <PageHeader title={t('messaging.title')} />
      <p className="ms-help">{t('messaging.help')}</p>
      {q.isPending ? <p aria-busy="true">{t('common.loading')}</p> : q.isError || !q.data ? (
        <div className="ms-stack">
          <Notice kind="error">{t('messaging.loadFailed')}</Notice>
          <div className="ms-actions"><button type="button" onClick={() => void q.refetch()}>{t('messaging.reload')}</button></div>
        </div>
      ) : (
        <>
          <PauseCard data={q.data} version={version ?? q.data.configVersion} setVersion={setVersion} />
          <div role="tablist" aria-label={t('messaging.tabs.label')} className="tabs-pills">
            {TABS.map((k) => (
              <button key={k} type="button" role="tab" id={`ms-tab-${k}`} aria-selected={tab === k} aria-controls="ms-panel" tabIndex={tab === k ? 0 : -1} onClick={() => setTab(k)}>
                {t(`messaging.tabs.${k}`)}
              </button>
            ))}
          </div>
          <div id="ms-panel" role="tabpanel" aria-labelledby={`ms-tab-${tab}`} className="ms-panel">
            {tab === 'credentials' && <Credentials data={q.data} version={version ?? q.data.configVersion} setVersion={setVersion} reload={async () => (await q.refetch()).data} />}
            {tab === 'mappings' && <Mappings data={q.data} />}
            {tab === 'sync' && <SyncStatus data={q.data} />}
          </div>
        </>
      )}
    </section>
  );
}
