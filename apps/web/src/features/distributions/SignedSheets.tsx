import { useMutation } from '@tanstack/react-query';
import { useState, type ChangeEvent } from 'react';
import { errorText } from '../../api/locked';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { api } from '../../api/client';
import { formatDate, type Lang } from '../../i18n/format';
import { Notice } from '../../ui/Field';
import { DateText } from '../../ui/Ltr';
import type { DistView, SheetData } from './detail-model';
import { SheetProblem, uploadSignedSheet } from './sheet-upload';

/**
 * Signed distribution list (the mockup's card): print the sheet, have each family sign, attach the scan or photo. Several
 * sheets can be attached; Remove keeps the file and the trail (the server sets `removed_at`). Attaching also works after the
 * distribution is closed, which clears the red alert.
 */
export function SignedSheets({ dist, sheets, countryId, lang, tz, onChanged, readOnly = false }: {
  dist: DistView; sheets: SheetData[]; countryId: string; lang: Lang; tz: string; onChanged: () => void; readOnly?: boolean;
}) {
  const { t } = useTranslation();
  const headers = { 'x-country-id': countryId };
  const [problem, setProblem] = useState<string | null>(null);
  const fail = (e: unknown) => setProblem(e instanceof SheetProblem ? t(e.key) : errorText(e, t));
  const attach = useMutation({
    mutationFn: async (files: File[]) => { for (const f of files) await uploadSignedSheet(countryId, dist.id, f); },
    onSuccess: () => { setProblem(null); onChanged(); },
    onError: (e) => { fail(e); onChanged(); },
  });
  const remove = useMutation({
    mutationFn: (sid: string) => api(`/api/distributions/${dist.id}/signed-sheets/${sid}`, { method: 'DELETE', headers }),
    onSuccess: () => { setProblem(null); onChanged(); },
    onError: fail,
  });
  const view = useMutation({
    mutationFn: (documentId: string) => api<{ url: string }>(`/api/distributions/${dist.id}/signed-sheets/${documentId}/url`, { headers }),
    onSuccess: (r) => { setProblem(null); window.open(r.url, '_blank', 'noopener'); },
    onError: fail,
  });
  const pick = (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (files.length > 0) attach.mutate(files);
  };
  const tzHere = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const cancelled = dist.status === 'cancelled';
  return (
    <>
      <div className="dd-card-head">
        <span className="dd-card-title">
          <h2 id="dd-h-sheets">{t('distributions.detail.sheets.title')}</h2>
          <span className="dl-hint">{t('distributions.detail.sheets.intro')}</span>
        </span>
      </div>
      {!readOnly && <div className="dd-actions">
        <Link to={`/distributions/${dist.id}/print`} className="dl-btn-outline">{t('distributions.detail.sheets.print')}</Link>
        {!cancelled && (
          <label className={`dl-attach${dist.status === 'closed' && dist.closedWithoutSheet ? ' alert' : ''}`}>
            {t(attach.isPending ? 'distributions.list.attaching' : 'distributions.detail.sheets.attach')}
            <input type="file" multiple accept="image/*,application/pdf" aria-label={t('distributions.detail.sheets.attach')} disabled={attach.isPending} onChange={pick} />
          </label>
        )}
      </div>}
      {sheets.length === 0 && <p className="dd-empty">{t('distributions.detail.sheets.none')}</p>}
      {sheets.map((s, i) => (
        <div key={s.id} className="dd-sheet">
          <span className="dd-sheet-main">
            <strong>{t('distributions.detail.sheets.name', { n: i + 1 })}</strong>
            <span className="dl-sub">{t('distributions.detail.sheets.meta', { name: s.attachedBy.name ?? '—' })} · <DateText>{formatDate(new Date(s.attachedAt), tz, tzHere, lang)}</DateText></span>
          </span>
          <span className="dd-actions">
            <button type="button" className="neutral compact" disabled={view.isPending} onClick={() => view.mutate(s.documentId)}>{t('distributions.detail.sheets.view')}</button>
            {!readOnly && <button type="button" className="neutral compact" disabled={remove.isPending} onClick={() => remove.mutate(s.id)}>{t('distributions.detail.sheets.remove')}</button>}
          </span>
        </div>
      ))}
      {problem && <Notice kind="error">{problem}</Notice>}
    </>
  );
}
