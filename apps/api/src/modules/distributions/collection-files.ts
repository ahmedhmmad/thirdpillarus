import { sql, type Kysely } from 'kysely';
import { COLLECTION_FILE_KINDS } from '@bms/shared';
import type { DB } from '../../platform/db';
import type { FileStore } from '../families/file-store';

export type CollectionFileKind = (typeof COLLECTION_FILE_KINDS)[number];

/** The family photo or paper a phone may add to a receipt. Each is opened on its own, and every opening is audited. */
export const ATTACHMENT_KINDS = ['family_photo', 'document'] as const satisfies readonly CollectionFileKind[];
export type AttachmentKind = (typeof ATTACHMENT_KINDS)[number];

/** What each kind of file is: the signature as a PNG, its strokes as JSON, the rest as photos. */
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

/**
 * Short-lived links (five minutes) to a handover's signature and thumbprint photo, and which photos or documents were added to it.
 * Those have no link here: DistributionsService.collectionFileUrl opens one, for `records` holders, with an audit entry.
 */
export interface CollectionFileLinks { signature?: string; thumbprint?: string; attachments?: AttachmentKind[] }

/**
 * The links for several collections at once. Only uploaded files count, and the stroke data is never named (it is not for
 * people). The caller decides whether the viewer may see them (the `records` permission, as for photos in 3b).
 */
export async function collectionFileLinks(tx: Kysely<DB>, files: FileStore, collectionIds: string[]): Promise<Map<string, CollectionFileLinks>> {
  const out = new Map<string, CollectionFileLinks>();
  if (collectionIds.length === 0) return out;
  const rows = (await sql<{ collection_id: string; kind: 'signature' | 'thumbprint' | AttachmentKind; s3_key: string }>`
    select collection_id, kind, s3_key from collection_files
    where collection_id = any (${collectionIds}::uuid[]) and kind in ('signature', 'thumbprint', 'family_photo', 'document') and uploaded_at is not null
    order by kind desc`.execute(tx)).rows;
  for (const r of rows) {
    const links = out.get(r.collection_id) ?? {};
    if (r.kind === 'signature' || r.kind === 'thumbprint') links[r.kind] = await files.presignGet(r.s3_key, `${r.kind}.${r.kind === 'signature' ? 'png' : 'jpg'}`);
    else links.attachments = [...(links.attachments ?? []), r.kind];
    out.set(r.collection_id, links);
  }
  return out;
}
