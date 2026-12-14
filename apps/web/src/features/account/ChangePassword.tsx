import { useQuery } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api/client';
import { Field, Notice } from '../../ui/Field';
import { clearAccessToken, getAccessToken, isFreshAccessToken, useHasAccessToken } from '../auth/cognitoToken';
import { getSignInAdapter, SECURITY_PATH } from '../auth/signin';
import { isPolicyPassword } from '../users/password';
import { changePassword, passwordErrorKey } from './cognitoMfa';
import { MFA_KEY, statusErrorKey, type MfaStatus } from './TwoStep';

/**
 * Change password, a section of Settings > Security. Talks to Cognito directly with the in-memory access token (see
 * cognitoToken.ts); without one it offers "Sign in again" and comes back to the Security tab. Nothing typed here is
 * stored, logged or sent to our API, and the token is dropped after a successful change. A person who signs in
 * through Google or Microsoft has no password here: that account manages it.
 */
export function ChangePassword() {
  const { t } = useTranslation();
  const status = useQuery({ queryKey: MFA_KEY, queryFn: () => api<MfaStatus>('/api/me/mfa'), retry: false });
  const hasToken = useHasAccessToken();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState(false);

  const signInAgain = () => { void getSignInAdapter().signIn(SECURITY_PATH).catch(() => setError('settings.password.err.generic')); };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setOk(false);
    if (!current || !next || !confirm) return setError('settings.password.err.required');
    if (next !== confirm) return setError('settings.password.err.mismatch');
    if (!isPolicyPassword(next)) return setError('settings.password.err.policy');
    const tk = getAccessToken();
    if (!tk) return setError('settings.password.err.signInAgain');
    setBusy(true); setError(null);
    try {
      await changePassword(tk, current, next);
      clearAccessToken(); // one change per sign-in: the token is not kept for later
      setCurrent(''); setNext(''); setConfirm('');
      setOk(true);
    } catch (err) {
      const key = passwordErrorKey(err, isFreshAccessToken());
      if (key === 'settings.password.err.signInAgain') clearAccessToken();
      setError(key);
    } finally {
      setBusy(false);
    }
  };

  const s = status.data;
  return (
    <section className="card st-section" aria-labelledby="pw-title">
      <h2 id="pw-title">{t('settings.password.title')}</h2>
      {status.isPending ? <p>{t('common.loading')}</p> : status.isError ? <Notice kind="error">{t(statusErrorKey(status.error))}</Notice> : !s!.applicable ? (
        <p className="ac-text">{t('settings.password.notApplicable')}</p>
      ) : (
        <>
          <p className="ac-text">{t('settings.password.intro')}</p>
          {ok && <Notice kind="ok">{t('settings.password.done')}</Notice>}
          {error && <Notice kind="error">{t(error)}</Notice>}
          {!hasToken ? (
            <div className="tile">
              {error !== 'settings.password.err.signInAgain' && <p className="ac-text">{t('settings.password.signInNeeded')}</p>}
              <div className="ac-actions"><button type="button" className="primary" onClick={signInAgain}>{t('settings.password.signInAgain')}</button></div>
            </div>
          ) : (
            <form className="st-form" onSubmit={(e) => void submit(e)} autoComplete="off" noValidate>
              <Field id="pw-current" label={t('settings.password.current')} required>
                {(id, a11y) => <input id={id} type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} {...a11y} />}
              </Field>
              <Field id="pw-next" label={t('settings.password.next')} required>
                {(id, a11y) => <input id={id} type="password" autoComplete="new-password" aria-describedby="pw-policy" value={next} onChange={(e) => setNext(e.target.value)} {...a11y} />}
              </Field>
              <p id="pw-policy" className="ac-text">{t('settings.password.policy')}</p>
              <Field id="pw-confirm" label={t('settings.password.confirm')} required>
                {(id, a11y) => <input id={id} type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} {...a11y} />}
              </Field>
              <div className="ac-actions">
                <button type="submit" className="primary" disabled={busy}>{busy ? t('settings.password.working') : t('settings.password.submit')}</button>
              </div>
            </form>
          )}
        </>
      )}
    </section>
  );
}
