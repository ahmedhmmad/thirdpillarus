import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { DOC_MISSING_REASONS, DOCUMENT_CONTENT_TYPES, MAX_DOCUMENT_BYTES, UploadDocumentSchema } from '@bms/shared';
import { api, ApiError } from '../../api/client';
import type { Page } from '../../api/hooks';
import { Badge, type Tone } from '../../ui/Badge';
import { Notice } from '../../ui/Field';
import { Ltr } from '../../ui/Ltr';
import { TableWrap } from '../../ui/TableWrap';
import { DocumentViewer } from './DocumentViewer';
import { EField, errorKey, Problem } from './errors';
import { nameOf, type DocumentRow, type Household } from './types';

interface DocType { id: string; nameAr: string | null; nameEn: string; area: 'general' | 'medical' | 'assistance'; active: boolean }

const ALLOWED: readonly string[] = DOCUMENT_CONTENT_TYPES;

const STATUS_TONE: Record<string, Tone> = { uploaded: 'success', requested: 'info', pending_upload: 'neutral' };

/** Client-side file check, the same limits the API enforces. Returns an i18n key, or null when the file is fine. */
export function fileProblem(file: { type: string; size: number }): string | null {
  if (!ALLOWED.includes(file.type)) return 'beneficiaries.docs.errType';
  if (file.size < 1) return 'beneficiaries.docs.errEmpty';
  if (file.size > MAX_DOCUMENT_BYTES) return 'beneficiaries.docs.errSize';
  return null;
}

/**
 * Presigned upload: ask the API for a URL, PUT the file straight to storage with the same Content-Type
 * (the browser sets Content-Length from the file; nothing else is sent), then confirm. Returns the document id.
 */
export async function uploadDocument(countryId: string, personId: string, documentTypeId: string, file: File): Promise<string> {
  const headers = { 'x-country-id': countryId };
  const r = await api<{ documentId: string; uploadUrl: string }>(`/api/persons/${encodeURIComponent(personId)}/documents`, { headers, json: { documentTypeId, contentType: file.type, size: file.size } });
  let put: Response;
  try {
    put = await fetch(r.uploadUrl, { method: 'PUT', headers: { 'Content-Type': file.type }, body: file, credentials: 'omit' });
  } catch {
    throw new ApiError(0, { error: 'upload_failed' });
  }
  if (!put.ok) throw new ApiError(put.status, { error: 'upload_failed' });
  await api(`/api/documents/${encodeURIComponent(r.documentId)}/confirm`, { headers, json: {} });
  return r.documentId;
}

