import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api/client';
import { openFile } from '../../api/download';
import { errorKey, Problem } from './errors';
import type { DocumentRow } from './types';

/** Tab stays inside the dialog; Escape closes it. */
function trapKeys(e: KeyboardEvent<HTMLElement>, onClose: () => void) {
  if (e.key === 'Escape') { e.stopPropagation(); onClose(); return; }
  if (e.key !== 'Tab') return;
  const items = [...e.currentTarget.querySelectorAll<HTMLElement>('button, iframe')];
  const first = items[0]!;
  const last = items[items.length - 1]!;
  if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
}

/**
 * Shows a family document inside the page, so nothing is left on the reviewer's computer; only Download saves it.
 * The API records each link request as an opening, so the link is asked for once per viewer and never cached.
 */
export function DocumentViewer({ doc, title, countryId, onClose }: { doc: DocumentRow; title: string; countryId: string; onClose: () => void }) {
  const { t } = useTranslation();
  const root = useRef<HTMLDivElement>(null);
  const asked = useRef(false);
  const [src, setSrc] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const path = `/api/documents/${encodeURIComponent(doc.id)}/url`;

  useEffect(() => {
    root.current?.querySelector<HTMLElement>('h2')?.focus();
    if (asked.current) return; // StrictMode runs effects twice; one opening is one request
    asked.current = true;
    api<{ viewUrl: string }>(path, { headers: { 'x-country-id': countryId }, cache: 'no-store' }).then((r) => setSrc(r.viewUrl), (e: unknown) => setProblem(errorKey(e)));
  }, []);
  // A new link: the first one may have expired while the document was being read.
  const download = () => { setProblem(null); openFile(path, countryId).catch((e: unknown) => setProblem(errorKey(e))); };

  return (
    <div className="hh-viewer-backdrop">
      <div ref={root} role="dialog" aria-modal="true" aria-labelledby="hh-viewer-h" className="card hh-viewer" onKeyDown={(e) => trapKeys(e, onClose)}>
        <div className="hh-viewer-head">
          <h2 id="hh-viewer-h" tabIndex={-1} dir="auto">{title}</h2>
          <div className="hh-actions">
            <button type="button" className="neutral" onClick={download}>{t('beneficiaries.docs.download')}</button>
            <button type="button" onClick={onClose}>{t('beneficiaries.docs.close')}</button>
          </div>
        </div>
        <Problem k={problem} />
        {!src && !problem && <p role="status" className="hh-muted">{t('beneficiaries.docs.opening')}</p>}
        {src && (doc.contentType === 'application/pdf'
          ? <iframe src={src} title={title} referrerPolicy="no-referrer" />
          : <img src={src} alt={title} referrerPolicy="no-referrer" onError={() => { setSrc(null); setProblem('beneficiaries.docs.errShow'); }} />)}
      </div>
    </div>
  );
}
