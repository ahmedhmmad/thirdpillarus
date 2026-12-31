import { useCallback, useEffect, useState } from 'react';
import { DOCUMENT_CONTENT_TYPES, MAX_DOCUMENT_BYTES } from '@bms/shared/src/schemas/documents';
import type { UploadLinkView } from '@bms/shared/src/schemas/public-application';
import { countryFromPath, detectLang, tokenFromHash } from './ApplyPage';
import { ApplyError, openUploadLink, sendMissing } from './api';
import { Field } from './fields';
import { t, type StringKey } from './strings';
import type { Bilingual, Lang } from './types';

type Phase = { kind: 'loading' } | { kind: 'failed' } | { kind: 'refused'; message: Bilingual | null; helpline: string | null } | { kind: 'ready'; view: UploadLinkView };
interface Item { file?: File; refused?: StringKey; state: 'open' | 'arrived' | number; problem?: Bilingual }
type Doc = UploadLinkView['documents'][number];

/** `/apply/u` is the page for missing documents (country codes have two letters, so `u` is never one). */
export const isUploadPath = (pathname: string, search = ''): boolean => countryFromPath(pathname, search).toLowerCase() === 'u';

const both = (key: StringKey): Bilingual => ({ en: t('en', key), ar: t('ar', key) });

/** The family sends the documents that are missing: one file for each, chosen first and sent together. Nothing already sent can be seen here. */
export function UploadPage({ initialLang }: { initialLang?: Lang }) {
  const [lang, setLang] = useState<Lang>(initialLang ?? detectLang(navigator.languages ?? [navigator.language]));
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });
  const [items, setItems] = useState<Record<string, Item>>({});
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState<StringKey | null>(null);
  const item = (id: string): Item => items[id] ?? { state: 'open' };
  const put = useCallback((id: string, v: Item): void => setItems((all) => ({ ...all, [id]: v })), []);

  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
    document.title = t(lang, 'upTitle');
  }, [lang]);

  const open = useCallback(async (): Promise<void> => {
    setPhase({ kind: 'loading' });
    const token = tokenFromHash(location.hash);
    if (!token) return setPhase({ kind: 'refused', message: null, helpline: null });
    try {
      const view = await openUploadLink(token);
      setLang(view.language);
      setPhase({ kind: 'ready', view });
    } catch (e) {
      if (!(e instanceof ApplyError) || !e.body.message) return setPhase({ kind: 'failed' });
      if (e.body.language === 'ar' || e.body.language === 'en') setLang(e.body.language);
      setPhase({ kind: 'refused', message: e.body.message as Bilingual, helpline: (e.body.helpline as string | null | undefined) ?? null });
    }
  }, []);
  useEffect(() => { void open(); }, [open]);

  const choose = (id: string, file: File | undefined): void => {
    if (!file) return;
    setNotice(null);
    const refused: StringKey | undefined = !(DOCUMENT_CONTENT_TYPES as readonly string[]).includes(file.type) ? 'fileType' : file.size > MAX_DOCUMENT_BYTES ? 'fileTooBig' : undefined;
    put(id, refused ? { state: 'open', refused } : { state: 'open', file });
  };

  const send = async (docs: Doc[]): Promise<void> => {
    const chosen = docs.filter((d) => item(d.id).file && item(d.id).state === 'open');
    if (chosen.length === 0) return setNotice('upNone');
    setNotice(null);
    setSending(true);
    for (const d of chosen) {
      const file = item(d.id).file!;
      put(d.id, { file, state: 0 });
      try {
        await sendMissing(tokenFromHash(location.hash), d.id, file, (part) => put(d.id, { file, state: part }));
        put(d.id, { state: 'arrived' });
      } catch (e) {
        const said = e instanceof ApplyError ? (e.body.message as Bilingual | undefined) : undefined;
        put(d.id, { file, state: 'open', problem: said ?? both('upFailed') });
      }
    }
    setSending(false);
  };

  // closing the page loses the files that have not arrived
  useEffect(() => {
    if (!sending) return undefined;
    const ask = (e: BeforeUnloadEvent): void => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [sending]);

  const help = (n: string | null) => (n ? <p className="apl-note">{t(lang, 'helpline', { number: `\u2066${n}\u2069` })}</p> : null);
  const body = (): JSX.Element => {
    if (phase.kind === 'loading') return <p className="apl-loading" role="status">{t(lang, 'upLoading')}</p>;
    if (phase.kind === 'failed') return (
      <section className="apl-card apl-notice" role="alert" data-testid="notice-failed">
        <p>{t(lang, 'upLoadFailed')}</p>
        <button type="button" className="apl-primary" onClick={() => void open()}>{t(lang, 'retry')}</button>
      </section>
    );
    if (phase.kind === 'refused') return (
      <section className="apl-card apl-notice" role="alert" data-testid="notice-refused">
        <p>{phase.message ? phase.message[lang] : t(lang, 'upNoCode')}</p>
        {help(phase.helpline)}
      </section>
    );
    const docs = phase.view.documents;
    const left = docs.filter((d) => item(d.id).state !== 'arrived');
    if (left.length === 0) return (
      <section className="apl-card apl-done" role="status" data-testid="upload-done">
        <h2 className="apl-h2">{t(lang, docs.length > 0 ? 'upDone' : 'upNothing')}</h2>
        <p>{t(lang, 'upDoneBody')}</p>
        {help(phase.view.helpline)}
      </section>
    );
    return (
      <>
        <section className="apl-card" aria-labelledby="apl-up-h" data-testid="upload-list">
          <h2 id="apl-up-h" className="apl-h2">{t(lang, 'upNeeded')}</h2>
          <p className="apl-note">{t(lang, 'upHelp')}</p>
          {docs.map((d) => {
            const s = item(d.id);
            const label = t(lang, 'upFor', { document: d.name[lang], person: `\u2068${d.person[lang]}\u2069` });
            if (s.state === 'arrived') return <p key={d.id} className="apl-doc" data-state="arrived"><strong>{label}</strong> · {t(lang, 'fileArrived')}</p>;
            if (typeof s.state === 'number') return <div key={d.id} className="apl-doc" data-state="sending"><strong>{label}</strong> <progress max={1} value={s.state} aria-label={label} /></div>;
            return (
              <div key={d.id} className="apl-doc" data-state="open">
                <Field id={`doc-${d.id}`} field={d.id} label={label} lang={lang} error={s.refused}>
                  {(a) => (s.file ? (
                    <span className="apl-file">
                      <bdi>{s.file.name}</bdi>
                      <button type="button" className="apl-link" disabled={sending} onClick={() => put(d.id, { state: 'open' })} aria-label={t(lang, 'removeFile', { name: s.file.name })}>{t(lang, 'remove')}</button>
                    </span>
                  ) : (
                    <span className="apl-pick">
                      <input {...a} type="file" accept={DOCUMENT_CONTENT_TYPES.join(',')} disabled={sending} onChange={(e) => { choose(d.id, e.target.files?.[0]); e.target.value = ''; }} />
                      <span aria-hidden="true">{t(lang, 'chooseFile')}</span>
                    </span>
                  ))}
                </Field>
                {s.problem ? <p className="apl-err" role="alert">{s.problem[lang]}</p> : null}
              </div>
            );
          })}
        </section>
        {notice ? <p className="apl-banner" role="alert">{t(lang, notice)}</p> : null}
        <div className="apl-nav">
          <span />
          <button type="button" className="apl-primary" onClick={() => void send(docs)} disabled={sending} aria-busy={sending}>{t(lang, sending ? 'sending' : 'upSend')}</button>
        </div>
        {help(phase.view.helpline)}
      </>
    );
  };

  return (
    <main className="apl" data-testid="upload-page">
      <header className="apl-head">
        <div className="apl-head-bar">
          <button type="button" className="apl-lang" onClick={() => setLang(lang === 'ar' ? 'en' : 'ar')} aria-label={t(lang, 'switchLabel')} lang={lang === 'en' ? 'ar' : 'en'}>{t(lang, 'switchTo')}</button>
        </div>
        <img className="apl-logo" src="/brand/card-logo-navy.png" alt="Third Pillar" width="140" height="34" />
        <h1 className="apl-title">{t(lang, 'upTitle')}</h1>
      </header>
      <div className="apl-body">{body()}</div>
    </main>
  );
}