export function Documents({ household, countryId, canEdit, onChanged }: { household: Household; countryId: string; canEdit: boolean; onChanged: () => void }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const includeMedical = household.medicalNeeds !== undefined;
  const [adding, setAdding] = useState<'upload' | 'missing' | null>(null);
  const types = useQuery({ queryKey: ['document-types'], queryFn: () => api<Page<DocType>>('/api/document-types'), enabled: canEdit && adding !== null, retry: false, staleTime: 30 * 60_000 });
  const usable = (types.data?.items ?? []).filter((d) => d.active && (d.area === 'general' || (d.area === 'medical' && includeMedical)));
  const typeName = (d: DocType) => (lang === 'ar' && d.nameAr) || d.nameEn;
  const person = (id: string) => nameOf(household.members.find((m) => m.id === id), lang);
  const missing = household.documents.filter((d) => d.status === 'missing');
  const rows = household.documents.filter((d) => d.status !== 'missing');

  const [personId, setPersonId] = useState(household.members[0]?.id ?? '');
  const [typeId, setTypeId] = useState('');
  const [reason, setReason] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [ok, setOk] = useState(false);

  const reset = () => { setTypeId(''); setReason(''); setFile(null); setAdding(null); };
  const run = async (fn: () => Promise<unknown>) => {
    setProblem(null); setOk(false); setBusy(true);
    try { await fn(); setOk(true); reset(); onChanged(); } catch (e) { setProblem(e instanceof ApiError && (e.body as { error?: string } | undefined)?.error === 'upload_failed' ? 'beneficiaries.docs.errUpload' : errorKey(e)); } finally { setBusy(false); }
  };
  const upload = () => {
    if (!file || !typeId) { setProblem('beneficiaries.err.required'); return; }
    const p = fileProblem(file);
    if (p) { setProblem(p); return; }
    if (!UploadDocumentSchema.safeParse({ documentTypeId: typeId, contentType: file.type, size: file.size }).success) { setProblem('beneficiaries.err.invalid'); return; }
    void run(() => uploadDocument(countryId, personId, typeId, file));
  };
  const markMissing = () => {
    if (!typeId || !reason) { setProblem('beneficiaries.err.required'); return; }
    void run(async () => { await api(`/api/persons/${encodeURIComponent(personId)}/documents/missing`, { headers: { 'x-country-id': countryId }, json: { documentTypeId: typeId, reason } }); });
  };
  const [viewing, setViewing] = useState<DocumentRow | null>(null);
  const opener = useRef<HTMLButtonElement | null>(null);

  return (
    <div className="hh-stack">
      {/* Missing documents need follow-up: a warn tile (HouseholdView.dc.html); the others are a table in a card. */}
      {missing.length > 0 && (
        <section className="tile tone-warn" aria-labelledby="hh-missing">
          <h3 id="hh-missing">{t('beneficiaries.docs.missingTitle')}</h3>
          <ul className="hh-missing">
            {missing.map((d) => (
              <li key={d.id}>
                <span dir="auto">{person(d.personId)}</span>{' · '}<span dir="auto">{typeName({ ...d.documentType, active: true })}</span>
                {' · '}{t('beneficiaries.docs.statuses.missing')}
                {d.missingReason ? ` · ${t(`intake.docs.reasons.${d.missingReason}`, { defaultValue: t('beneficiaries.other') })}` : ''}
              </li>
            ))}
          </ul>
        </section>
      )}
      <div className="card">
        {household.documents.length === 0 ? <p className="empty">{t('beneficiaries.docs.none')}</p> : rows.length > 0 && (
          <TableWrap>
            <table className="table">
              <thead><tr><th>{t('beneficiaries.docs.person')}</th><th>{t('beneficiaries.docs.type')}</th><th>{t('beneficiaries.docs.status')}</th><th /></tr></thead>
              <tbody>
                {rows.map((d: DocumentRow) => (
                  <tr key={d.id}>
                    <td dir="auto" className="hh-name">{person(d.personId)}</td>
                    <td dir="auto">{typeName({ ...d.documentType, active: true })}</td>
                    <td>
                      <span className="hh-status">
                        <Badge tone={STATUS_TONE[d.status] ?? 'neutral'}>{t(`beneficiaries.docs.statuses.${d.status}`, { defaultValue: t('beneficiaries.other') })}</Badge>
                        {d.uploadedAt ? <Ltr>{d.uploadedAt.slice(0, 10)}</Ltr> : null}
                      </span>
                    </td>
                    <td>{d.status === 'uploaded' && <button type="button" className="compact" onClick={(e) => { opener.current = e.currentTarget; setViewing(d); }}>{t('beneficiaries.docs.view')}</button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
        <Problem k={problem} />
        {ok && <Notice kind="ok">{t('beneficiaries.saved')}</Notice>}
        {canEdit && (
          <div className="hh-actions">
            <button type="button" onClick={() => setAdding('upload')}>{t('beneficiaries.docs.upload')}</button>
            <button type="button" className="neutral" onClick={() => setAdding('missing')}>{t('beneficiaries.docs.markMissing')}</button>
          </div>
        )}
      </div>
      {viewing && (
        <DocumentViewer
          doc={viewing} countryId={countryId}
          title={`${typeName({ ...viewing.documentType, active: true })} · ${person(viewing.personId)}`}
          onClose={() => { setViewing(null); opener.current?.focus(); }}
        />
      )}
      {canEdit && adding && (
        <form className="card" noValidate aria-label={t(adding === 'upload' ? 'beneficiaries.docs.upload' : 'beneficiaries.docs.markMissing')} onSubmit={(e) => { e.preventDefault(); if (adding === 'upload') upload(); else markMissing(); }}>
          {types.isError && <Notice kind="error">{t('intake.docs.unavailable')}</Notice>}
          <div className="grid">
            <EField id="dc-person" label={t('beneficiaries.docs.person')}>
              {(i, a) => <select id={i} {...a} value={personId} onChange={(e) => setPersonId(e.target.value)}>{household.members.map((m) => <option key={m.id} value={m.id}>{nameOf(m, lang)}</option>)}</select>}
            </EField>
            <EField id="dc-type" label={t('beneficiaries.docs.type')}>
              {(i, a) => (
                <select id={i} {...a} value={typeId} onChange={(e) => setTypeId(e.target.value)}>
                  <option value="">{t('intake.choose')}</option>
                  {usable.map((d) => <option key={d.id} value={d.id}>{typeName(d)}</option>)}
                </select>
              )}
            </EField>
            {adding === 'upload' ? (
              <EField id="dc-file" label={t('beneficiaries.docs.file')}>
                {(i, a) => <input id={i} {...a} type="file" accept={DOCUMENT_CONTENT_TYPES.join(',')} onChange={(e) => { const f = e.target.files?.[0] ?? null; setFile(f); setProblem(f ? fileProblem(f) : null); }} />}
              </EField>
            ) : (
              <EField id="dc-reason" label={t('intake.docs.reason')}>
                {(i, a) => (
                  <select id={i} {...a} value={reason} onChange={(e) => setReason(e.target.value)}>
                    <option value="">{t('intake.choose')}</option>
                    {DOC_MISSING_REASONS.map((r) => <option key={r} value={r}>{t(`intake.docs.reasons.${r}`)}</option>)}
                  </select>
                )}
              </EField>
            )}
          </div>
          {adding === 'upload' && <p className="hh-muted">{t('beneficiaries.docs.limits')}</p>}
          <div className="hh-actions">
            <button type="submit" className="primary" disabled={busy}>{t('common.save')}</button>
            <button type="button" onClick={reset}>{t('common.cancel')}</button>
          </div>
        </form>
      )}
    </div>
  );
}
