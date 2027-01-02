import { Money, type CurrencyCode, type EmergencyEditInput } from '@bms/shared';
import type { operations } from '../../api/schema';

/** What a handover can carry besides its receipt. The API names what exists (`attachments`) and gives the link only when asked for one. */
export type HandoverAttachment = operations['DistributionsController_collectionFile']['parameters']['path']['kind'];

/** One recipient as GET /api/distributions/:id/recipients returns it (the fields this screen reads). */
export interface RecipientData {
  id: string;
  householdId: string;
  householdRef: string | null;
  personId: string | null;
  name: string;
  size: number;
  status: 'waiting' | 'collected' | 'denied' | 'absent' | 'removed' | string;
  stationId: string;
  stationName: string;
  via: 'listed' | 'override' | string;
  /** null: not eligible for the fund (Zakat only). */
  fund: 'zakat' | 'sadaqah' | null;
  /** This recipient's own cash; null: the distribution's amount. */
  amount?: string | null;
  heldBalance: string | null;
  collectors: { id: string; name: string; role: string }[];
  /** `id` and `attachments` come only for a viewer with the `records` permission. */
  collection: { receivedAt: string; late: boolean; collectedByName: string | null; eventIds: string[]; id?: string | null; attachments?: HandoverAttachment[] } | null;
  deniedReason: string | null;
}

export type ActionKind = 'receive' | 'deny' | 'absent' | 'late' | 'undo' | 'request_reversal';
export interface Action { kind: ActionKind }
export interface RecipientPerms {
  /** View only (System Admin's distributions_view): no marks and no station moves. */
  readOnly?: boolean;
  /** The distribution is scheduled (a pending, closed or cancelled one takes no marks). */
  collecting: boolean;
  /** Today is after the main day, so a collection is a late one. */
  afterMainDay: boolean;
  /** The person may ask for a reversal (holds a money permission). */
  canReverse: boolean;
  /** The person holds `records`, so they may open the family photo and document of a handover. */
  seeFiles?: boolean;
}

/**
 * What the person can do for one recipient. Undo of Received is a reversal request (3a: nothing is edited, a Country Manager
 * approves); Undo of Denied or Not present is immediate. A closed distribution offers nothing: reopen it first.
 */
export function recipientActions(row: { status: string }, perms: RecipientPerms): Action[] {
  if (!perms.collecting) return [];
  switch (row.status) {
    case 'waiting': return [{ kind: 'receive' }, { kind: 'deny' }, { kind: 'absent' }];
    case 'absent': return [{ kind: perms.afterMainDay ? 'late' : 'receive' }, { kind: 'undo' }];
    case 'denied': return [{ kind: 'undo' }];
    case 'collected': return perms.canReverse ? [{ kind: 'request_reversal' }] : [];
    default: return [];
  }
}

export interface ExceptionCounts { notOnList: number; denied: number; notEligible: number; duplicate?: number }
export type ExceptionKey = 'notOnList' | 'duplicate' | 'notEligible' | 'denied';

/** The Exceptions tile: the total and the non-zero parts in the mockup's order ("2 not on list · 1 not eligible"). */
export function kpiExceptions(c: ExceptionCounts): { total: number; parts: { key: ExceptionKey; count: number }[] } {
  const parts = ([['notOnList', c.notOnList], ['duplicate', c.duplicate ?? 0], ['notEligible', c.notEligible], ['denied', c.denied]] as [ExceptionKey, number][])
    .filter(([, n]) => n > 0).map(([key, count]) => ({ key, count }));
  return { total: parts.reduce((s, p) => s + p.count, 0), parts };
}

export interface CloseState {
  label: 'close' | 'closed';
  blocked: boolean;
  note: { key: string; vars: Record<string, string | number> };
}

/**
 * The close bar. `sheets` is how many signed sheets are attached; `pendingRate` is how many collections wait for an exchange
 * rate (the API refuses the close with that count, so it is 0 until a close was refused).
 */
export function closeState(dist: { status: string }, sheets: number, pendingRate: number): CloseState {
  const k = (s: string) => `distributions.detail.close.${s}`;
  if (dist.status === 'closed') return { label: 'closed', blocked: true, note: { key: k(sheets > 0 ? 'closedWithSheet' : 'closedNoSheet'), vars: {} } };
  if (dist.status !== 'scheduled') return { label: 'close', blocked: true, note: { key: k('notScheduled'), vars: {} } };
  if (pendingRate > 0) return { label: 'close', blocked: true, note: { key: k('blockedRate'), vars: { count: pendingRate } } };
  return { label: 'close', blocked: false, note: { key: k(sheets > 0 ? 'sheetAttached' : 'noSheet'), vars: {} } };
}

/** What one household or person gets: every item added up (one currency per distribution). */
export function perUnit(items: { money: { amount: string } }[], currency: CurrencyCode): Money {
  return items.reduce((s, i) => Money.fromMinor(s.minor + Money.parse(i.money.amount, currency).minor, currency), Money.fromMinor(0n, currency));
}

/** The "Value given" tile: the per-unit value times everyone collected. */
export function valueGiven(items: { money: { amount: string } }[], currency: CurrencyCode, collected: number): Money {
  return Money.fromMinor(perUnit(items, currency).minor * BigInt(collected), currency);
}

/** Counts for the tabs (removed rows are not counted). */
export function tally(rows: { status: string }[]): { collected: number; waiting: number; absent: number; denied: number } {
  const t = { collected: 0, waiting: 0, absent: 0, denied: 0 };
  for (const r of rows) if (r.status in t) t[r.status as keyof typeof t] += 1;
  return t;
}

