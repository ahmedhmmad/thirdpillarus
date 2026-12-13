// @vitest-environment node
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const src = fileURLToPath(new URL('..', import.meta.url));
const walk = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
// #RGB, #RRGGBB or #RRGGBBAA (also #RGBA), not followed by another hex digit or word character.
const HEX = /#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})(?![0-9a-z_-])/gi;

describe('raw colours', () => {
  it('only tokens.css holds raw hex colours', () => {
    const offenders = walk(src)
      .filter((f) => f.endsWith('.css'))
      .map((f) => relative(src, f).split(sep).join('/'))
      .filter((f) => f !== 'styles/tokens.css')
      .flatMap((f) => (readFileSync(join(src, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').match(HEX) ?? []).map((m) => `${f}: ${m}`));
    expect(offenders).toEqual([]);
  });
});
