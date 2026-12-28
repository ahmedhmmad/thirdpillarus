import { childrenNotYounger, IMPORT_FIELDS, MAX_IMPORT_ROWS, normalizeDigits, normalizePhone, type ImportField, type ImportMapping } from '@bms/shared';
import { canonicalIdNumber } from '../../platform/id-number';

/** A problem with the file as a whole (not one row): the upload is refused with `code`. */
export class ImportFileError extends Error {
  constructor(readonly code: string, readonly detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
  }
}

export type ImportRole = 'head' | 'spouse' | 'child' | 'other_child' | 'parent' | 'sibling' | 'other_adult';
export type ImportHouseholdStatus = 'current' | 'applicant';

/** What import_rows.raw holds. There is deliberately no ID number here. */
export interface ParsedFields {
  householdKey: string;
  isHead: boolean;
  nameAr: string | null;
  nameEn: string | null;
  dob: string | null;
  gender: 'female' | 'male' | null;
  phone: string | null;
  relation: ImportRole | null;
  programCodes: string[];
  status: ImportHouseholdStatus | null;
  /** The evidence date of the person's messaging consent (YYYY-MM-DD), or null: no column, an empty cell or an explicit no records nothing. */
  messagingConsent: string | null;
}

export interface ParsedRow {
  /** Spreadsheet row number: the header is row 1, the first data row is 2. */
  row: number;
  fields: ParsedFields;
  /** The canonical ID number (digits and letters, uppercase). Transient: the service seals it and never stores it. */
  idNumber: string | null;
  /** Codes such as `dob_invalid`; household-level problems (`head_missing`) sit on the row they are about. */
  errors: string[];
}

/** RFC 4180 records (a blank line is a record of one empty field). Quoted fields may hold the delimiter, quotes ("") and line breaks. */
export function parseCsv(text: string, delimiter: string): string[][] {
  const out: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let started = false; // anything seen on this record
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
      continue;
    }
    if (c === '"' && field === '') {
      quoted = true;
      started = true;
    } else if (c === delimiter) {
      row.push(field);
      field = '';
      started = true;
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); // a blank line is an empty record, so row numbers stay the spreadsheet's
      out.push(row);
      row = [];
      field = '';
      started = false;
    } else {
      field += c;
      started = true;
    }
  }
  if (quoted) throw new ImportFileError('bad_csv', 'unterminated quote');
  if (started || field !== '') {
    row.push(field);
    out.push(row);
  }
  return out;
}

/** The delimiter of the first line (outside quotes): a comma, a semicolon (Excel in many locales) or a tab. */
function detectDelimiter(text: string): string {
  const counts: Record<string, number> = { ',': 0, ';': 0, '\t': 0 };
  let quoted = false;
  for (const c of text) {
    if (c === '"') quoted = !quoted;
    else if (!quoted && (c === '\n' || c === '\r')) break;
    else if (!quoted && c in counts) counts[c]!++;
  }
  const best = Object.entries(counts).sort((a, b) => b[1] - a[1])[0]!;
  return best[1] > 0 ? best[0] : ',';
}

const TRUE_WORDS = new Set(['1', 'true', 'yes', 'y', 'x', 'head', 'نعم', 'ن', 'صح', 'رب الاسرة', 'رب الأسرة']);
const FALSE_WORDS = new Set(['0', 'false', 'no', 'n', 'لا', 'خطا', 'خطأ']);
const GENDERS: Record<string, 'female' | 'male'> = { female: 'female', f: 'female', woman: 'female', انثى: 'female', أنثى: 'female', انثي: 'female', male: 'male', m: 'male', man: 'male', ذكر: 'male' };
const ROLES: Record<string, ImportRole> = {
  head: 'head', 'رب الاسرة': 'head', 'رب الأسرة': 'head',
  spouse: 'spouse', wife: 'spouse', husband: 'spouse', زوج: 'spouse', زوجة: 'spouse', زوجه: 'spouse',
  child: 'child', son: 'child', daughter: 'child', ابن: 'child', ابنة: 'child', ابنه: 'child', ولد: 'child', بنت: 'child',
  other_child: 'other_child', 'other child': 'other_child',
  parent: 'parent', father: 'parent', mother: 'parent', اب: 'parent', أب: 'parent', ام: 'parent', أم: 'parent',
  sibling: 'sibling', brother: 'sibling', sister: 'sibling', اخ: 'sibling', أخ: 'sibling', اخت: 'sibling', أخت: 'sibling',
  other_adult: 'other_adult', 'other adult': 'other_adult', other: 'other_adult',
};
const STATUSES: Record<string, ImportHouseholdStatus> = { current: 'current', applicant: 'applicant', حالي: 'current', حاليه: 'current', حالية: 'current', متقدم: 'applicant', 'مقدم طلب': 'applicant' };