/** Exceptions the loaded rows show: families added at the table, and (Zakat only) families not eligible who are still waiting. */
export function exceptionCounts(rows: RecipientData[], duplicate = 0): ExceptionCounts {
  return {
    duplicate,
    notOnList: rows.filter((r) => r.via === 'override').length,
    denied: rows.filter((r) => r.status === 'denied').length,
    notEligible: rows.filter((r) => r.fund === null && r.status !== 'collected').length,
  };
}

/** Isolates a figure, an amount or a name inside text of the other direction (so an Arabic line cannot reorder `45.00 EGP`). */
export const ltr = (s: string): string => `\u2066${s}\u2069`;
export const isolate = (s: string): string => `\u2068${s}\u2069`;

/** The 3a permissions that let someone ask for a reversal (POST /api/reversals accepts any of them). */
export const REVERSAL_REQUEST_PERMISSIONS = ['assistance_log', 'approve_overrides', 'ledger_record_spend', 'ledger_payout_revoke'] as const;
export const canRequestReversal = (permissions: readonly string[]): boolean => REVERSAL_REQUEST_PERMISSIONS.some((p) => permissions.includes(p));

/** One UUID per collection attempt: made when the person presses Received, kept for a retry, dropped after a success. */
export const newCollectionId = (): string => crypto.randomUUID();

/** GET /api/distributions/:id (the fields this screen reads). */
export interface DistView {
  id: string; refCode: string; title: string; status: 'pending' | 'scheduled' | 'closed' | 'cancelled' | string; live: boolean; date: string; lateUntil: string | null;
  startTime: string | null; endTime: string | null; programId: string; programNameAr: string; programNameEn: string; locationName: string;
  unit: 'household' | 'person' | string; fundRule: string; fundingSource: string; currency: CurrencyCode; recipientsTotal: number; recipientsCollected: number;
  closedWithoutSheet: boolean; closedAt: string | null; duplicateCount: number; pendingRateCount: number;
  /** What everyone on the list gets and what was given, counting the cash amounts some recipients have of their own (`ownAmounts`). */
  listedValue?: { amount: string; currency: CurrencyCode }; givenValue?: { amount: string; currency: CurrencyCode }; ownAmounts?: boolean;
  /** Files (signature, strokes, thumbprint, family photo, document) that had not arrived when it was closed: a snapshot, a file can still arrive later. */
  filesMissing?: { collectionId: string; kind: 'signature' | 'signature_strokes' | 'thumbprint' | 'family_photo' | 'document' }[];
  /** Files still missing now. */
  filesPendingCount?: number;
  items: { id: string; kind: string; money: { amount: string; currency: CurrencyCode }; item: string | null; quantity: number | null }[];
  stations: { id: string; name: string; position: number }[];
  /** Who is assigned: they can use the main phone and the supervisor PIN. */
  staff?: { userId: string; nameEn: string }[];
  location?: { id: string; name: string; address: string; directions: string | null; mapUrl: string };
}

/** GET /api/distributions/:id/funding-summary. */
export interface FundingSummaryData {
  funders: {
    fundingId: string; partnerId: string | null; name: string | null; budget: { amount: string; currency: CurrencyCode } | null; /** Pays for up to this many families instead. */ familiesLimit?: number | null; fund: 'zakat' | 'sadaqah' | null;
    covered: { amount: string; currency: CurrencyCode }; families: number; unspent: { amount: string; currency: CurrencyCode } | null;
  }[];
  runNo: number;
  stored: boolean;
}

/** GET /api/distributions/:id/signed-sheets. */
export interface SheetData {
  id: string; documentId: string; contentType: string | null; size: number | null; attachedAt: string;
  attachedBy: { id: string; name: string | null }; removedAt: string | null;
}

/** The distribution can still be edited and marked (not closed or cancelled). */
export const isOpen = (d: { status: string }): boolean => d.status === 'pending' || d.status === 'scheduled';

/** Partner budgets add up to more than the whole distribution costs (the mockup's red note). */
export function overBudget(budgets: string[], total: Money): boolean {
  let sum = 0n;
  for (const b of budgets) {
    try { sum += Money.parse(b, total.currency).minor; } catch { /* a budget still being typed adds nothing */ }
  }
  return sum > total.minor;
}

export interface EmergencyForm { title: string; date: string; startTime: string; endTime: string; lateUntil: string; locationId: string }
const hhmm = (s: string | null): string => (s ? s.slice(0, 5) : '');
export const emergencyStart = (d: DistView): EmergencyForm => ({
  title: d.title, date: d.date, startTime: hhmm(d.startTime), endTime: hhmm(d.endTime), lateUntil: d.lateUntil ?? '', locationId: d.location?.id ?? '',
});

/** Only what changed, so what a colleague saved meanwhile is not put back; null when nothing changed. An emptied late date or time takes it away. */
export function emergencyPayload(d: DistView, f: EmergencyForm): Omit<EmergencyEditInput, 'reason'> | null {
  const was = emergencyStart(d);
  const out: Omit<EmergencyEditInput, 'reason'> = {};
  for (const k of ['title', 'date', 'locationId'] as const) {
    const v = f[k].trim();
    if (v && v !== was[k]) out[k] = v;
  }
  for (const k of ['startTime', 'endTime', 'lateUntil'] as const) if (f[k] !== was[k]) out[k] = f[k] || null;
  return Object.keys(out).length > 0 ? out : null;
}
