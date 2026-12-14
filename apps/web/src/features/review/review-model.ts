import { ApiError } from '../../api/client';
import { canSeeMoney } from '../../app/nav';
import { reversalErrorText } from '../assistance/money-model';
import type { Text } from '../assistance/log-model';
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

// ---- The Money tab ----

export { canSeeMoney };
/** The application, safeguarding and zakat queue: Finance alone has no part in it. */
export const canReviewQueue = (perms: readonly string[]): boolean => perms.includes('beneficiaries') || perms.includes('zakat_review');

export type EventFlag = 'pending_rate' | 'needs_review' | 'duplicate';
export type Role = 'country_manager' | 'finance';

/** GET /api/money/flagged, one row. */
export interface FlaggedEvent {
  id: string;
  type: string;
  typeOther: string | null;
  amount: string;
  currency: import('@bms/shared').CurrencyCode;
  usdAmount: string | null;
  fundingSource: 'pool' | 'held_trust';
  eventDate: string;
  flags: EventFlag[];
  createdBy: string;
  person: { id: string; nameAr: string | null; nameEn: string | null };
  householdRefCode: string | null;
  program: { id: string; nameAr: string; nameEn: string };
}

/** GET /api/reversals, one row (the parts the tab reads). */
export interface ReversalItem {
  id: string;
  status: 'open' | 'done' | 'rejected';
  reason: string;
  original: {
    kind: string; fundingSource: 'pool' | 'held_trust' | null; amount: string; currency: import('@bms/shared').CurrencyCode; date: string;
    person: { id: string; nameAr: string | null; nameEn: string | null; householdRefCode: string | null };
  };
  needs: Role[];
  waitingFor: Role[];
  approvals: { manager: { by: string; at: string } | null; finance: { by: string; at: string } | null };
  requestedBy: string;
  createdAt: string;
}

/** Only a Country Manager resolves a flag, and the sweep resolves pending_rate; a held-trust needs_review waits for the field-app phase. */
export const resolvableFlag = (flag: EventFlag, fundingSource: 'pool' | 'held_trust'): boolean =>
  flag === 'duplicate' || (flag === 'needs_review' && fundingSource === 'pool');

export const RESOLVE_REASON_MIN = 5;
export const resolveBody = (flag: EventFlag, reason: string) => (reason.trim().length < RESOLVE_REASON_MIN ? null : { flag, reason: reason.trim() });

export type SideState = 'waiting' | 'given' | 'given_by_you';
/** The approvals a request needs, in order, each with whether it is given (and whether by the signed-in user). */
export function approvalSides(v: Pick<ReversalItem, 'needs' | 'approvals'>, userId: string | undefined): Array<{ role: Role; state: SideState }> {
  return v.needs.map((role) => {
    const a = role === 'country_manager' ? v.approvals.manager : v.approvals.finance;
    return { role, state: !a ? 'waiting' : a.by === userId ? 'given_by_you' : 'given' };
  });
}

/** The side this user already approved, if any. Nobody gives both approvals, so they cannot decide the other side. */
export function approvedByYou(v: Pick<ReversalItem, 'approvals'>, userId: string | undefined): Role | null {
  if (!userId) return null;
  if (v.approvals.manager?.by === userId) return 'country_manager';
  if (v.approvals.finance?.by === userId) return 'finance';
  return null;
}

/** Approve/Reject are offered while the user holds the permission of a side still waiting and has not approved the other side. The server checks everything again. */
export function canDecide(v: Pick<ReversalItem, 'waitingFor' | 'approvals'>, userId: string | undefined, perms: readonly string[]): boolean {
  if (approvedByYou(v, userId)) return false;
  return v.waitingFor.some((r) => (r === 'country_manager' ? perms.includes('approve_overrides') : perms.includes('ledger_record_spend') || perms.includes('ledger_payout_revoke')));
}

const FLAG_ERRORS: Record<string, string> = {
  use_rates: 'useRates',
  country_manager_required: 'countryManagerRequired',
  held_review_not_available: 'heldReviewNotAvailable',
  flag_not_set: 'flagNotSet',
};

/**
 * The text for a failed resolve or decision, from the API's stable `error` code and structured fields. Flag codes have
 * their own texts under `review.money.err`; every reversal and decision code is the one in the beneficiaries feature
 * (`reversalErrorText`). A flag's own_entry reads as a resolution, not a reversal.
 */
export function moneyErrorText(e: unknown, action: 'resolve' | 'decide'): Text {
  if (e instanceof ApiError) {
    const b = bodyOf(e);
    const code = typeof b.error === 'string' ? b.error : '';
    const own = (v: unknown) => (v === 'finance' ? 'finance' : 'manager');
    if (action === 'resolve' && code === 'own_entry') return { key: 'review.money.err.ownEntry', vars: { approver: own(b.approverRole) } };
    if (action === 'resolve' && code === 'event_not_found') return { key: 'review.money.err.eventNotFound', vars: {} };
    if (FLAG_ERRORS[code]) {
      return { key: `review.money.err.${FLAG_ERRORS[code]}`, vars: { flag: typeof b.flag === 'string' ? b.flag : '', currency: typeof b.currency === 'string' ? b.currency : '' } };
    }
  }
  return reversalErrorText(e);
}

/** A list that failed to load: a stale cursor says to reload from the first page; anything else is a general load failure. */
export function moneyListErrorText(e: unknown): Text {
  if (e instanceof ApiError) {
    const issues = bodyOf(e).issues;
    if (Array.isArray(issues) && (issues[0] as { code?: string } | undefined)?.code === 'invalid_cursor') return { key: 'reversal.err.invalidCursor', vars: {} };
  }
  return { key: 'review.money.err.load', vars: {} };
}
