const HM = /^([01]\d|2[0-3]):([0-5]\d)$/;

function minutesOf(hm: string): number {
  const m = HM.exec(hm);
  if (!m) throw new Error(`quiet hours time must be HH:MM, got ${hm}`);
  return Number(m[1]) * 60 + Number(m[2]);
}

const formatters = new Map<string, Intl.DateTimeFormat>();
function parts(at: number, timeZone: string): { y: number; mo: number; d: number; h: number; mi: number; s: number } {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
    formatters.set(timeZone, f);
  }
  const p = Object.fromEntries(f.formatToParts(new Date(at)).map((x) => [x.type, Number(x.value)]));
  return { y: p.year!, mo: p.month!, d: p.day!, h: p.hour!, mi: p.minute!, s: p.second! };
}

/** Milliseconds the zone is ahead of UTC at that instant. */
function offsetAt(at: number, timeZone: string): number {
  const p = parts(at, timeZone);
  return Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) - Math.floor(at / 1000) * 1000;
}

/** The instant at which the zone's wall clock reads y-mo-d h:mi (a time skipped by a clock change takes the later reading). */
function zonedInstant(y: number, mo: number, d: number, minutes: number, timeZone: string): number {
  const wall = Date.UTC(y, mo - 1, d, 0, minutes);
  let at = wall - offsetAt(wall, timeZone);
  at = wall - offsetAt(at, timeZone);
  return at;
}

/**
 * When the quiet window [start, end) next ends, in the zone's own clock; null when `now` is not inside it.
 * The window may cross midnight (22:00 to 07:00). Daylight-saving days are handled by the zone, not by adding hours.
 */
export function quietUntil(now: Date, timeZone: string, start: string, end: string): Date | null {
  const s = minutesOf(start);
  const e = minutesOf(end);
  const p = parts(now.getTime(), timeZone);
  const cur = p.h * 60 + p.mi;
  const wraps = s > e;
  const inside = s === e ? false : wraps ? cur >= s || cur < e : cur >= s && cur < e;
  if (!inside) return null;
  // The end falls on today's date, unless the window wraps and we are before midnight: then tomorrow's.
  const addDays = wraps && cur >= s ? 1 : 0;
  const day = new Date(Date.UTC(p.y, p.mo - 1, p.d + addDays));
  return new Date(zonedInstant(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), e, timeZone));
}

/** The next instant, strictly after `now`, at which the zone's wall clock reads `hm` (HH:MM): "next morning 09:00". */
export function nextLocalTime(now: Date, timeZone: string, hm: string): Date {
  const minutes = minutesOf(hm);
  const p = parts(now.getTime(), timeZone);
  const today = zonedInstant(p.y, p.mo, p.d, minutes, timeZone);
  if (today > now.getTime()) return new Date(today);
  const next = new Date(Date.UTC(p.y, p.mo - 1, p.d + 1));
  return new Date(zonedInstant(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate(), minutes, timeZone));
}
