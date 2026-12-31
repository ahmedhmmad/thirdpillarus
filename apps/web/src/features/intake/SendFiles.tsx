import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { INTAKE_QUESTION } from '@bms/shared';
import { Notice } from '../../ui/Field';
import { sendIntakeFile, type PendingFile } from './files';

/**
 * After the form is accepted: sends its files one after another. What fails stays listed with a retry; leaving it is allowed, because the
 * family's page and the review keep showing the document as not here yet.
 */
export function SendFiles({ countryId, submissionId, files, labelOf, onDone }: { countryId: string; submissionId: string; files: PendingFile[]; labelOf: (key: string) => string; onDone: () => void }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language === 'ar' ? 'ar' : 'en';
  const [left, setLeft] = useState(files);
  const [busy, setBusy] = useState(true);
  const started = useRef(false);
  const done = useRef(onDone);
  done.current = onDone;
  const send = useCallback(async (list: PendingFile[]) => {
    setBusy(true);
    const failed: PendingFile[] = [];
    for (const f of list) {
      try { await sendIntakeFile(countryId, submissionId, f); } catch { failed.push(f); }
      setLeft((now) => now.filter((x) => x !== f || failed.includes(x)));
    }
    if (failed.length === 0) { done.current(); return; }
    setLeft(failed);
    setBusy(false);
  }, [countryId, submissionId]);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void send(files);
  }, [send, files]);
  // closing the tab now would lose the files
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, []);
  return (
    <div className="card" data-testid="send-files">
      {busy ? <p role="status">{t('intake.files.sending', { remaining: left.length, total: files.length })}</p> : (
        <>
          <Notice kind="error">{t('intake.files.failed')}</Notice>
          <ul>{left.map((f, i) => <li key={i}><span dir="auto">{labelOf(f.personKey)}</span>: {INTAKE_QUESTION.get(f.question)?.label[lang]} (<span dir="auto">{f.file.name}</span>)</li>)}</ul>
          <div className="in-actions">
            <button type="button" onClick={onDone}>{t('intake.files.later')}</button>
            <button type="button" className="primary" onClick={() => void send(left)}>{t('intake.formVersion.retry')}</button>
          </div>
        </>
      )}
    </div>
  );
}
