import { MAX_IMPORT_BYTES, type ImportField } from '@bms/shared';
import { ApiError } from '../../api/client';
import { bodyOf } from '../beneficiaries/errors';

export type Columns = Partial<Record<ImportField, string>>;

/** The header line only (a BOM is ignored; comma, semicolon or tab). Nothing below the first line is read. */
export function parseHeader(text: string): string[] {
  const s = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  let quoted = false;
  let line = '';
  for (const c of s) {
    if (c === '"') quoted = !quoted;
    else if (!quoted && (c === '\n' || c === '\r')) break;
    line += c;
  }
  const counts: Record<string, number> = { ',': 0, ';': 0, '\t': 0 };
  quoted = false;
  for (const c of line) {
    if (c === '"') quoted = !quoted;
    else if (!quoted && c in counts) counts[c]!++;
  }
  const delim = Object.entries(counts).sort((a, b) => b[1] - a[1])[0]![1] > 0 ? Object.entries(counts).sort((a, b) => b[1] - a[1])[0]![0] : ',';
  const out: string[] = [];
  let cur = '';
  quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quoted) {
      if (c === '"') {
        if (line[i + 1] === '"') { cur += '"'; i++; } else quoted = false;
      } else cur += c;
    } else if (c === '"' && cur === '') quoted = true;
    else if (c === delim) { out.push(cur.trim()); cur = ''; }
    else cur += c;
  }
  out.push(cur.trim());
  return out.filter((h) => h !== '');
}

/** Client-side check before any upload; the API refuses the same cases with 413 and 415. */
export function csvProblem(f: { name: string; type: string; size: number }): string | null {
  const okType = f.type === '' || /^(text\/csv|text\/plain|application\/csv|application\/vnd\.ms-excel)$/.test(f.type);
  if (!okType || !/\.(csv|txt)$/i.test(f.name)) return 'import.err.csv_required';
  if (f.size > MAX_IMPORT_BYTES) return 'import.err.file_too_large';
  if (f.size === 0) return 'import.err.empty_file';
  return null;
}

const ALIASES: Record<ImportField, string[]> = {
  householdKey: ['householdkey', 'household_key', 'household', 'family', 'family_id', 'household_id'],
  isHead: ['ishead', 'is_head', 'head'],
  nameAr: ['namear', 'name_ar', 'arabic_name', 'name (ar)', 'name ar'],
  nameEn: ['nameen', 'name_en', 'english_name', 'name (en)', 'name en', 'name'],
  dob: ['dob', 'date_of_birth', 'birth_date', 'birthdate', 'birth'],
  gender: ['gender', 'sex'],
  phone: ['phone', 'mobile', 'phone_number', 'tel'],
  idNumber: ['idnumber', 'id_number', 'national_id', 'id'],
  relation: ['relation', 'relationship', 'role'],
  programCodes: ['programcodes', 'program_codes', 'programs', 'program'],
  status: ['status'],
  messagingConsent: ['messagingconsent', 'messaging_consent', 'consent', 'consent_date', 'whatsapp_consent'],
};

/** A first guess by header name, never from row contents. */
export function guessMapping(headers: string[]): Columns {
  const out: Columns = {};
  for (const [field, names] of Object.entries(ALIASES) as Array<[ImportField, string[]]>) {
    const h = headers.find((x) => names.includes(x.trim().toLowerCase()));
    if (h) out[field] = h;
  }
  return out;
}

const KEY = (country: string) => `bms.import.mapping.${country}`;

/** What is remembered per country: the field-to-column-name mapping and nothing else (no file name, no rows, no ID values). */
export function saveMapping(country: string, columns: Columns): void {
  const clean = Object.fromEntries(Object.entries(columns).filter(([, v]) => v));
  try {
    localStorage.setItem(KEY(country), JSON.stringify(clean));
  } catch {
    /* storage full or blocked: the mapping is simply not remembered */
  }
}

export function loadMapping(country: string, headers: string[]): Columns {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY(country)) ?? '{}') as Record<string, unknown>;
    const out: Columns = {};
    for (const [f, h] of Object.entries(raw)) if (f in ALIASES && typeof h === 'string' && headers.includes(h)) out[f as ImportField] = h;
    return out;
  } catch {
    return {};
  }
}

/** The mapping the API takes, or null while neither name column is mapped. */
export function mappingBody(columns: Columns, includeDuplicates: boolean) {
  const clean = Object.fromEntries(Object.entries(columns).filter(([, v]) => v)) as Columns;
  if (!clean.nameAr && !clean.nameEn) return null;
  return { columns: clean, includeDuplicates };
}

const CODES = new Set(['file_too_large', 'csv_required', 'not_utf8', 'empty_file', 'too_many_rows', 'bad_csv', 'mapping_column_missing', 'mapping_name_required', 'mapping_head_required', 'already_committed', 'not_validated']);

export function importErrorKey(e: unknown): string {
  if (!(e instanceof ApiError)) return 'common.error';
  const code = bodyOf(e).error;
  if (typeof code === 'string' && CODES.has(code)) return `import.err.${code}`;
  if (e.status === 413) return 'import.err.file_too_large';
  if (e.status === 415) return 'import.err.csv_required';
  if (e.status === 403) return 'common.forbidden';
  if (e.status === 404) return 'import.err.not_found';
  return 'common.error';
}

const ROW = new Set(['name_required', 'dob_required', 'dob_invalid', 'gender_invalid', 'phone_invalid', 'id_invalid', 'relation_invalid', 'status_invalid', 'household_key_required', 'is_head_invalid', 'head_missing', 'head_duplicate', 'child_not_younger', 'status_conflict', 'consent_date_required', 'consent_date_invalid', 'consent_phone_required']);

/** A row problem code from the validate report. `program_unknown:<code>` carries the program code (not personal data). */
export function rowMessageKey(m: string): { key: string; code?: string } {
  if (m.startsWith('program_unknown:')) return { key: 'import.row.program_unknown', code: m.slice('program_unknown:'.length) };
  return { key: ROW.has(m) ? `import.row.${m}` : 'import.row.unknown' };
}
