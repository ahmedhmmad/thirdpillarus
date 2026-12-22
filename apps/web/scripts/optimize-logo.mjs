// Writes the sidebar and login logos (public/brand/logo-352.webp and logo-600.webp) from the mockup's 600 × 600 PNG.
// Run once, by hand, when the logo changes: node apps/web/scripts/optimize-logo.mjs
// It uses the Playwright Chromium already installed: the PNG is drawn on a canvas and exported as WebP at quality 0.9.
// The PNG itself is not shipped.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const web = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repo = resolve(web, '..', '..');
const source = join(repo, 'Third Pillar – Beneficiary Management System-project', 'dc', 'assets', '487cdb38a5d33590a263c03a5220d437.png');
const out = join(web, 'public', 'brand');
const SIZES = [352, 600];
const QUALITY = 0.9;

const png = `data:image/png;base64,${readFileSync(source).toString('base64')}`;
mkdirSync(out, { recursive: true });

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  for (const size of SIZES) {
    const dataUrl = await page.evaluate(
      async ({ src, size, quality }) => {
        const img = new Image();
        img.src = src;
        await img.decode();
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, size, size);
        return canvas.toDataURL('image/webp', quality);
      },
      { src: png, size, quality: QUALITY },
    );
    if (!dataUrl.startsWith('data:image/webp')) throw new Error(`this Chromium cannot encode WebP (got ${dataUrl.slice(0, 30)})`);
    const file = join(out, `logo-${size}.webp`);
    const bytes = Buffer.from(dataUrl.split(',')[1], 'base64');
    writeFileSync(file, bytes);
    console.log(`optimize-logo: ${file} (${(bytes.length / 1024).toFixed(1)} KB)`);
  }
} finally {
  await browser.close();
}
