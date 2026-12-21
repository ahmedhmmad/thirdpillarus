import { normalizeDigits } from '../digits';

/** The unit kinds an address can name. A kind with a number is a unit ("flat 7"); without one it only says what the place is ("Al-Amal building"). */
export const UNIT_KINDS = ['building', 'flat', 'floor', 'tent', 'shelter', 'classroom', 'camp'] as const;
export type UnitKind = (typeof UNIT_KINDS)[number];

/** Each spelling, after normaliseText and the article drop, and the kind it stands for. */
const KEYWORDS: Record<string, UnitKind> = {
  building: 'building', bldg: 'building', bld: 'building', بنايه: 'building', عماره: 'building', مبني: 'building',
  flat: 'flat', apt: 'flat', apartment: 'flat', unit: 'flat', شقه: 'flat',
  floor: 'floor', fl: 'floor', ط: 'floor', طابق: 'floor',
  tent: 'tent', خيمه: 'tent',
  shelter: 'shelter',
  classroom: 'classroom', class: 'classroom', room: 'classroom', صف: 'classroom', فصل: 'classroom', غرفه: 'classroom',
  camp: 'camp', مخيم: 'camp',
};

/**
 * Lower case, Arabic letters folded (أإآ→ا, ة→ه, ى→ي), tatweel and diacritics removed, Arabic-Indic digits to 0-9. Spaces and
 * punctuation are kept: the unit words are read from the words before they are stripped.
 */
export function normaliseText(s: string): string {
  return normalizeDigits(s)
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي');
}

/** The words of a normalised text, with the article al / el / ال dropped. "B-12" stays one word ("b12"); "al-Amal" is two. */
function words(s: string): string[] {
  const out: string[] = [];
  for (const w of normaliseText(s).replace(/(?<=[\p{L}\d])-(?=\d)/gu, '').split(/[^\p{L}\p{N}]+/u)) {
    if (!w || w === 'al' || w === 'el' || w === 'ال') continue;
    out.push(w.startsWith('ال') && w.length > 3 ? w.slice(2) : w);
  }
  return out;
}

/** A governorate or area compared as one word: normalised, article dropped, no spaces or punctuation. */
export function placeKey(s: string | null | undefined): string {
  return words(s ?? '').join('');
}

export interface ParsedAddress {
  /** The words that are not unit words or unit numbers, joined: the building, shelter or camp name. */
  name: string;
  /** Unit numbers by kind ("floor" → "3"). */
  units: Partial<Record<UnitKind, string>>;
}

type Tok = { w: string; kind?: UnitKind; num?: string; ordinal?: boolean };

function token(w: string): Tok[] {
  if (KEYWORDS[w]) return [{ w, kind: KEYWORDS[w] }];
  const ord = /^(\d+)(st|nd|rd|th)$/.exec(w);
  if (ord) return [{ w, num: ord[1], ordinal: true }];
  // a unit word written onto its number: "ط3", "fl3", "apt7"
  const glued = /^(\D+?)(\d+)$/.exec(w);
  if (glued && KEYWORDS[glued[1]!]) return [{ w: glued[1]!, kind: KEYWORDS[glued[1]!] }, { w: glued[2]!, num: glued[2]! }];
  return [/\d/.test(w) ? { w, num: w } : { w }];
}

/**
 * Reads the unit words and their numbers BEFORE spaces and punctuation are stripped (a unit word takes the number after it, or a number
 * before it: "3rd floor"; an ordinal only goes with a floor), then joins what is left as the name.
 */
export function parseAddress(details: string | null | undefined): ParsedAddress {
  const ws = words(details ?? '');
  // مركز إيواء (a shelter) is two words
  const toks: Tok[] = [];
  for (let i = 0; i < ws.length; i++) {
    if (ws[i] === 'مركز' && ws[i + 1] === 'ايواء') {
      toks.push({ w: 'مركز ايواء', kind: 'shelter' });
      i++;
    } else toks.push(...token(ws[i]!));
  }
  const used = toks.map((t) => Boolean(t.kind));
  const units: ParsedAddress['units'] = {};
  toks.forEach((t, i) => {
    if (!t.kind || units[t.kind] !== undefined) return;
    const next = toks[i + 1];
    const prev = toks[i - 1];
    // "tent B 12": a single letter before the number belongs to it
    if (next && !next.kind && /^[a-z]$/.test(next.w) && toks[i + 2]?.num && !toks[i + 2]!.ordinal && !used[i + 1] && !used[i + 2]) {
      units[t.kind] = next.w + toks[i + 2]!.num;
      used[i + 1] = used[i + 2] = true;
    } else if (next?.num !== undefined && !used[i + 1] && (!next.ordinal || t.kind === 'floor')) {
      units[t.kind] = next.num;
      used[i + 1] = true;
    } else if (prev?.num !== undefined && !used[i - 1] && (!prev.ordinal || t.kind === 'floor')) {
      units[t.kind] = prev.num;
      used[i - 1] = true;
    }
  });
  return { name: toks.filter((_, i) => !used[i]).map((t) => t.w).join(''), units };
}
