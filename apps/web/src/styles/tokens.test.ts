// @vitest-environment node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { contrastRatio, TEXT_PAIRS, UI_PAIRS } from './contrast';

const css = readFileSync(resolve(__dirname, 'tokens.css'), 'utf8');
const arBlock = /:root\[lang='ar'\]\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';

function parse(src: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of src.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out.set(m[1]!, m[2]!.trim());
  return out;
}
const rootTokens = parse(css.replace(/:root\[lang='ar'\]\s*\{[^}]*\}/, ''));
const arTokens = parse(arBlock);

function hex(name: string): string {
  const v = rootTokens.get(name);
  if (!v) throw new Error(`token ${name} missing`);
  return v;
}
const ratio = ([fg, bg]: readonly [string, string]) => contrastRatio(hex(fg), hex(bg));
const near = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThan(0.01);

describe('contrastRatio', () => {
  it('matches the WCAG formula', () => {
    const r = contrastRatio('#4A5068', '#FFFFFF');
    expect(r).toBeGreaterThan(7.95);
    expect(r).toBeLessThan(7.97);
  });
});

describe('contrast pairs', () => {
  it('resolve to tokens that exist and meet 4.5:1 for text', () => {
    for (const pair of TEXT_PAIRS) expect(ratio(pair), pair.join(' on ')).toBeGreaterThanOrEqual(4.5);
  });
  it('meet 3:1 for component boundaries', () => {
    for (const pair of UI_PAIRS) expect(ratio(pair), pair.join(' on ')).toBeGreaterThanOrEqual(3);
  });
  it('includes the documented pairs at their documented ratios', () => {
    const find = (fg: string, bg: string) => {
      expect(TEXT_PAIRS.some(([f, b]) => f === fg && b === bg), `${fg} on ${bg}`).toBe(true);
      return ratio([fg, bg]);
    };
    near(find('--c-slate-2', '--c-page'), 5.68);
    near(find('--c-brass', '--c-page'), 5.33);
    near(find('--tone-warn-fg', '--tone-warn-bg'), 7.33);
    near(find('--tone-danger-fg', '--tone-danger-bg'), 8.2);
    near(find('--c-on-navy-meta', '--c-navy'), 12.3);
    near(find('--c-gold', '--c-navy'), 11.62);
    near(find('--c-red', '--c-surface'), 10.05);
    near(ratio(['--c-control-line', '--c-surface']), 3.4);
    near(ratio(['--c-control-line', '--c-page']), 3.07);
  });
});

describe('tokens.css', () => {
  it('pins the user-decided borders', () => {
    expect(hex('--c-control-line')).toBe('#958A76');
    expect(hex('--c-divider')).toBe('#D9CFBD');
  });
  it('never uses the rejected #8A8478', () => {
    expect(css.toUpperCase()).not.toContain('#8A8478');
  });
  it('defines scale tokens', () => {
    for (const n of [2, 3, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 28, 32, 40, 48, 56]) expect(hex(`--sp-${n}`)).toBe(`${n}px`);
    expect(hex('--r-xl')).toBe('12px');
    expect(hex('--h-control')).toBe('44px');
  });
  it('overrides type tokens for Arabic', () => {
    expect(arTokens.get('--lh-body')).toBe('1.8');
    expect(arTokens.get('--lh-head')).toBe('1.5');
    expect(arTokens.get('--fw-display')).toBe('700');
  });
});
