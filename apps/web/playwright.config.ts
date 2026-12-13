import { defineConfig } from '@playwright/test';

/**
 * Visual budget: an absolute pixel count, not a ratio, so a small real change (a swapped badge tone is ~1,500 px, a
 * control border or a word a few hundred) fails on any screen size. Measured noise between container runs of the
 * same code (2026-12-13, 92 screenshots): 0 differing pixels at the per-pixel colour threshold 0.2; at threshold 0,
 * anti-aliased pill and badge edges in up to 9 screenshots, at most 34 px. 100 px sits about 3x above the worst.
 * VISUAL_STRICT=1 (visual-container.mjs while updating) allows no differing pixel, so every baseline that differs at
 * all (past the anti-aliasing shade the 0.2 colour threshold ignores) is rewritten; a run on unchanged code writes none.
 */
const strict = process.env.VISUAL_STRICT === '1';
const screenshot = { maxDiffPixels: strict ? 0 : 100, threshold: 0.2 };

export default defineConfig({
  testDir: './e2e',
  // Visual baselines are Linux-only (scripts/visual-container.mjs); the path keeps each spec's images apart.
  snapshotPathTemplate: '{testDir}/__screenshots__/{testFilePath}/{arg}{-platform}{ext}',
  expect: { toHaveScreenshot: { ...screenshot, animations: 'disabled', caret: 'hide' } },
  webServer: {
    command: 'pnpm build:e2e && pnpm preview',
    url: 'http://localhost:4173',
    reuseExistingServer: true,
    timeout: 120_000,
  },
  use: { baseURL: 'http://localhost:4173' },
});
