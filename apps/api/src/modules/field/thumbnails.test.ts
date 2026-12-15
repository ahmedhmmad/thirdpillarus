import { randomBytes } from 'node:crypto';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { makeThumbnail, THUMBNAIL_MAX_BYTES } from './thumbnails';

describe('makeThumbnail', () => {
  it('is 96x96 JPEG and at most 2,500 bytes for a smooth photo', async () => {
    const photo = await sharp({ create: { width: 400, height: 300, channels: 3, background: { r: 120, g: 90, b: 70 } } }).jpeg().toBuffer();
    const t = (await makeThumbnail(photo))!;
    expect(await sharp(t).metadata()).toMatchObject({ format: 'jpeg', width: 96, height: 96 });
    expect(t.length).toBeLessThanOrEqual(THUMBNAIL_MAX_BYTES);
  });

  it('never returns a thumbnail above the cap: a random-noise photo gets a small one or none', async () => {
    const noise = await sharp(randomBytes(96 * 96 * 3), { raw: { width: 96, height: 96, channels: 3 } }).jpeg({ quality: 95 }).toBuffer();
    const t = await makeThumbnail(noise);
    // random pixels cannot fit 2,500 bytes at quality 30: no thumbnail rather than a big one
    expect(t).toBeNull();
  });
});
