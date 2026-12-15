import { Logger } from '@nestjs/common';
import sharp from 'sharp';
import type { FileStore } from '../families/file-store';

/** Thumbnails of the people who may collect: 96x96 JPEG at quality 50 (plan call 5), about 2 to 4 KB each. */
export const THUMBNAIL_SIZE = 96;
export const THUMBNAIL_QUALITY = 50;
const CONCURRENCY = 8;

export interface PhotoDocument { id: string; s3Key: string }

/** The derived key a thumbnail is cached under, by photo document id: a photo is never edited in place, so the cache never goes stale. */
export const thumbnailKey = (documentId: string): string => `thumbnails/${documentId}-${THUMBNAIL_SIZE}.jpg`;

/** Cuts the thumbnail of a photo: square crop, 96 px, JPEG quality 50, no metadata. */
export function makeThumbnail(photo: Buffer): Promise<Buffer> {
  return sharp(photo).rotate().resize(THUMBNAIL_SIZE, THUMBNAIL_SIZE, { fit: 'cover' }).jpeg({ quality: THUMBNAIL_QUALITY }).toBuffer();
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
      await this.files.putObject(thumbnailKey(d.id), thumb, 'image/jpeg');
      return thumb;
    } catch (e) {
      this.log.warn(`no thumbnail for document ${d.id}: ${(e as Error).message}`);
      return null;
    }
  }
}
