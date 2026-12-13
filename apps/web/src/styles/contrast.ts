/** WCAG 2.x contrast helper. Pairs are token names from tokens.css. */

function channel(v: number): number {
  const c = v / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function luminance(hex: string): number {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) throw new Error(`Expected #RRGGBB, got "${hex}"`);
  const n = parseInt(m[1]!, 16);
  return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
}

export function contrastRatio(fg: string, bg: string): number {
  const a = luminance(fg);
  const b = luminance(bg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** Text pairs (fg token, bg token), each needs at least 4.5:1. */
export const TEXT_PAIRS: ReadonlyArray<[fg: string, bg: string]> = [
  ['--c-ink', '--c-page'],
  ['--c-ink', '--c-surface'],
  ['--c-ink', '--c-tile'],
  ['--c-ink-2', '--c-surface'],
  ['--c-slate', '--c-surface'],
  ['--c-slate', '--c-page'],
  ['--c-slate-2', '--c-page'],
  ['--c-slate-2', '--c-surface'],
  ['--c-navy', '--c-page'],
  ['--c-navy', '--c-surface'],
  ['--c-navy', '--c-gold'],
  ['--c-brass', '--c-page'],
  ['--c-brass', '--c-surface'],
  ['--c-cream', '--c-navy'],
  ['--c-gold', '--c-navy'],
  ['--c-on-navy-meta', '--c-navy'],
  ['--c-red', '--c-surface'],
  ['--c-red', '--c-page'],
  ['--c-surface', '--c-red'],
  ['--tone-info-fg', '--tone-info-bg'],
  ['--tone-solid-fg', '--tone-solid-bg'],
  ['--tone-warn-fg', '--tone-warn-bg'],
  ['--tone-warn-strong', '--tone-warn-bg'],
  ['--tone-danger-fg', '--tone-danger-bg'],
  ['--tone-danger-strong', '--tone-danger-bg'],
  ['--tone-neutral-fg', '--tone-neutral-bg'],
  ['--tone-muted-fg', '--tone-muted-bg'],
  ['--tone-success-fg', '--tone-success-bg'],
  ['--tone-success-strong-fg', '--tone-success-strong-bg'],
  ['--tone-tag-fg', '--tone-tag-bg'],
  // The review decision panel, tinted by mode: its title (navy), labels (ink-2), help (slate) and required mark (red).
  ...(['--tone-info-soft', '--tone-warn-bg', '--tone-danger-bg'] as const).flatMap((bg) =>
    (['--c-navy', '--c-ink-2', '--c-slate', '--c-red'] as const).map((fg): [string, string] => [fg, bg])),
];

/** Component-boundary pairs, each needs at least 3:1 (WCAG 1.4.11). */
export const UI_PAIRS: ReadonlyArray<[fg: string, bg: string]> = [
  ['--c-control-line', '--c-surface'],
  ['--c-control-line', '--c-page'],
];
