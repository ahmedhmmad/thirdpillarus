import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { openFile } from '../../api/download';
import { errorText } from '../../api/locked';
import { Notice } from '../../ui/Field';
import type { HandoverAttachment } from './detail-model';

/**
 * The family photo and the document taken at a handover: one button for each that exists. The link is asked for on the click only,
 * because the API records every opening. The parent shows this only to staff with the `records` permission.
 */
export function HandoverFiles({ distributionId, collectionId, countryId, attachments, className = 'dd-actions' }: {
  distributionId: string; collectionId: string; countryId: string; attachments: readonly HandoverAttachment[]; className?: string;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  if (attachments.length === 0) return null;
  const view = async (kind: HandoverAttachment) => {
    setProblem(null);
    setBusy(true);
    try { await openFile(`/api/distributions/${distributionId}/collections/${collectionId}/files/${kind}`, countryId); } catch (e) { setProblem(errorText(e, t)); } finally { setBusy(false); }
  };
  return (
    <>
      <div className={className} role="group" aria-label={t('distributions.files.group')}>
        {attachments.map((k) => <button key={k} type="button" className="neutral compact" disabled={busy} onClick={() => void view(k)}>{t(`distributions.files.${k}`)}</button>)}
      </div>
      {problem && <Notice kind="error">{problem}</Notice>}
    </>
  );
}
