import { createContext, useContext } from 'react';
import { api, ApiError } from '../../api/client';

/** The files attached on the form, kept in this tab only until the form is sent. By `<person key>|<question>`. */
export type IntakeFiles = Record<string, File[]>;
export const fileKey = (personKey: string, question: string): string => `${personKey}|${question}`;

export const IntakeFilesContext = createContext<{ files: IntakeFiles; setFiles: (personKey: string, question: string, files: File[]) => void }>({ files: {}, setFiles: () => undefined });
export const useIntakeFiles = () => useContext(IntakeFilesContext);

/** A document the sent form said it has, as the submit answers it. */
export interface PromisedUpload { personKey: string; question: string }
export interface PendingFile extends PromisedUpload { file: File }

export const pendingFiles = (uploads: PromisedUpload[], files: IntakeFiles): PendingFile[] =>
  uploads.flatMap((u) => (files[fileKey(u.personKey, u.question)] ?? []).map((file) => ({ personKey: u.personKey, question: u.question, file })));

/**
 * One file of a sent form: where to put it, the file itself straight to storage, then "it is there". The person who sent the form may do
 * this without being allowed to open the family (intake-only staff). A file that already arrived counts as done.
 */
export async function sendIntakeFile(countryId: string, submissionId: string, f: PendingFile): Promise<void> {
  const headers = { 'x-country-id': countryId };
  const at = `/api/intake/drafts/${encodeURIComponent(submissionId)}/files`;
  let to: { documentId: string; uploadUrl: string };
  try {
    to = await api(at, { headers, json: { personKey: f.personKey, question: f.question, contentType: f.file.type, size: f.file.size } });
  } catch (e) {
    if (e instanceof ApiError && (e.body as { error?: string } | undefined)?.error === 'intake_upload_complete') return;
    throw e;
  }
  const put = await fetch(to.uploadUrl, { method: 'PUT', headers: { 'Content-Type': f.file.type }, body: f.file, credentials: 'omit' });
  if (!put.ok) throw new ApiError(put.status, { error: 'upload_failed' });
  await api(`${at}/${encodeURIComponent(to.documentId)}/confirm`, { headers, json: {} });
}
