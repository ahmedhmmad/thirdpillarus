import { formatDay, type Lang } from '../../i18n/format';

/** GET /api/distributions/:id/sheet (printRows). The sheet is neutral: a guardian and a beneficiary, never "mother" or "orphan". */
export interface PrintRowData { n: number; ref: string; guardianName: string | null; beneficiaryName: string; phone: string | null }
export interface PrintHeaderData {
  ref: string; title: string; programNameAr: string; programNameEn: string; date: string; startTime: string | null; endTime: string | null;
  locationName: string; locationAddress: string; count: { number: number; unit: 'household' | 'person' };
}
export interface PrintSheetData { distribution: PrintHeaderData; kind: 'general' | 'person'; rows: PrintRowData[] }

export type SheetColumn = 'n' | 'ref' | 'name' | 'guardian' | 'beneficiary' | 'phone' | 'signature';

/** The columns of the A4 list, in reading order. A per-person list has a guardian and a beneficiary; a household list has one name. */
export function sheetColumns(kind: 'general' | 'person'): SheetColumn[] {
  return kind === 'person'
    ? ['n', 'ref', 'guardian', 'beneficiary', 'phone', 'signature']
    : ['n', 'ref', 'name', 'phone', 'signature'];
}

/** The text of one cell; a missing phone or guardian prints as an empty cell, never as "null". */
export function sheetCell(col: SheetColumn, row: PrintRowData): string {
  switch (col) {
    case 'n': return String(row.n);
    case 'ref': return row.ref;
    case 'name': case 'beneficiary': return row.beneficiaryName;
    case 'guardian': return row.guardianName ?? '';
    case 'phone': return row.phone ?? '';
    case 'signature': return '';
  }
}

/** Cells that are Latin text (IDs, phone numbers) print left to right inside the right-to-left sheet. */
export const isLtrColumn = (col: SheetColumn): boolean => col === 'ref' || col === 'phone';

/** "30 Oct 2026 · 09:00 – 15:00"; the time range is left out when the distribution has none. */
export function sheetWhen(h: Pick<PrintHeaderData, 'date' | 'startTime' | 'endTime'>, lang: Lang): string {
  const day = formatDay(h.date, lang);
  return h.startTime && h.endTime ? `${day} · ${h.startTime} – ${h.endTime}` : day;
}

export const sheetPlace = (h: Pick<PrintHeaderData, 'locationName' | 'locationAddress'>): string =>
  h.locationAddress ? `${h.locationName}، ${h.locationAddress}` : h.locationName;

/** One printed distribution card: the plaintext token exists only here, in memory, and is never stored. */
export interface TokenCardData { recipientId: string; householdId: string; ref: string | null; name: string; token: string }

/**
 * Joins what bulk issue returned ({recipientId, householdId, token}) to the recipient rows (names and family refs).
 * An item whose recipient is not in the loaded rows still prints, with an empty name, so no issued token is lost.
 */
export function tokenCards(items: { recipientId: string; householdId: string; token: string }[], recipients: { id: string; householdRef: string | null; name: string }[]): TokenCardData[] {
  const by = new Map(recipients.map((r) => [r.id, r]));
  return items.map((i) => ({ recipientId: i.recipientId, householdId: i.householdId, ref: by.get(i.recipientId)?.householdRef ?? null, name: by.get(i.recipientId)?.name ?? '', token: i.token }));
}

export type IssueOutcome = { kind: 'cards'; items: { recipientId: string; householdId: string; token: string }[] } | { kind: 'shown_once' } | { kind: 'none' };

/** A replay of bulk issue returns no tokens and `tokensShownOnce`: the page says to issue again instead of printing nothing. */
export function issueOutcome(res: { items?: { recipientId: string; householdId: string; token: string }[]; tokensShownOnce?: boolean }): IssueOutcome {
  if (res.tokensShownOnce) return { kind: 'shown_once' };
  return res.items && res.items.length > 0 ? { kind: 'cards', items: res.items } : { kind: 'none' };
}

/** Cards on an A4 page: two columns, five rows of 85.6 x 54 mm. */
export const CARDS_PER_PAGE = 10;
export const CARD_MM = { width: 85.6, height: 54 } as const;
