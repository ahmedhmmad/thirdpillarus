import { defineConfig } from 'vitest/config';

// Vitest 4+/5 replaced vitest.workspace.ts with `test.projects`.
export default defineConfig({
  test: { projects: ['db', 'packages/*', 'apps/*', 'infra'] },
});
