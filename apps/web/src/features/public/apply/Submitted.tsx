import type { PublicUploadSlot } from '@bms/shared/src/schemas/public-application';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApplyError, finishUploads, getConfig, sendFile } from './api';
import { t } from './strings';
import type { Bilingual, Lang } from './types';

export interface FileToSend { slot: PublicUploadSlot; file: File; label: Bilingual }
/** waiting, a share from 0 to 1 while it goes, arrived, failed (can be tried again), closed (cannot). */
type State = 'waiting' | number | 'arrived' | 'failed' | 'closed';

const TRIES = 3;
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** The application is with the server. Its files go now, one after the other, from this page's memory. */
export function Submitted({ lang, reference, cc, csrf, submitKey, files }: { lang: Lang; reference: string; cc: string; csrf: { current: string }; submitKey: string; files: FileToSend[] }) {
  const [states, setStates] = useState<State[]>(() => files.map(() => 'waiting'));
  const now = useRef(states);
  const running = useRef(false);
  const set = useCallback((i: number, s: State): void => {
    now.current = now.current.map((x, j) => (j === i ? s : x));
    setStates(now.current);
  }, []);

  const sendOne = useCallback(async (i: number): Promise<State> => {
    const { slot, file } = files[i]!;
    for (let n = 1; ; n += 1) {
      try {
        set(i, 0);
        await sendFile(cc, csrf.current, submitKey, slot, file, (part) => set(i, part));
        return 'arrived';
      } catch (e) {
        const code = e instanceof ApplyError ? e.code : '';
        if (code === 'upload_complete') return 'arrived'; // it was there: only the answer was lost
        if (code === 'upload_closed' || code === 'upload_not_expected' || code === 'draft_expired') return 'closed';
        if (n >= TRIES) return 'failed';
        if (e instanceof ApplyError && e.status === 403) await getConfig(cc).then((c) => { csrf.current = c.csrfToken; }, () => undefined);
        const asked = e instanceof ApplyError ? Number(e.body.retryAfterSeconds ?? 0) : 0;
        await wait(Math.min(60_000, Math.max(asked * 1000, 1000 * 2 ** (n - 1))));
      }
    }
  }, [cc, csrf, files, set, submitKey]);

  const run = useCallback(async (): Promise<void> => {
    if (running.current || files.length === 0) return;
    running.current = true;
    for (let i = 0; i < files.length; i += 1) if (now.current[i] !== 'arrived' && now.current[i] !== 'closed') set(i, 'waiting');
    for (let i = 0; i < files.length; i += 1) if (now.current[i] === 'waiting') set(i, await sendOne(i));
    running.current = false;
    // nothing more can be sent: the server forgets this browser's application
    if (!now.current.includes('failed')) await finishUploads(cc, csrf.current, submitKey).catch(() => undefined);
  }, [cc, csrf, files, sendOne, set, submitKey]);
  useEffect(() => { void run(); }, [run]);

  const busy = states.some((s) => s === 'waiting' || typeof s === 'number');
  const failed = states.includes('failed');
  // closing the page loses the files that have not arrived
  const leaving = busy || failed;
  useEffect(() => {
    if (!leaving) return undefined;
    const ask = (e: BeforeUnloadEvent): void => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [leaving]);

  const message = busy ? 'filesSending' : failed ? 'filesFailed' : states.includes('closed') ? 'filesClosed' : 'filesDone';
  return (
    <>
      <section className="apl-card apl-done" aria-labelledby="apl-done-h" data-testid="submitted">
        <h2 id="apl-done-h" className="apl-h2">{t(lang, 'doneTitle')}</h2>
        <p>{t(lang, 'doneBody')}</p>
        <p className="apl-refbox"><span>{t(lang, 'reference')}</span><strong dir="ltr" data-testid="reference">{reference}</strong></p>
        <p className="apl-note">{t(lang, 'doneNext')}</p>
      </section>
      {files.length > 0 ? (
        <section className="apl-card" aria-labelledby="apl-files-h" data-testid="files" data-state={message}>
          <h2 id="apl-files-h" className="apl-h2">{t(lang, 'docsTitle')}</h2>
          <p className={message === 'filesFailed' || message === 'filesClosed' ? 'apl-banner' : 'apl-note'} role="status">{t(lang, message)}</p>
          <ul className="apl-people">
            {files.map((f, i) => {
              const s = states[i]!;
              return (
                <li key={i} data-state={typeof s === 'number' ? 'sending' : s}>
                  <strong dir="auto">{f.label[lang]}</strong>
                  {typeof s === 'number'
                    ? <progress max={1} value={s} aria-label={f.label[lang]} />
                    : <span>{t(lang, s === 'waiting' ? 'fileWaiting' : s === 'arrived' ? 'fileArrived' : 'fileFailed')}</span>}
                </li>
              );
            })}
          </ul>
          {failed && !busy ? <button type="button" className="apl-primary" onClick={() => void run()}>{t(lang, 'retry')}</button> : null}
        </section>
      ) : null}
    </>
  );
}
