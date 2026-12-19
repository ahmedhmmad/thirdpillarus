import { useCallback, useEffect, useState } from 'react';
import { DigitalFamilyIdCard } from './DigitalFamilyIdCard';
import { text } from './strings';
import type { Lang, PublicCard } from './types';

type State =
  | { kind: 'loading' }
  | { kind: 'ok'; card: PublicCard }
  | { kind: 'invalid' }
  | { kind: 'limited'; hour: boolean; seconds?: number }
  | { kind: 'error' };

/** The token is the URL fragment (`/id#tp1...`): it is never sent as part of a URL, only in the body of the request. */
export function tokenFromHash(hash: string): string {
  const raw = hash.replace(/^#/, '').trim();
  try { return decodeURIComponent(raw); } catch { return raw; }
}

export function detectLang(languages: readonly string[]): Lang {
  const first = (languages[0] ?? '').toLowerCase();
  return first.startsWith('en') ? 'en' : 'ar';
}

/** The portrait as a blob: URL (the page's CSP allows no other image origin), or null when there is none. */
export async function fetchPhoto(token: string, signal?: AbortSignal): Promise<string | null> {
  try {
    const res = await fetch('/api/public/digital-id/photo', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }),
      cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer', ...(signal ? { signal } : {}),
    });
    return res.status === 200 ? URL.createObjectURL(await res.blob()) : null;
  } catch {
    return null;
  }
}

export async function fetchCard(token: string, signal?: AbortSignal): Promise<State> {
  try {
    const res = await fetch('/api/public/digital-id', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }),
      cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer', ...(signal ? { signal } : {}),
    });
    if (res.status === 200) return { kind: 'ok', card: (await res.json()) as PublicCard };
    if (res.status === 404) return { kind: 'invalid' };
    if (res.status === 429) {
      const body = (await res.json().catch(() => ({}))) as { code?: string; retryAfterSeconds?: number };
      return { kind: 'limited', hour: body.code === 'too_many_attempts', ...(typeof body.retryAfterSeconds === 'number' ? { seconds: body.retryAfterSeconds } : {}) };
    }
    return { kind: 'error' };
  } catch {
    return { kind: 'error' };
  }
}

function Notice({ lang, state, onRetry, onSwitchLang }: { lang: Lang; state: Exclude<State, { kind: 'loading' | 'ok' }>; onRetry: () => void; onSwitchLang: () => void }) {
  const kind = state.kind;
  const body = kind === 'limited' ? (state.hour ? 'limitedHourBody' : 'limitedBody') : kind === 'invalid' ? 'invalidBody' : 'errorBody';
  return (
    <div className="pid pid-notice" role="status" data-testid={`notice-${kind}`}>
      <header className="pid-head">
        <img className="pid-logo-dark" src="/brand/card-logo-navy.png" alt="Third Pillar" width="140" height="34" />
        <button type="button" className="pid-lang" onClick={onSwitchLang} aria-label={text(lang, 'switchLabel')} lang={lang === 'en' ? 'ar' : 'en'}>{text(lang, 'switchTo')}</button>
      </header>
      <h1 className="pid-notice-title">{text(lang, kind === 'invalid' ? 'invalidTitle' : kind === 'limited' ? 'limitedTitle' : 'errorTitle')}</h1>
      <p>{text(lang, body)}</p>
      {kind === 'error' || (kind === 'limited' && !state.hour) ? <button type="button" className="pid-save" onClick={onRetry}>{text(lang, 'retry')}</button> : null}
    </div>
  );
}

/** Opens the card named by the fragment. Fetched live on every load; nothing is stored on the phone. */
export function DigitalIdPage({ initialLang }: { initialLang?: Lang }) {
  const [lang, setLang] = useState<Lang>(initialLang ?? detectLang(typeof navigator === 'undefined' ? [] : navigator.languages ?? [navigator.language]));
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [photo, setPhoto] = useState<string | undefined>();

  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
  }, [lang]);

  useEffect(() => {
    const token = tokenFromHash(window.location.hash);
    if (!token) { setState({ kind: 'invalid' }); return; }
    const ctl = new AbortController();
    setState({ kind: 'loading' });
    let made: string | null = null;
    setPhoto(undefined);
    void fetchCard(token, ctl.signal).then(async (s) => {
      if (ctl.signal.aborted) return;
      setState(s);
      if (s.kind === 'ok' && s.card.hasPhoto) {
        made = await fetchPhoto(token, ctl.signal);
        if (made && !ctl.signal.aborted) setPhoto(made);
      }
    });
    return () => { ctl.abort(); if (made) URL.revokeObjectURL(made); };
  }, [attempt]);

  // a link opened in a tab that already shows another card
  useEffect(() => {
    const onHash = () => setAttempt((n) => n + 1);
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const switchLang = useCallback(() => setLang((l) => (l === 'en' ? 'ar' : 'en')), []);
  if (state.kind === 'loading') return <div className="pid pid-loading" role="status">{text(lang, 'loading')}</div>;
  if (state.kind === 'ok') return <DigitalFamilyIdCard card={state.card} lang={lang} onSwitchLang={switchLang} {...(photo ? { photoSrc: photo } : {})} />;
  return <Notice lang={lang} state={state} onRetry={() => setAttempt((n) => n + 1)} onSwitchLang={switchLang} />;
}
