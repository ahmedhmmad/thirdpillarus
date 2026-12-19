import { useEffect, useRef, useState } from 'react';

interface TurnstileApi {
  render(el: HTMLElement, opts: Record<string, unknown>): string;
  remove(id: string): void;
  reset(id: string): void;
}
declare global { interface Window { turnstile?: TurnstileApi } }

const SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
let loading: Promise<TurnstileApi> | undefined;

/** Cloudflare's script, loaded once, only on the review step (the page's CSP allows it for script and frame only). */
function load(): Promise<TurnstileApi> {
  loading ??= new Promise((resolve, reject) => {
    if (window.turnstile) return resolve(window.turnstile);
    const el = document.createElement('script');
    el.src = SCRIPT;
    el.async = true;
    el.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error('turnstile')));
    el.onerror = () => { loading = undefined; reject(new Error('turnstile')); };
    document.head.appendChild(el);
  });
  return loading;
}

/**
 * The human check, non-interactive unless Cloudflare decides it must ask (appearance interaction-only). `token` is null until it passes.
 * Without a site key (the staging build, where the server's check is the fake) there is nothing to render: `siteKey` null returns null token and
 * `required: false`, and the caller sends the documented test token.
 */
export function useTurnstile(siteKey: string | null, host: React.RefObject<HTMLDivElement>): { token: string | null; required: boolean; failed: boolean; reset: () => void } {
  const [token, setToken] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const widget = useRef<string | undefined>(undefined);

  useEffect(() => {
    if (!siteKey || !host.current) return undefined;
    let gone = false;
    void load().then((api) => {
      if (gone || !host.current) return;
      widget.current = api.render(host.current, {
        sitekey: siteKey,
        appearance: 'interaction-only',
        callback: (tk: string) => { setToken(tk); setFailed(false); },
        'expired-callback': () => setToken(null),
        'error-callback': () => { setToken(null); setFailed(true); },
      });
    }).catch(() => setFailed(true));
    return () => {
      gone = true;
      if (widget.current && window.turnstile) window.turnstile.remove(widget.current);
      widget.current = undefined;
    };
  }, [siteKey, host]);

  return {
    token, failed, required: siteKey !== null,
    reset: () => { setToken(null); if (widget.current && window.turnstile) window.turnstile.reset(widget.current); },
  };
}
