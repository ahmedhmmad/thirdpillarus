import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api/client';
import { Badge } from '../../ui/Badge';
import { Field, Notice } from '../../ui/Field';
import { Ltr } from '../../ui/Ltr';
import { PageHeader } from '../../ui/PageHeader';
import { latinDigits } from '../../ui/inputs';
import { clearAccessToken, getAccessToken } from '../auth/cognitoToken';
import { useMe } from '../auth/me';
import { getSignInAdapter } from '../auth/signin';
import { userErrorKey } from '../users/errors';
import { associateSoftwareToken, setTotpEnabled, twoStepErrorKey, verifySoftwareToken } from './cognitoMfa';
import './account.css';

interface MfaStatus { applicable: boolean; enabled: boolean }

export const TWO_STEP_PATH = '/account/two-step';
const MFA_KEY = ['me', 'mfa'];

/** The authenticator-app link: label "Third Pillar:<email>", issuer "Third Pillar". */
export const otpauthUri = (email: string, secret: string): string =>
  `otpauth://totp/Third%20Pillar:${encodeURIComponent(email)}?secret=${encodeURIComponent(secret)}&issuer=Third%20Pillar`;

/**
 * Self-service two-step sign-in. Status comes from our API; turning it on or off talks to Cognito directly with the
 * access token held in memory (see cognitoToken.ts). After a reload there is no token, so the page offers to sign in
 * again and come back here.
 */
export function TwoStep() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const me = useMe().data;
  const status = useQuery({ queryKey: MFA_KEY, queryFn: () => api<MfaStatus>('/api/me/mfa'), retry: false });
  const [setup, setSetup] = useState<{ secret: string; qr: string } | null>(null);
  const [code, setCode] = useState('');
  const [confirmOff, setConfirmOff] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const token = getAccessToken();

  const fail = (e: unknown) => {
    const key = twoStepErrorKey(e);
    if (key === 'twoStep.err.signInAgain') { clearAccessToken(); setSetup(null); setConfirmOff(false); }
    setError(key);
  };
  const step = async (fn: (token: string) => Promise<void>) => {
    const tk = getAccessToken();
    if (!tk) return;
    setBusy(true); setError(null); setOk(null);
    try { await fn(tk); } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const done = (enabled: boolean) => {
    qc.setQueryData<MfaStatus>(MFA_KEY, { applicable: true, enabled });
    setOk(enabled ? 'twoStep.turnedOn' : 'twoStep.turnedOff');
  };

  const turnOn = () => step(async (tk) => {
    const secret = await associateSoftwareToken(tk);
    const { default: QRCode } = await import('qrcode');
    const qr = await QRCode.toDataURL(otpauthUri(me?.email ?? '', secret), { margin: 1, width: 220 });
    setCode('');
    setSetup({ secret, qr });
  });
  const verify = (e: FormEvent) => {
    e.preventDefault();
    if (!/^\d{6}$/.test(code.trim())) return setError('twoStep.err.codeFormat');
    void step(async (tk) => {
      await verifySoftwareToken(tk, code.trim());
      await setTotpEnabled(tk, true);
      setSetup(null); setCode('');
      done(true);
    });
  };
  const turnOff = () => step(async (tk) => {
    await setTotpEnabled(tk, false);
    setConfirmOff(false);
    done(false);
  });
  const signInAgain = () => { void getSignInAdapter().signIn(TWO_STEP_PATH).catch(() => setError('twoStep.err.generic')); };

  const s = status.data;
  return (
    <section className="page">
      <PageHeader eyebrow={t('twoStep.eyebrow')} title={t('twoStep.title')} />
      {status.isPending ? <p>{t('common.loading')}</p> : status.isError ? <Notice kind="error">{t(userErrorKey(status.error))}</Notice> : !s!.applicable ? (
        <div className="card">
          <p className="ac-text">{t('twoStep.notApplicable')}</p>
        </div>
      ) : (
        <div className="card">
          <p className="ac-text">{t('twoStep.intro')}</p>
          <p className="ac-status">
            <span>{t('twoStep.statusLabel')}</span>{' '}
            <Badge tone={s!.enabled ? 'success' : 'neutral'}>{s!.enabled ? t('twoStep.on') : t('twoStep.off')}</Badge>
          </p>

          {ok && <Notice kind="ok">{t(ok)}</Notice>}
          {error && <Notice kind="error">{t(error)}</Notice>}

          {!token ? (
            <div className="tile">
              {error !== 'twoStep.err.signInAgain' && <p className="ac-text">{t('twoStep.signInNeeded')}</p>}
              <div className="ac-actions"><button type="button" className="primary" onClick={signInAgain}>{t('twoStep.signInAgain')}</button></div>
            </div>
          ) : s!.enabled ? (
            confirmOff ? (
              <div className="tile" role="group" aria-labelledby="ts-confirm-off">
                <p id="ts-confirm-off" className="ac-text">{t('twoStep.confirmOff')}</p>
                <div className="ac-actions">
                  <button type="button" className="danger" disabled={busy} onClick={() => void turnOff()}>{busy ? t('twoStep.working') : t('twoStep.confirmOffYes')}</button>
                  <button type="button" disabled={busy} onClick={() => setConfirmOff(false)}>{t('common.cancel')}</button>
                </div>
              </div>
            ) : (
              <div className="ac-actions"><button type="button" onClick={() => { setOk(null); setError(null); setConfirmOff(true); }}>{t('twoStep.turnOff')}</button></div>
            )
          ) : setup ? (
            <form className="tile ac-setup" onSubmit={verify} autoComplete="off">
              <p className="ac-text">{t('twoStep.scan')}</p>
              <img className="ac-qr" src={setup.qr} width="220" height="220" alt={t('twoStep.qrAlt')} />
              <p className="ac-text">{t('twoStep.manual')}</p>
              <p className="ac-secret"><Ltr>{setup.secret}</Ltr></p>
              <Field id="ts-code" label={t('twoStep.code')}>
                {(id) => (
                  <input id={id} className="ac-code" dir="ltr" inputMode="numeric" autoComplete="one-time-code" maxLength={6} required
                    value={code} onChange={(e) => setCode(latinDigits(e.target.value).replace(/\D/g, '').slice(0, 6))} />
                )}
              </Field>
              <div className="ac-actions">
                <button type="submit" className="primary" disabled={busy}>{busy ? t('twoStep.working') : t('twoStep.verify')}</button>
                <button type="button" disabled={busy} onClick={() => { setSetup(null); setError(null); }}>{t('common.cancel')}</button>
              </div>
            </form>
          ) : (
            <div className="ac-actions"><button type="button" className="primary" disabled={busy} onClick={() => void turnOn()}>{busy ? t('twoStep.working') : t('twoStep.turnOn')}</button></div>
          )}
        </div>
      )}
    </section>
  );
}