const clean = (s: string | undefined): string => normalizeDigits((s ?? '').normalize('NFC')).trim();

/** `YYYY-MM-DD` or `DD/MM/YYYY` (Arabic-Indic digits already converted); a real calendar date between 1900 and today. */
export function parseImportDate(raw: string, today: Date = new Date()): string | null {
  const s = normalizeDigits(raw).trim();
  let y: number, m: number, d: number;
  let g = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (g) [y, m, d] = [Number(g[1]), Number(g[2]), Number(g[3])] as [number, number, number];
  else if ((g = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s))) [d, m, y] = [Number(g[1]), Number(g[2]), Number(g[3])] as [number, number, number];
  else return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  if (y < 1900 || dt.getTime() > today.getTime()) return null;
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

const lookup = <T>(table: Record<string, T>, raw: string): T | undefined => table[raw.trim().toLowerCase().replace(/\s+/g, ' ')];

/**
 * Reads a CSV (UTF-8, with or without a BOM; comma, semicolon or tab separated) into rows, with every field normalized and every problem
 * listed on its row. Pure. Throws ImportFileError for a problem with the file itself (no data, too many rows, a mapped column that is not there).
 * `phoneCode` (the country's, e.g. +970) completes phone numbers written in national format.
 */
export function parseImport(csv: Buffer, mapping: ImportMapping, opts: { phoneCode?: string; today?: Date } = {}): ParsedRow[] {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(csv);
  } catch {
    throw new ImportFileError('not_utf8');
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const records = parseCsv(text, detectDelimiter(text));
  const isBlank = (rec: string[]) => rec.every((c) => c.trim() === '');
  const dataRows = records.slice(1).filter((rec) => !isBlank(rec)).length;
  if (records.length < 1 || dataRows < 1) throw new ImportFileError('empty_file');
  if (dataRows > MAX_IMPORT_ROWS) throw new ImportFileError('too_many_rows', String(MAX_IMPORT_ROWS));

  const header = records[0]!.map((h) => h.replace(/^\uFEFF/, '').trim().toLowerCase());
  const index = new Map<ImportField, number>();
  for (const f of IMPORT_FIELDS) {
    const col = mapping.columns[f];
    if (col === undefined) continue;
    const at = header.indexOf(col.trim().toLowerCase());
    if (at < 0) throw new ImportFileError('mapping_column_missing', col);
    index.set(f, at);
  }
  if (!index.has('nameAr') && !index.has('nameEn')) throw new ImportFileError('mapping_name_required');
  if (index.has('householdKey') && !index.has('isHead') && !index.has('relation')) throw new ImportFileError('mapping_head_required');

  const rows: ParsedRow[] = records.slice(1).flatMap((rec, i): ParsedRow[] => {
    if (isBlank(rec)) return []; // a blank line keeps its place in the numbering but is not a row
    const cell = (f: ImportField): string => (index.has(f) ? clean(rec[index.get(f)!]) : '');
    const row = i + 2;
    const errors: string[] = [];

    const nameAr = cell('nameAr') || null;
    const nameEn = cell('nameEn') || null;
    if (!nameAr && !nameEn) errors.push('name_required');

    const dobRaw = cell('dob');
    let dob: string | null = null;
    if (dobRaw === '') errors.push('dob_required');
    else if ((dob = parseImportDate(dobRaw, opts.today)) === null) errors.push('dob_invalid');

    const genderRaw = cell('gender');
    let gender: ParsedFields['gender'] = null;
    if (genderRaw !== '') {
      gender = lookup(GENDERS, genderRaw) ?? null;
      if (!gender) errors.push('gender_invalid');
    }

    const phoneRaw = cell('phone');
    let phone: string | null = null;
    if (phoneRaw !== '') {
      phone = normalizePhone(phoneRaw, opts.phoneCode);
      if (!phone) errors.push('phone_invalid');
    }

    let idNumber: string | null = null;
    const idRaw = index.has('idNumber') ? (rec[index.get('idNumber')!] ?? '').trim() : '';
    if (idRaw !== '') {
      try {
        idNumber = canonicalIdNumber(idRaw);
      } catch {
        errors.push('id_invalid');
      }
    }

    const relRaw = cell('relation');
    let relation: ImportRole | null = null;
    if (relRaw !== '') {
      relation = lookup(ROLES, relRaw) ?? null;
      if (!relation) errors.push('relation_invalid');
    }

    const statusRaw = cell('status');
    let status: ImportHouseholdStatus | null = null;
    if (statusRaw !== '') {
      status = lookup(STATUSES, statusRaw) ?? null;
      if (!status) errors.push('status_invalid');
    }

    // Messaging consent: a date is the day the person agreed (evidence), never assumed; a yes with no date, or a date with no phone, is an error.
    const consentRaw = cell('messagingConsent');
    let messagingConsent: string | null = null;
    if (consentRaw !== '' && !FALSE_WORDS.has(consentRaw.toLowerCase())) {
      messagingConsent = parseImportDate(consentRaw, opts.today);
      if (messagingConsent === null) errors.push(TRUE_WORDS.has(consentRaw.toLowerCase()) ? 'consent_date_required' : 'consent_date_invalid');
      else if (!phone) errors.push('consent_phone_required');
    }

    // Without a household column every row is a one-person household and its own head.
    const key = index.has('householdKey') ? cell('householdKey') : `row-${row}`;
    if (index.has('householdKey') && key === '') errors.push('household_key_required');
    let isHead = !index.has('householdKey');
    const headRaw = cell('isHead');
    if (headRaw !== '') {
      const w = headRaw.toLowerCase();
      if (TRUE_WORDS.has(w)) isHead = true;
      else if (!FALSE_WORDS.has(w)) errors.push('is_head_invalid');
    }
    if (relation === 'head') isHead = true;

    const programCodes = [...new Set(cell('programCodes').split(/[,;|،]/).map((c) => c.trim()).filter(Boolean))];
    return [{ row, fields: { householdKey: key, isHead, nameAr, nameEn, dob, gender, phone, relation: isHead ? null : relation, programCodes, status, messagingConsent }, idNumber, errors }];
  });

  // household-level checks: exactly one head, children younger than the parents, one status
  const groups = new Map<string, ParsedRow[]>();
  for (const r of rows) {
    if (r.fields.householdKey === '') continue;
    const g = groups.get(r.fields.householdKey) ?? [];
    g.push(r);
    groups.set(r.fields.householdKey, g);
  }
  for (const g of groups.values()) {
    const heads = g.filter((r) => r.fields.isHead);
    if (heads.length === 0) g[0]!.errors.push('head_missing');
    for (const extra of heads.slice(1)) extra.errors.push('head_duplicate');
    const people = g.map((r) => ({ roleInHousehold: r === heads[0] ? 'head' : r.fields.relation ?? '', dob: r.fields.dob }));
    for (const i of childrenNotYounger(null, people)) g[i]!.errors.push('child_not_younger');
    const first = g.find((r) => r.fields.status !== null)?.fields.status;
    for (const r of g) if (r.fields.status !== null && r.fields.status !== first) r.errors.push('status_conflict');
  }
  return rows;
}
