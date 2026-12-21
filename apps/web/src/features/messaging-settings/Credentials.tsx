import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation } from '@tanstack/react-query';
import { api } from '../../api/client';
import { refusal } from '../../api/error-text';
import { Badge } from '../../ui/Badge';
import { Field, Notice } from '../../ui/Field';
import { DateText, Ltr } from '../../ui/Ltr';
import { BASE, useApplyView, useErrorText, whenText, type ConfigView, type ConnectionTest, type Settings } from './messaging-api';

const SID = (prefix: 'AC' | 'SK') => new RegExp(`^${prefix}[0-9a-fA-F]{32}$`);

interface Draft {
  accountSid: string; apiKeySid: string; apiKeySecret: string; authToken: string; turnstileSiteKey: string; turnstileSecret: string;
}
/** Identifiers start from what is saved; secrets always start empty (they are write-only). */
const draftOf = (d: Settings): Draft => ({
  accountSid: d.accountSid ?? '', apiKeySid: d.apiKeySid ?? '', apiKeySecret: '', authToken: '', turnstileSiteKey: d.turnstileSiteKey ?? '', turnstileSecret: '',
});

/** What a saved secret looks like: only its last 4 characters. */
function Mask({ mask }: { mask: string | null }) {
  const { t } = useTranslation();
  return mask
    ? <span className="ms-mask">{t('messaging.credentials.saved')} <Ltr>…{mask}</Ltr></span>
    : <span className="ms-mask">{t('messaging.credentials.notSet')}</span>;
}

function TestReport({ r }: { r: ConnectionTest }) {
  const { t } = useTranslation();
  const row = (key: string, label: string, ok: boolean, detail: string, hint?: string) => (
    <li key={key} className="ms-check">
      <Badge tone={ok ? 'success' : 'danger'} compact>{detail}</Badge>
      <span>{label}</span>
      {hint && <span className="ms-hint">{hint}</span>}
    </li>
  );
  return (
    <div className="ms-stack">
      <Notice kind={r.ok ? 'ok' : 'error'}>{r.ok ? t('messaging.test.ok') : t('messaging.test.failed')}</Notice>
      <h3>{t('messaging.test.apiKeyTitle')}</h3>
      <ul className="ms-checks">
        {r.apiKey.map((e) => row(e.endpoint, t(`messaging.test.endpoints.${e.endpoint}`, { defaultValue: e.endpoint }), e.ok,
          e.ok ? t('messaging.test.allowed') : t('messaging.test.refused', { status: e.status }),
          e.ok ? undefined : t(`messaging.test.hints.${e.endpoint}`, { defaultValue: '' })))}
        {row('token', t('messaging.test.authToken'), r.authToken.ok, r.authToken.ok ? t('messaging.test.passed') : t('messaging.test.notPassed'))}
        {row('signature', t('messaging.test.signature'), r.signatureOk, r.signatureOk ? t('messaging.test.passed') : t('messaging.test.notPassed'))}
      </ul>
    </div>
  );
}

/**
 * Credentials: identifiers are editable, secrets are write-only (empty inputs, a mask of the last 4 characters beside them).
 * Every save carries the config version the page was opened at; a 409 says who changed it, and nothing typed is lost.
 */
