import type { ReactNode } from 'react';

export type Tone = 'info' | 'solid' | 'warn' | 'danger' | 'neutral' | 'muted' | 'success' | 'tag';

/** A status chip. The tone class picks colours from tokens.css. */
export function Badge({ tone, children, compact }: { tone: Tone; children: ReactNode; compact?: boolean }) {
  return <span className={`badge tone-${tone}${compact ? ' compact' : ''}`}>{children}</span>;
}

const HOUSEHOLD: Record<string, Tone> = {
  active: 'info',
  active_imported: 'info',
  pending_review: 'warn',
  waiting_list: 'warn',
  denied: 'danger',
  draft: 'neutral',
  inactive: 'neutral',
};

/** Household status → tone. Unknown values are neutral. */
export function householdTone(status: string): Tone {
  return HOUSEHOLD[status] ?? 'neutral';
}

/** Zakat outcome → tone. An expired eligible assessment needs attention (warn). */
export function zakatTone(status: string | undefined, expired?: boolean): Tone {
  if (status === 'eligible') return expired ? 'warn' : 'solid';
  if (status === 'needs_review') return 'warn';
  if (status?.startsWith('not_eligible')) return 'danger';
  return 'neutral';
}

const REVIEW: Record<string, Tone> = {
  approve: 'solid',
  approved: 'solid',
  waiting_list: 'warn',
  deny: 'danger',
  denied: 'danger',
};

/** Review outcome (decision value or past tense) → tone. Unknown values are neutral. */
export function reviewTone(outcome: string): Tone {
  return REVIEW[outcome] ?? 'neutral';
}
