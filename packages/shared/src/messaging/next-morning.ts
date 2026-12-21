/**
 * When a "next morning" message may go (call 3): a decision from 07:00 to 23:59 local goes at 09:00 the next day; one from 00:00 to
 * 06:59 at 09:00 the same day. Quiet hours still apply after this. Daylight saving is handled by the zone, not by adding hours.
 */
export function nextMorning(decidedAt: Date, timeZone: string): Date {
  const p = wall(decidedAt.getTime(), timeZone);
  const day = new Date(Date.UTC(p.y, p.mo - 1, p.d + (p.h >= 7 ? 1 : 0), 9, 0));
  // the wall-clock 09:00 minus the zone's offset at that moment (twice, so an offset change in between is followed)
  let at = day.getTime() - offset(day.getTime(), timeZone);
  at = day.getTime() - offset(at, timeZone);
  return new Date(at);
}

const formatters = new Map<string, Intl.DateTimeFormat>();
function wall(at: number, timeZone: string): { y: number; mo: number; d: number; h: number; mi: number; s: number } {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
    formatters.set(timeZone, f);
  }
  const p = Object.fromEntries(f.formatToParts(new Date(at)).map((x) => [x.type, Number(x.value)]));
  return { y: p.year!, mo: p.month!, d: p.day!, h: p.hour!, mi: p.minute!, s: p.second! };
}

function offset(at: number, timeZone: string): number {
  const p = wall(at, timeZone);
  return Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) - Math.floor(at / 1000) * 1000;
}