export function Credentials({ data, version, setVersion, reload }: { data: Settings; version: number; setVersion: (v: number) => void; reload: () => Promise<Settings | undefined> }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language === 'ar' ? 'ar' : 'en';
  const apply = useApplyView();
  const errText = useErrorText();
  const [f, setF] = useState<Draft>(() => draftOf(data));
  const [notice, setNotice] = useState<string | null>(null);
  const set = (p: Partial<Draft>) => { setF((x) => ({ ...x, ...p })); setNotice(null); };

  const accountOk = SID('AC').test(f.accountSid.trim());
  const keyOk = SID('SK').test(f.apiKeySid.trim());
  /** No Twilio field touched and nothing saved for Twilio: the Turnstile keys can be saved on their own (the public pages need them). */
  const turnstileOnly = !f.accountSid.trim() && !f.apiKeySid.trim() && !f.apiKeySecret && !f.authToken && !data.accountSid && !data.apiKeySid
    && (f.turnstileSiteKey.trim() !== '' || f.turnstileSecret !== '');
  const canSave = (accountOk && keyOk) || turnstileOnly;
  const sidError = (v: string, ok: boolean, prefix: string) => (v.trim() && !ok ? t('messaging.credentials.sidInvalid', { prefix }) : undefined);

  const save = useMutation({
    mutationFn: (onlyTurnstile: boolean) => api<ConfigView>(`${BASE}/credentials`, {
      method: 'PUT',
      json: {
        ...(onlyTurnstile ? {} : { accountSid: f.accountSid.trim(), apiKeySid: f.apiKeySid.trim() }),
        ...(f.apiKeySecret ? { apiKeySecret: f.apiKeySecret } : {}), ...(f.authToken ? { authToken: f.authToken } : {}),
        ...(f.turnstileSiteKey.trim() ? { turnstileSiteKey: f.turnstileSiteKey.trim() } : {}), ...(f.turnstileSecret ? { turnstileSecret: f.turnstileSecret } : {}),
        expectedConfigVersion: version,
      },
    }),
    onSuccess: async (view, onlyTurnstile) => {
      setVersion(view.configVersion);
      await apply(view);
      setF(draftOf({ ...data, ...view }));
      setNotice(t(onlyTurnstile ? 'messaging.credentials.savedTurnstileNotice' : 'messaging.credentials.savedNotice'));
    },
  });
  const test = useMutation({ mutationFn: () => api<ConnectionTest>(`${BASE}/test-connection`, { method: 'POST' }) });
  const rollback = useMutation({
    mutationFn: (historyId: string) => api<ConfigView>(`${BASE}/rollback`, { method: 'POST', json: { historyId, expectedConfigVersion: version } }),
    onSuccess: async (view) => { setVersion(view.configVersion); await apply(view); setF(draftOf({ ...data, ...view })); setNotice(t('messaging.credentials.rolledBack')); },
  });
  const failure = save.isError ? save.error : rollback.isError ? rollback.error : null;
  const changed = failure !== null && refusal(failure).code === 'config_changed';
  const clear = () => { save.reset(); rollback.reset(); test.reset(); };
  /** The one way to take the other admin's version: what was typed in the identifier fields stays, typed secrets are cleared. */
  const reloadNow = async () => {
    const fresh = await reload();
    if (!fresh) return;
    clear();
    setVersion(fresh.configVersion);
    setF((x) => ({ ...x, apiKeySecret: '', authToken: '', turnstileSecret: '' }));
    setNotice(t('messaging.credentials.reloaded'));
  };

  const id = (k: string) => `ms-cred-${k}`;
  const text = (k: keyof Draft, label: string, err?: string) => (
    <Field id={id(k)} label={label} error={err}>{(i, a) => <input id={i} {...a} type="text" dir="ltr" value={f[k]} onChange={(e) => set({ [k]: e.target.value })} autoComplete="off" spellCheck={false} />}</Field>
  );
  const secret = (k: 'apiKeySecret' | 'authToken' | 'turnstileSecret', label: string, mask: string | null) => (
    <div className="ms-secret">
      <Field id={id(k)} label={label}>{(i, a) => <input id={i} {...a} type="password" dir="ltr" autoComplete="new-password" value={f[k]} onChange={(e) => set({ [k]: e.target.value })} />}</Field>
      <Mask mask={mask} />
    </div>
  );

  return (
    <div className="ms-stack">
      <form className="card" noValidate aria-label={t('messaging.credentials.title')} onSubmit={(e) => { e.preventDefault(); if (canSave) { clear(); save.mutate(turnstileOnly); } }}>
        <h2>{t('messaging.credentials.title')}</h2>
        <p className="ms-help">{t('messaging.credentials.help')}</p>
        <div className="grid ms-fields">
          {text('accountSid', t('messaging.credentials.accountSid'), sidError(f.accountSid, accountOk, 'AC'))}
          {text('apiKeySid', t('messaging.credentials.apiKeySid'), sidError(f.apiKeySid, keyOk, 'SK'))}
          {secret('apiKeySecret', t('messaging.credentials.apiKeySecret'), data.apiKeySecretMask)}
          {secret('authToken', t('messaging.credentials.authToken'), data.authTokenMask)}
          {text('turnstileSiteKey', t('messaging.credentials.turnstileSiteKey'))}
          {secret('turnstileSecret', t('messaging.credentials.turnstileSecret'), data.turnstileSecretMask)}
        </div>
        {failure !== null && <Notice kind="error">{errText(failure)}</Notice>}
        {changed && <div className="ms-actions"><button type="button" className="neutral" onClick={() => void reloadNow()}>{t('messaging.reload')}</button></div>}
        {notice && <Notice kind="ok">{notice}</Notice>}
        <div className="ms-actions">
          <button type="submit" className="primary" disabled={!canSave || save.isPending}>{save.isPending ? t('messaging.credentials.saving') : t('messaging.credentials.save')}</button>
          <button type="button" disabled={test.isPending || !data.apiKeySid} onClick={() => { test.mutate(); }}>{test.isPending ? t('messaging.credentials.testing') : t('messaging.credentials.testConnection')}</button>
        </div>
        {test.isError && <Notice kind="error">{errText(test.error)}</Notice>}
        {test.data && <TestReport r={test.data} />}
      </form>

      <section className="card" aria-labelledby="ms-history-h">
        <h2 id="ms-history-h">{t('messaging.credentials.historyTitle')}</h2>
        {data.history.length === 0 ? <p className="ms-help">{t('messaging.credentials.historyEmpty')}</p> : (
          <ul className="ms-history">
            {data.history.map((h) => (
              <li key={h.id}>
                <span>
                  {t('messaging.credentials.historyItem', { version: h.configVersion, name: h.activatedByName ?? t('messaging.credentials.historyUnknown') })}
                  {' · '}<DateText>{whenText(h.activatedAt, lang, '')}</DateText>
                </span>
                <button type="button" className="neutral compact" disabled={rollback.isPending} onClick={() => { clear(); rollback.mutate(h.id); }}>
                  {rollback.isPending && rollback.variables === h.id ? t('messaging.credentials.rollingBack') : t('messaging.credentials.rollback')}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
