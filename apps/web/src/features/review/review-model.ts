import { ApiError } from '../../api/client';
import type { operations } from '../../api/schema';
import { canSeeDistributions, canSeeMoney } from '../../app/nav';
import { choiceLabel, DUPLICATE_OUTCOMES, DUPLICATE_REASONS, type DuplicateOutcome, type DuplicateReason, type HeldDecision, type OutsideAidReview, type ProgramMatch, type SuggestedProgram } from '@bms/shared';
import type { TFunction } from 'i18next';
import { apiErrorText, refusal } from '../../api/error-text';
import { formatDate, formatDay, localeFor, type Lang } from '../../i18n/format';
import { reversalErrorText } from '../assistance/money-model';
import type { Text } from '../assistance/log-model';
import { bodyOf, errorKey } from '../beneficiaries/errors';
import type { HandoverAttachment } from '../distributions/detail-model';

export type Meeting = { date: string; method: 'in_person' | 'video' };

const text = (s: string) => s.trim();

/** The approve / waiting-list body, or null while a program, the meeting date or its method is missing. */
/** `emptyOk`: program fit was sent with no program chosen, so the family is added with no enrolments. */
export function approveBody(decision: 'approve' | 'waiting_list', programIds: string[], meeting: { date: string; method: string }, comment: string, emptyOk = false) {
  if ((programIds.length === 0 && !emptyOk) || !meeting.date || (meeting.method !== 'in_person' && meeting.method !== 'video')) return null;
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

/** Undo is offered only on an application or a program suggestion decided today (UTC) by the signed-in user. The server checks all of it again. */
export function canUndo(item: { kind: string; status: string; decidedBy: string | null; decidedAt: string | null }, userId: string | undefined, now: Date = new Date()): boolean {
  return (item.kind === 'application' || item.kind === 'program_suggestion') && item.status === 'done' && Boolean(userId) && item.decidedBy === userId && item.decidedAt !== null && item.decidedAt.slice(0, 10) === now.toISOString().slice(0, 10);
}

const DAY_MS = 86_400_000;
export const OVERDUE_DAYS = 7;
export const daysWaiting = (iso: string, now: Date = new Date()): number => Math.max(0, Math.floor((now.getTime() - Date.parse(iso)) / DAY_MS));
export const isOverdue = (iso: string, now: Date = new Date()): boolean => daysWaiting(iso, now) > OVERDUE_DAYS;

/** "Today", "Yesterday", "3 days ago", by the country's calendar (the viewer's until the country is known). */
export function daysAgoText(iso: string, lang: Lang, timeZone: string | undefined, now: Date = new Date()): string {
  const day = (d: Date) => Date.parse(new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d)) / DAY_MS;
  const text = new Intl.RelativeTimeFormat(localeFor(lang), { numeric: 'auto' }).format(Math.min(0, day(new Date(iso)) - day(now)), 'day');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** An outside aid review is late once its due date is past; every other item after a week. */
export const isLate = (i: { createdAt: string; outsideAid?: OutsideAidReview | null }): boolean => (i.outsideAid ? i.outsideAid.days < 0 : isOverdue(i.createdAt));

/** "Outside aid last reviewed 20 Nov 2025 · review due 20 Nov 2026 (in 14 days) · receives Food parcels (Zakat committee)". */
function aidText(a: OutsideAidReview, t: TFunction, lang: Lang): string {
  const list = a.current?.map((e) => t('review.aid.entry', { type: choiceLabel('aidType', e.aidType, lang === 'ar' ? 'ar' : 'en'), from: e.organisation })).join(lang === 'ar' ? '، ' : ', ');
  return [
    a.reviewedOn ? t('review.aid.last', { date: formatDay(a.reviewedOn, lang) }) : t('review.aid.never'),
    a.days < 0 ? t('review.aid.past', { date: formatDay(a.dueOn, lang) }) : t('review.aid.due', { date: formatDay(a.dueOn, lang), n: a.days }),
    a.current ? (list ? t('review.aid.receives', { list }) : t('review.aid.none')) : '',
  ].filter(Boolean).join(' · ');
}

/** Program fit of a family, opened in its country. */
export const fitPath = (householdId: string, countryId: string): string => `/intake/program-fit/${encodeURIComponent(householdId)}?country=${countryId}`;
/** A program an approved family matches, and whether it already waits for an approver: "Food Parcels · in Needs review". */
export function matchName(m: ProgramMatch, t: TFunction, lang: Lang): string {
  const program = (lang === 'ar' && m.nameAr) || m.nameEn;
  return m.inReview ? t('programBacklog.inReview', { program }) : program;
}

/** What a queue row is about: how the application came in and who it is for, or the documents still missing. */
export function itemText(i: { kind: string; household: { source: string; people: number; familyType: string | null }; missingDocuments: Array<{ nameAr: string; nameEn: string; people: number }> | null; outsideAid?: OutsideAidReview | null; program?: SuggestedProgram | null; note?: string | null }, t: TFunction, lang: Lang): string {
  if (i.program) return t('review.suggested', { program: lang === 'ar' ? i.program.nameAr : i.program.nameEn });
  if (i.kind === 'application_needed') return [t('review.applicationWhat'), i.note ? t('review.applicationNote', { note: i.note }) : ''].filter(Boolean).join(' · ');
  if (i.kind === 'message_problem') return t('review.call.what');
  if (i.outsideAid) return aidText(i.outsideAid, t, lang);
  const family = i.household.familyType ? t(`beneficiaries.familyShort.${i.household.familyType}`, { defaultValue: '' }) : '';
  const parts = i.kind === 'missing_documents' && i.missingDocuments?.length
    ? i.missingDocuments.map((d) => t('review.missing', { doc: lang === 'ar' ? d.nameAr : d.nameEn, n: d.people }))
    : i.kind === 'safeguarding_visit' ? [family, t('review.safeguardingWhat')]
    : [i.kind === 'application' ? t(`review.source.${i.household.source}`, { defaultValue: '' }) : '', t('review.people', { n: i.household.people }), family];
  return parts.filter(Boolean).join(' · ');
}

/** The period of Completed reviews: the last 24 hours, 7 days (the start) or 30 days, or two calendar dates. */
export type DonePeriod = { kind: '1' | '7' | '30' } | { kind: 'custom'; from: string; to: string };
const isDate = (s: string | null): s is string => /^\d{4}-\d{2}-\d{2}$/.test(s ?? '') && !Number.isNaN(Date.parse(s!));
export function readDonePeriod(sp: URLSearchParams): DonePeriod {
  const from = sp.get('from'), to = sp.get('to');
  if (isDate(from) && isDate(to) && from <= to) return { kind: 'custom', from, to };
  const w = sp.get('within');
  return { kind: w === '1' || w === '30' ? w : '7' };
}
/** How far ahead of UTC the zone is at an instant, in ms. */
function zoneOffset(at: number, timeZone: string): number {
  const f = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric', hourCycle: 'h23' });
  const v = Object.fromEntries(f.formatToParts(at).map((x) => [x.type, Number(x.value)]));
  return Date.UTC(v.year!, v.month! - 1, v.day!, v.hour!, v.minute!, v.second!) - at;
}
/** The instant a day (counted in UTC days, `plus` days on) starts in the zone. Read twice: the first guess can fall on the other side of a clock change. */
function dayStart(date: string, plus: number, timeZone: string): string {
  const utc = Date.parse(date) + plus * DAY_MS;
  const guess = utc - zoneOffset(utc, timeZone);
  return new Date(utc - zoneOffset(guess, timeZone)).toISOString();
}

/** The API's `since` (and `until`, exclusive). Custom dates are whole days of the country's calendar, both included, so everyone reads the same totals. */
export function periodBounds(p: DonePeriod, timeZone: string, now: Date = new Date()): Record<string, string> {
  if (p.kind !== 'custom') return { since: new Date(now.getTime() - Number(p.kind) * DAY_MS).toISOString() };
  return { since: dayStart(p.from, 0, timeZone), until: dayStart(p.to, 1, timeZone) };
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
  'program_fit_not_sent', 'program_fit_changed',
  'message_problem_not_open', 'not_active', 'already_enrolled', 'suggestion_needs_details', 'person_not_in_family', 'application_needed_open',
  'not_on_waiting_list', 'not_waiting_for_program', 'not_in_program',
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

export { canSeeDistributions, canSeeMoney };
/** The Messaging view of Needs review (templates, senders, messages with unknown outcome, consent follow-up, budget): the Messages permission. */
export const canSeeMessaging = (perms: readonly string[]): boolean => perms.includes('messages');
/** The application, safeguarding and zakat queue: Finance alone has no part in it. */
export const canReviewQueue = (perms: readonly string[]): boolean => perms.includes('beneficiaries') || perms.includes('zakat_review');

type FlaggedItem = operations['FlagsController_list']['responses'][200]['content']['application/json']['items'][number];
export type EventFlag = FlaggedItem['flags'][number];
export type Role = 'country_manager' | 'finance';

/**
 * GET /api/money/flagged, one row: the generated type of the API's response (the fields this page reads). `heldState`, `approvedBy` and
 * `approvedByMe` come only for a handover paid from held zakat without internet, whose payment is not in the ledger.
 */
export type FlaggedEvent = Pick<FlaggedItem, 'id' | 'type' | 'typeOther' | 'amount' | 'currency' | 'usdAmount' | 'fund' | 'fundingSource' | 'eventDate' | 'flags' | 'createdBy' | 'person'
  | 'householdRefCode' | 'program' | 'reviewReasons' | 'recordedBy' | 'clockGap' | 'heldState' | 'approvedBy' | 'approvedByMe'>;

export type { HeldDecision };
type HeldItem = Pick<FlaggedEvent, 'heldState' | 'approvedByMe' | 'flags' | 'createdBy' | 'recordedBy'>;
const isManager = (perms: readonly string[]): boolean => perms.includes('approve_overrides');
const isFinance = (perms: readonly string[]): boolean => perms.includes('ledger_record_spend');

/** The handover may be a second collection: that decision (Distributions view) comes before every other one. */
export const duplicateFirst = (e: Pick<HeldItem, 'heldState' | 'flags'>): boolean => e.heldState !== undefined && e.flags.includes('duplicate');
const isOwn = (e: HeldItem, userId: string): boolean => e.createdBy === userId || e.recordedBy?.id === userId;

/**
 * What this person may decide now: a Country Manager approves, and may move or reject until the payment is posted; Finance may reject
 * until it was rejected once, and posts after the approval. Nobody decides a handover they recorded, and the person who approved it does not post it.
 */
export function heldActions(e: HeldItem, perms: readonly string[], userId: string | undefined): HeldDecision[] {
  if (!e.heldState || !userId || duplicateFirst(e) || isOwn(e, userId)) return [];
  const out: HeldDecision[] = [];
  if (e.heldState === 'held' && isManager(perms)) out.push('approve');
  if (e.heldState === 'approved' && isFinance(perms) && !e.approvedByMe) out.push('post');
  if (isManager(perms)) out.push('move_to_sadaqah');
  if (isManager(perms) || (isFinance(perms) && e.heldState !== 'rejected')) out.push('reject');
  return out;
}

/** What this person cannot do and who must act instead (a text under `review.money.trust`), or null. */
export function heldNote(e: HeldItem, perms: readonly string[], userId: string | undefined): Text | null {
  if (!e.heldState || !userId) return null;
  const note = (key: string, role: Role): Text => ({ key: `review.money.trust.${key}`, vars: { role } });
  const role: Role = e.heldState === 'approved' ? 'finance' : 'country_manager';
  if (duplicateFirst(e)) return note('duplicateFirst', role);
  // rejected once: only a Country Manager is left, whoever recorded it
  if (e.heldState === 'rejected' && !isManager(perms)) return note('managerOnlyNow', role);
  if (isOwn(e, userId)) return note('own', role);
  if (role === 'finance' ? !isFinance(perms) && !isManager(perms) : !isManager(perms)) return note(role === 'finance' ? 'financeNext' : 'managerNext', role);
  return e.heldState === 'approved' && e.approvedByMe && isFinance(perms) ? note('approvedByMe', role) : null;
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

/** Why the aid waits, as codes: the failed checks, and the phone's clock. */
export const reasonCodes = (e: Pick<FlaggedEvent, 'reviewReasons' | 'clockGap'>): string[] => [...new Set([...e.reviewReasons, ...(e.clockGap ? ['clock_gap'] : [])])];

/** Pool zakat given to a person who was not eligible: the server never accepts it as it is, so it is reversed, not resolved. */
export const mustBeReversed = (e: Pick<FlaggedEvent, 'fund' | 'fundingSource' | 'reviewReasons'>): boolean =>
  e.fundingSource === 'pool' && e.fund === 'zakat' && e.reviewReasons.includes('not_eligible');

/**
 * The flags a Country Manager clears with a reason. The sweep clears pending_rate; a held-zakat needs_review ends with its decision
 * (`heldActions`), and a waiting handover's duplicate with the collected-twice decision.
 */
export const resolvableFlag = (flag: EventFlag, e: Pick<FlaggedEvent, 'fund' | 'fundingSource' | 'heldState' | 'reviewReasons'>): boolean =>
  (flag === 'duplicate' && !e.heldState) || (flag === 'needs_review' && e.fundingSource === 'pool' && !mustBeReversed(e));

export const RESOLVE_REASON_MIN = 5;
export const heldBody = (decision: HeldDecision, reason: string) => (reason.trim().length < RESOLVE_REASON_MIN ? null : { decision, reason: reason.trim() });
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
  held_duplicate_open: 'heldDuplicateOpen',
  zakat_needs_eligibility: 'zakatNeedsEligibility',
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

const HELD_ERRORS: Record<string, string> = {
  held_review_state: 'heldReviewState',
  held_duplicate_open: 'heldDuplicateOpen',
  held_not_eligible: 'heldNotEligible',
  held_no_wakalah: 'heldNoWakalah',
  held_same_approver: 'heldSameApprover',
  insufficient_balance: 'heldInsufficientBalance',
  account_closed: 'heldAccountClosed',
  own_entry: 'heldOwnEntry',
  event_not_found: 'eventNotFound',
};
const HELD_STATES = ['held', 'approved', 'posted', 'rejected', 'reversed', 'reversal_open'];

/** The words of a refused held-zakat decision: its own codes under `review.money.err`, a missing role, then the shared `errors.<code>` texts. */
export function heldErrorText(e: unknown, t: TFunction): string {
  const { code, status } = refusal(e);
  const key = code ? HELD_ERRORS[code] : undefined;
  if (e instanceof ApiError && key) {
    const b = bodyOf(e);
    return t(`review.money.err.${key}`, {
      state: typeof b.state === 'string' && HELD_STATES.includes(b.state) ? b.state : 'other',
      approver: b.approverRole === 'finance' ? 'finance' : 'manager',
    });
  }
  if (status === 403 && code !== 'permission_denied') return t('review.money.err.heldForbidden');
  return apiErrorText(e, t);
}

/** A list that failed to load: a stale cursor says to reload from the first page; anything else is a general load failure. */
export function moneyListErrorText(e: unknown): Text {
  if (e instanceof ApiError) {
    const issues = bodyOf(e).issues;
    if (Array.isArray(issues) && (issues[0] as { code?: string } | undefined)?.code === 'invalid_cursor') return { key: 'reversal.err.invalidCursor', vars: {} };
  }
  return { key: 'review.money.err.load', vars: {} };
}

// ---- The Distributions tab ----

export type DistributionReviewKind = 'duplicate' | 'override' | 'missing_sheet';

/** GET /api/distribution-review, one row. `id` is the collection (duplicate), the recipient (override) or the distribution (missing_sheet). */
export interface DistributionReviewItem {
  kind: DistributionReviewKind;
  id: string;
  distributionId: string;
  distributionRef: string;
  distributionTitle: string;
  householdId: string | null;
  householdRef: string | null;
  headNameAr: string | null;
  headNameEn: string | null;
  at: string;
  reason: string | null;
}

export interface CollectionItemData { eventId: string; type: string; method: string; amount: string; currency: import('@bms/shared').CurrencyCode; fund: 'zakat' | 'sadaqah'; status: 'recorded' | 'reversed'; item: string | null; quantity: number | null }
/** One handover of the pair. */
export interface CollectionDetailData {
  id: string;
  receivedAt: string;
  late: boolean;
  /** How it was recorded and how the family acknowledged it (null: nothing was asked, or an older record). */
  mode?: 'online' | 'offline';
  receipt?: 'signature' | 'thumbprint' | 'paper' | null;
  /** The phone's clock was far from the server's, so the order follows the server's time. */
  clockGap?: boolean;
  /** Five-minute links, present only once the file arrived and only for records holders. `attachments` names the photo and document, which open on a click. */
  files?: { signature?: string; thumbprint?: string; attachments?: HandoverAttachment[] };
  duplicate: boolean;
  reversed: boolean;
  overrideReason: string | null;
  station: { id: string; name: string };
  staff: { id: string; name: string | null };
  collectedBy: { personId: string; nameAr: string | null; nameEn: string | null };
  items: CollectionItemData[];
}
export interface DecisionData { id: string; outcome: DuplicateOutcome; reason: DuplicateReason | null; note: string | null; decidedAt: string; flaggedFraud: boolean }
/** GET /api/distribution-review/duplicates/:collectionId */
export interface DuplicatePairData {
  distribution: { id: string; ref: string; title: string; status: string };
  household: { id: string; ref: string | null; headNameAr: string | null; headNameEn: string | null };
  first: CollectionDetailData | null;
  second: CollectionDetailData;
  decision: DecisionData | null;
}

/** The list as the page shows it: one section per kind (the API orders by time, oldest first, across kinds). */
export function groupReviewItems(items: readonly DistributionReviewItem[]): Record<DistributionReviewKind, DistributionReviewItem[]> {
  const g: Record<DistributionReviewKind, DistributionReviewItem[]> = { duplicate: [], override: [], missing_sheet: [] };
  for (const i of items) g[i.kind].push(i);
  return g;
}

export const DECISION_NOTE_MIN = 5;
export { DUPLICATE_OUTCOMES, DUPLICATE_REASONS };

/**
 * The decision body, or null while it is incomplete. Keep as recorded may carry a reason; Move to sadaqah and Reverse need one;
 * Other needs a note (at least 5 characters, as the API checks).
 */
export function decisionBody(outcome: string, reason: string, note: string): { outcome: DuplicateOutcome; reason?: DuplicateReason; note?: string } | null {
  if (!(DUPLICATE_OUTCOMES as readonly string[]).includes(outcome)) return null;
  const o = outcome as DuplicateOutcome;
  const hasReason = (DUPLICATE_REASONS as readonly string[]).includes(reason);
  if (o !== 'keep_as_recorded' && !hasReason) return null;
  const r = hasReason ? (reason as DuplicateReason) : undefined;
  const n = text(note);
  if (r === 'other' && n.length < DECISION_NOTE_MIN) return null;
  return { outcome: o, ...(r ? { reason: r } : {}), ...(n ? { note: n } : {}) };
}

/**
 * The words of a refused decision or acknowledgement, in the user's language: `errors.<code>` filled from the API's params (a role or a
 * permission shows as its label, never the code; `previousAt` in the country's time zone). An open reversal request is a 3a code with its own text.
 */
export function decisionErrorText(e: unknown, t: TFunction, countryTz: string, lang: Lang): string {
  const r = refusal(e);
  if (r.code === 'reversal_open') return t('errors.reversal_open');
  if (r.code === 'already_decided' && !r.vars.previousAt) return t('errors.already_decided_now');
  const extra: Record<string, string> = {};
  if (r.vars.previousAt) extra.previousAt = formatDate(new Date(r.vars.previousAt), countryTz, countryTz, lang);
  return apiErrorText(e, t, extra);
}
