import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  webServer: {
    command: 'pnpm build && pnpm preview',
    url: 'http://localhost:4173',
    reuseExistingServer: true,
    timeout: 120_000,
    env: { VITE_E2E: '1' }, // lets e2e inject a stand-in sign-in adapter; absent from production builds
  },
  use: { baseURL: 'http://localhost:4173' },
});
