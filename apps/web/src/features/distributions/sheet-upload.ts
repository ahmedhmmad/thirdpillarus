import { api } from '../../api/client';

const TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
const MAX_BYTES = 10 * 1024 * 1024;

/** A file the page refuses before asking the server; `key` is the i18n key that says why. */
export class SheetProblem extends Error {
  constructor(readonly key: string) { super(key); }
}

/** The Phase 2 path for a signed sheet: presigned upload, PUT, confirm, then attach to the distribution. */
export async function uploadSignedSheet(countryId: string, distributionId: string, file: File): Promise<void> {
  const headers = { 'x-country-id': countryId };
  if (!TYPES.includes(file.type)) throw new SheetProblem('distributions.list.err.fileType');
  if (file.size > MAX_BYTES) throw new SheetProblem('distributions.list.err.fileSize');
  const r = await api<{ documentId: string; uploadUrl: string }>(`/api/distributions/${distributionId}/signed-sheets/upload`, { headers, json: { contentType: file.type, size: file.size } });
  let put: Response;
  try {
    put = await fetch(r.uploadUrl, { method: 'PUT', headers: { 'Content-Type': file.type }, body: file, credentials: 'omit' });
  } catch {
    throw new SheetProblem('distributions.list.err.uploadFailed');
  }
  if (!put.ok) throw new SheetProblem('distributions.list.err.uploadFailed');
  await api(`/api/documents/${encodeURIComponent(r.documentId)}/confirm`, { headers, json: {} });
  await api(`/api/distributions/${distributionId}/signed-sheets`, { headers, json: { documentId: r.documentId } });
}
