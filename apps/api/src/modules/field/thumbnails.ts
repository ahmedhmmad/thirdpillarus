import { Logger } from '@nestjs/common';
import sharp from 'sharp';
import type { FileStore } from '../families/file-store';

/** Thumbnails of the people who may collect: 96x96 JPEG at quality 50 (plan call 5), about 2 to 4 KB each. */
export const THUMBNAIL_SIZE = 96;
/** Qualities tried in turn (plan call 5 starts at 50), and the most a thumbnail may weigh: 1000 of them keep a 500-family package under 4 MB. */
export const THUMBNAIL_QUALITIES = [50, 40, 30] as const;
export const THUMBNAIL_MAX_BYTES = 2500;
const CONCURRENCY = 8;

export interface PhotoDocument { id: string; s3Key: string }

/** The derived key a thumbnail is cached under, by photo document id: a photo is never edited in place, so the cache never goes stale. */
export const thumbnailKey = (documentId: string): string => `thumbnails/${documentId}-${THUMBNAIL_SIZE}.jpg`;

/**
 * Cuts the thumbnail of a photo: square crop, 96 px, JPEG, no metadata. The quality steps down (50, 40, 30) until it weighs at most
 * THUMBNAIL_MAX_BYTES; a photo that is still larger has no thumbnail (null) rather than a big one.
 */
export async function makeThumbnail(photo: Buffer): Promise<Buffer | null> {
  const square = sharp(photo).rotate().resize(THUMBNAIL_SIZE, THUMBNAIL_SIZE, { fit: 'cover' });
  for (const quality of THUMBNAIL_QUALITIES) {
    const jpeg = await square.clone().jpeg({ quality }).toBuffer();
    if (jpeg.length <= THUMBNAIL_MAX_BYTES) return jpeg;
  }
  return null;
}

/**
 * Thumbnails through the file store: a cached one is read back, a missing one is cut from the original and written under its
 * derived key. A photo that cannot be read (missing object, not an image) has no thumbnail and does not fail the package.
 */
export class Thumbnails {
  private readonly log = new Logger(Thumbnails.name);

  constructor(private readonly files: FileStore) {}

  /** Base64 JPEG by document id (documents without one are absent from the map). */
  async forDocuments(docs: PhotoDocument[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const queue = [...new Map(docs.map((d) => [d.id, d])).values()];
    const worker = async (): Promise<void> => {
      for (let d = queue.shift(); d; d = queue.shift()) {
        const t = await this.one(d);
        if (t) out.set(d.id, t.toString('base64'));
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, worker));
    return out;
  }

  private async one(d: PhotoDocument): Promise<Buffer | null> {
    try {
      const cached = await this.files.get(thumbnailKey(d.id));
      if (cached) return cached;
      const original = await this.files.get(d.s3Key);
      if (!original) return null;
      const thumb = await makeThumbnail(original);
      if (!thumb) return null;
      await this.files.putObject(thumbnailKey(d.id), thumb, 'image/jpeg');
      return thumb;
    } catch (e) {
      this.log.warn(`no thumbnail for document ${d.id}: ${(e as Error).message}`);
      return null;
    }
  }
}
