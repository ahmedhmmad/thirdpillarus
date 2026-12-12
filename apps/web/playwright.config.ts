import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  // Visual baselines are Linux-only (scripts/visual-container.mjs); the path keeps each spec's images apart.
  snapshotPathTemplate: '{testDir}/__screenshots__/{testFilePath}/{arg}{-platform}{ext}',
  expect: { toHaveScreenshot: { maxDiffPixelRatio: 0.01, animations: 'disabled', caret: 'hide' } },
  webServer: {
    command: 'pnpm build:e2e && pnpm preview',
    url: 'http://localhost:4173',
    reuseExistingServer: true,
    timeout: 120_000,
  },
  use: { baseURL: 'http://localhost:4173' },
});
