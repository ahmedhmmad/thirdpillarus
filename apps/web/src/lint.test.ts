// @vitest-environment node
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

const eslint = new ESLint({ cwd: new URL('../../../', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1') });
const lint = async (code: string) =>
  (await eslint.lintText(code, { filePath: 'apps/web/src/fixture.tsx' }))[0]!.messages.filter((m) => m.ruleId === 'no-restricted-syntax');

describe('logical-properties lint rule', () => {
  it('catches identifier keys', async () => {
    expect(await lint('export const a = { marginLeft: 1 };')).toHaveLength(1);
  });
  it('catches quoted keys', async () => {
    expect(await lint("export const a = { 'margin-left': 1, 'padding-right': 2, 'left': 0 };")).toHaveLength(3);
  });
  it('allows logical properties', async () => {
    expect(await lint("export const a = { marginInlineStart: 1, 'margin-inline-end': 2 };")).toHaveLength(0);
  });
});
