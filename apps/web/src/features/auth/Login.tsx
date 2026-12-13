import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { applyDocumentLang } from '../../i18n';
import { useLocation, useNavigate } from 'react-router-dom';
import { api, ApiError } from '../../api/client';
import { clearAccessToken } from './cognitoToken';
import { getSignInAdapter, NotConfiguredError, takeReturnTo } from './signin';
import './login.css';

export function Login() {
  const { t, i18n } = useTranslation();
  const lang = i18n.language === 'ar' ? 'ar' : 'en';
  useEffect(() => { applyDocumentLang(lang); }, [lang]); // no shell on /login, so set dir/lang here
  const nav = useNavigate();
  const from = (useLocation().state as { from?: string } | null)?.from;
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const resumed = useRef(false);

  const finish = async (idToken: string | null) => {
    if (!idToken) return;
    await api('/api/auth/exchange', { json: { idToken } });
    qc.removeQueries({ queryKey: ['me'] }); // drop the cached 401 so the shell refetches
    const back = takeReturnTo() ?? from; // returnTo survives the Hosted UI redirect; router state does not
    nav(back && back.startsWith('/') && !back.startsWith('//') ? back : '/', { replace: true });
  };

  const run = async (fn: () => Promise<string | null>) => {
    setBusy(true);
    setError(null);
    try {
      await finish(await fn());
    } catch (e) {
      clearAccessToken(); // no session, so no Cognito token either
      setError(
        e instanceof NotConfiguredError ? t('auth.notConfigured')
        : e instanceof ApiError && e.status === 403 ? t('auth.notAllowed')
        : t('auth.failed'),
      );
    } finally {
      setBusy(false);
    }
  };

  // Returning from the Hosted UI redirect.
  useEffect(() => {
    if (resumed.current || !new URLSearchParams(window.location.search).has('code')) return;
    resumed.current = true;
    void run(() => getSignInAdapter().resume());
  }, []);

  return (
    <div className="login">
      <section className="login-brand" aria-hidden="true">
        <img src="/brand/logo-600.webp" width="600" height="600" alt="" />
      </section>
      <section className="login-pane">
        <div className="login-form">
          <div className="login-head">
            <span className="eyebrow">{t('auth.eyebrow')}</span>
            <h1>{t('auth.title')}</h1>
          </div>
          {error && <p role="alert" className="notice error">{error}</p>}
          <button type="button" className="primary large" disabled={busy} onClick={() => void run(() => getSignInAdapter().signIn())}>
            {busy ? t('auth.signingIn') : t('auth.signIn')}
          </button>
        </div>
      </section>
    </div>
  );
}
