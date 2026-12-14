import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { api, ApiError } from '../../api/client';
import { Badge } from '../../ui/Badge';
import { Field, Notice } from '../../ui/Field';
import { Ltr } from '../../ui/Ltr';
import { PageHeader } from '../../ui/PageHeader';
import { latinDigits } from '../../ui/inputs';
import { clearAccessToken, getAccessToken, isFreshAccessToken } from '../auth/cognitoToken';
import { useMe } from '../auth/me';
import { getSignInAdapter, TWO_STEP_PATH } from '../auth/signin';
import { userErrorKey } from '../users/errors';
import { associateSoftwareToken, setTotpEnabled, twoStepErrorKey, verifySoftwareToken } from './cognitoMfa';
import './account.css';

interface MfaStatus { applicable: boolean; enabled: boolean }

const MFA_KEY = ['me', 'mfa'];

/** The authenticator-app link: label "Third Pillar:<email>", issuer "Third Pillar". */
export const otpauthUri = (email: string, secret: string): string =>
  `otpauth://totp/Third%20Pillar:${encodeURIComponent(email)}?secret=${encodeURIComponent(secret)}&issuer=Third%20Pillar`;

/** A 404 means our API has no record of the person: say so in two-step words, not the users page's. */
const statusErrorKey = (e: unknown): string =>
  e instanceof ApiError && e.status === 404 ? 'twoStep.err.noRecord' : userErrorKey(e);

/** Open copies of the page; the token is dropped once none is left (StrictMode unmounts and remounts at once). */
let openPages = 0;

/**
 * Self-service two-step sign-in. Status comes from our API; turning it on or off talks to Cognito directly with the
 * access token held in memory (see cognitoToken.ts). A normal sign-in keeps no token, so the page first offers to
 * sign in again (with the self-service scope) and come back here. The token is dropped when the page closes and after
 * each change.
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
  /** The code was accepted by Cognito; only SetUserMFAPreference is left (a retry skips the code check). */
  const [verified, setVerified] = useState(false);
  const token = getAccessToken();

  useEffect(() => {
    openPages += 1;
    return () => {
      openPages -= 1;
      setTimeout(() => { if (openPages === 0) clearAccessToken(); }, 0);
    };
  }, []);

  const fail = (e: unknown, lastStep = false) => {
    const key = twoStepErrorKey(e, isFreshAccessToken());
    if (key === 'twoStep.err.signInAgain') { clearAccessToken(); setSetup(null); setVerified(false); setConfirmOff(false); }
    setError(lastStep && key !== 'twoStep.err.signInAgain' ? 'twoStep.err.lastStep' : key);
  };
  const step = async (fn: (token: string) => Promise<void>, lastStep = false) => {
    const tk = getAccessToken();
    if (!tk) return;
    setBusy(true); setError(null); setOk(null);
    try { await fn(tk); } catch (e) { fail(e, lastStep); } finally { setBusy(false); }
  };
  const done = (enabled: boolean) => {
    clearAccessToken(); // one change per sign-in: the token is not kept for later
    qc.setQueryData<MfaStatus>(MFA_KEY, { applicable: true, enabled });
    setOk(enabled ? 'twoStep.turnedOn' : 'twoStep.turnedOff');
  };

  const turnOn = () => step(async (tk) => {
    const secret = await associateSoftwareToken(tk);
    const { default: QRCode } = await import('qrcode');
    const qr = await QRCode.toDataURL(otpauthUri(me?.email ?? '', secret), { margin: 1, width: 220 });
    setCode('');
    setVerified(false);
    setSetup({ secret, qr });
  });
  const verify = (e: FormEvent) => {
    e.preventDefault();
    if (verified) return void step(enable, true);
    if (!/^\d{6}$/.test(code.trim())) return setError('twoStep.err.codeFormat');
    void step(async (tk) => {
      await verifySoftwareToken(tk, code.trim());
      setVerified(true);
      await enable(tk).catch((err: unknown) => { fail(err, true); });
    });
  };
  const enable = async (tk: string) => {
    await setTotpEnabled(tk, true);
    setSetup(null); setCode(''); setVerified(false);
    done(true);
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
      {status.isPending ? <p>{t('common.loading')}</p> : status.isError ? <Notice kind="error">{t(statusErrorKey(status.error))}</Notice> : !s!.applicable ? (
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
                <button type="button" disabled={busy} onClick={() => { setSetup(null); setVerified(false); setError(null); }}>{t('common.cancel')}</button>
              </div>
            </form>
          ) : (
            <div className="ac-actions"><button type="button" className="primary" disabled={busy || !me} onClick={() => void turnOn()}>{busy ? t('twoStep.working') : t('twoStep.turnOn')}</button></div>
          )}
        </div>
      )}
    </section>
  );
}
