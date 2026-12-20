import { sql, type Kysely } from 'kysely';
import { COLLECTION_FILE_KINDS } from '@bms/shared';
import type { DB } from '../../platform/db';
import type { FileStore } from '../families/file-store';

export type CollectionFileKind = (typeof COLLECTION_FILE_KINDS)[number];

/** What each kind of file is: the signature as a PNG, its strokes as JSON, the thumbprint as a photo. */
export const COLLECTION_FILE_TYPES: Record<CollectionFileKind, string> = {
  signature: 'image/png',
  signature_strokes: 'application/json',
  family_photo: 'image/jpeg',
  document: 'image/jpeg',
  thumbprint: 'image/jpeg',
};

/** `collections/<country>/<distribution>/<collection>/<kind>` (ids only, never a name). */
export const collectionFileKey = (countryId: string, distributionId: string, collectionId: string, kind: CollectionFileKind): string =>
  `collections/${countryId}/${distributionId}/${collectionId}/${kind}`;

/** Short-lived links (five minutes) to the picture of a handover: its signature and its thumbprint photo, when each has been uploaded. */
export interface CollectionFileLinks { signature?: string; thumbprint?: string; family_photo?: string; document?: string }

/**
 * The links for several collections at once. Only uploaded files get a link, and only the two pictures (the stroke data is not
 * for people). The caller decides whether the viewer may see them (the `records` permission, as for photos in 3b).
 */
export async function collectionFileLinks(tx: Kysely<DB>, files: FileStore, collectionIds: string[]): Promise<Map<string, CollectionFileLinks>> {
  const out = new Map<string, CollectionFileLinks>();
  if (collectionIds.length === 0) return out;
  const rows = (await sql<{ collection_id: string; kind: 'signature' | 'thumbprint' | 'family_photo' | 'document'; s3_key: string }>`
    select collection_id, kind, s3_key from collection_files
    where collection_id = any (${collectionIds}::uuid[]) and kind in ('signature', 'thumbprint', 'family_photo', 'document') and uploaded_at is not null`.execute(tx)).rows;
  for (const r of rows) {
    const links = out.get(r.collection_id) ?? {};
    links[r.kind] = await files.presignGet(r.s3_key, `${r.kind}.${r.kind === 'signature' ? 'png' : 'jpg'}`);
    out.set(r.collection_id, links);
  }
  return out;
}
