import { ApiError } from '../../api/client';
import { bodyOf, errorKey } from '../beneficiaries/errors';

export type Meeting = { date: string; method: 'in_person' | 'video' };

const text = (s: string) => s.trim();

/** The approve / waiting-list body, or null while a program, the meeting date or its method is missing. */
export function approveBody(decision: 'approve' | 'waiting_list', programIds: string[], meeting: { date: string; method: string }, comment: string) {
  if (programIds.length === 0 || !meeting.date || (meeting.method !== 'in_person' && meeting.method !== 'video')) return null;
  return { decision, programIds, meeting: { date: meeting.date, method: meeting.method } as Meeting, ...(text(comment) ? { comment: text(comment) } : {}) };
}

export function denyBody(reason: string, comment: string) {
  if (!reason || (reason === 'other' && !text(comment))) return null;
  return { decision: 'deny' as const, reason, ...(text(comment) ? { comment: text(comment) } : {}) };
}

export function safeguardingBody(visitedOn: string, outcome: string, comment: string) {
  if (!visitedOn || (outcome !== 'no_concerns' && outcome !== 'concerns')) return null;
  if (outcome === 'concerns' && !text(comment)) return null;
  return { visitedOn, outcome, ...(text(comment) ? { comment: text(comment) } : {}) };
}

export function zakatBody(outcome: string, reason: string) {
  if (!outcome || !text(reason)) return null;
  return { outcome, reason: text(reason) };
}

/** Undo is offered only on an application decided today (UTC) by the signed-in user. The server checks all of it again. */
export function canUndo(item: { kind: string; status: string; decidedBy: string | null; decidedAt: string | null }, userId: string | undefined, now: Date = new Date()): boolean {
  return item.kind === 'application' && item.status === 'done' && Boolean(userId) && item.decidedBy === userId && item.decidedAt !== null && item.decidedAt.slice(0, 10) === now.toISOString().slice(0, 10);
}

/** One Idempotency-Key per distinct request body: a retry of the same body replays, an edited body gets a fresh key. */
export function keyFor() {
  let last: { body: string; key: string } | null = null;
  return (body: unknown): string => {
    const s = JSON.stringify(body);
    if (!last || last.body !== s) last = { body: s, key: crypto.randomUUID() };
    return last.key;
  };
}

const CODES = new Set([
  'safeguarding_pending', 'own_intake', 'already_decided', 'changed_since', 'stale_assessment', 'no_settings', 'not_pending_review', 'program_unavailable',
  'visit_in_future', 'not_decider', 'undo_window_closed', 'not_decided', 'wrong_kind',
]);

/** The i18n key for a review failure. Never the server's English text. */
export function reviewErrorKey(e: unknown): string {
  if (!(e instanceof ApiError)) return 'common.error';
  const code = bodyOf(e).error;
  if (typeof code === 'string' && CODES.has(code)) return `review.err.${code}`;
  if (e.status === 404) return 'review.err.not_found';
  return errorKey(e);
}
