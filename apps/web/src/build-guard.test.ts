// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

describe('release build guard', () => {
  it('refuses to build when VITE_E2E is set', () => {
    const script = new URL('../scripts/build.mjs', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
    const r = spawnSync(process.execPath, [script], { env: { ...process.env, VITE_E2E: '1' }, encoding: 'utf8' });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('VITE_E2E');
  });
});
