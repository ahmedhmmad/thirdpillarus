import { useCallback, useEffect, useState } from 'react';
import { countryFromPath, detectLang, tokenFromHash } from './ApplyPage';
import { ApplyError, openStopLink, stopEmails } from './api';
import { t } from './strings';
import type { Bilingual, Lang } from './types';

type Phase = { kind: 'loading' | 'failed' | 'ask' | 'stopping' | 'notStopped' | 'done' } | { kind: 'refused'; message: Bilingual | null };

/** `/apply/e` is the unsubscribe page (country codes have two letters, so `e` is never one). */
export const isStopPath = (pathname: string, search = ''): boolean => countryFromPath(pathname, search).toLowerCase() === 'e';

/** One button that stops email to the address the link was sent to. Mail programs open links by themselves, so opening the page stops nothing. */
export function StopEmailsPage({ initialLang }: { initialLang?: Lang }) {
  const [lang, setLang] = useState<Lang>(initialLang ?? detectLang(navigator.languages ?? [navigator.language]));
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });

  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
    document.title = t(lang, 'stTitle');
  }, [lang]);

  const run = useCallback(async (stop: boolean): Promise<void> => {
    const token = tokenFromHash(location.hash);
    if (!token) return setPhase({ kind: 'refused', message: null });
    setPhase({ kind: stop ? 'stopping' : 'loading' });
    try {
      const r = await (stop ? stopEmails : openStopLink)(token);
      if (!stop) setLang(r.language);
      setPhase({ kind: r.stopped ? 'done' : 'ask' });
    } catch (e) {
      if (e instanceof ApplyError && e.body.message) setPhase({ kind: 'refused', message: e.body.message as Bilingual });
      else setPhase({ kind: stop ? 'notStopped' : 'failed' });
    }
  }, []);
  useEffect(() => { void run(false); }, [run]);

  const body = (): JSX.Element => {
    if (phase.kind === 'loading') return <p className="apl-loading" role="status">{t(lang, 'upLoading')}</p>;
    if (phase.kind === 'failed') return (
      <section className="apl-card apl-notice" role="alert" data-testid="notice-failed">
        <p>{t(lang, 'upLoadFailed')}</p>
        <button type="button" className="apl-primary" onClick={() => void run(false)}>{t(lang, 'retry')}</button>
      </section>
    );
    if (phase.kind === 'refused') return (
      <section className="apl-card apl-notice" role="alert" data-testid="notice-refused"><p>{phase.message ? phase.message[lang] : t(lang, 'stNoCode')}</p></section>
    );
    if (phase.kind === 'done') return (
      <section className="apl-card apl-done" role="status" data-testid="stop-done">
        <h2 className="apl-h2">{t(lang, 'stDone')}</h2>
        <p>{t(lang, 'stAgain')}</p>
      </section>
    );
    return (
      <section className="apl-card apl-notice" data-testid="stop-ask">
        <p>{t(lang, 'stAsk')}</p>
        {phase.kind === 'notStopped' ? <p className="apl-err" role="alert">{t(lang, 'stFailed')}</p> : null}
        <button type="button" className="apl-primary" disabled={phase.kind === 'stopping'} aria-busy={phase.kind === 'stopping'} onClick={() => void run(true)}>{t(lang, 'stButton')}</button>
      </section>
    );
  };

  return (
    <main className="apl" data-testid="stop-page">
      <header className="apl-head">
        <div className="apl-head-bar">
          <button type="button" className="apl-lang" onClick={() => setLang(lang === 'ar' ? 'en' : 'ar')} aria-label={t(lang, 'switchLabel')} lang={lang === 'en' ? 'ar' : 'en'}>{t(lang, 'switchTo')}</button>
        </div>
        <img className="apl-logo" src="/brand/card-logo-navy.png" alt="Third Pillar" width="140" height="34" />
        <h1 className="apl-title">{t(lang, 'stTitle')}</h1>
      </header>
      <div className="apl-body">{body()}</div>
    </main>
  );
}
