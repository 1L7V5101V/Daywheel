import type { CalendarOccurrence } from '../api/calendar';
import { shiftDate, validDate } from './calendar';
import { localDate, toWholeSecondIso } from './timewheel';

// Date arithmetic uses UTC; boundaries use device local time, including DST.
// An explicit offset such as +08:00 makes fixed-offset callers deterministic.
export function weekBounds(anchorDate: string, offset?: string) {
 if (!validDate(anchorDate)) throw new RangeError('无效的日期');
 const monday = shiftDate(anchorDate, -(new Date(anchorDate + 'T12:00:00Z').getUTCDay() + 6) % 7);
 const days = Array.from({ length: 7 }, (_, i) => shiftDate(monday, i));
 const midnight = (day: string) => toWholeSecondIso(day + 'T00:00:00' + (offset ?? ''));
 return { monday, sunday: days[6], days, fromUtc: midnight(monday), toUtc: midnight(shiftDate(monday, 7)) };
}
function dateInZone(timestamp: number, formatter?: Intl.DateTimeFormat): string {
 if (!formatter) return localDate(new Date(timestamp));
 const parts = formatter.formatToParts(timestamp);
 const get = (key: string) => parts.find(part => part.type === key)!.value;
 return `${get('year')}-${get('month')}-${get('day')}`;
}
export function groupOccurrencesByDay(occurrences: CalendarOccurrence[], days: string[], timeZone?: string): Record<string, CalendarOccurrence[]> {
 const groups = Object.fromEntries(days.map(day => [day, [] as CalendarOccurrence[]]));
 const formatter = timeZone === undefined ? undefined : new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
 for (const item of occurrences) {
  let first: string, last: string;
  if (item.is_all_day) {
   if (!item.start_date || !item.end_date) continue;
   first = item.display_from_date && item.display_from_date > item.start_date ? item.display_from_date : item.start_date;
   last = item.end_date;
  } else {
   if (!item.start_at || !item.end_at) continue;
   const start = Math.max(Date.parse(item.start_at), item.display_from_at ? Date.parse(item.display_from_at) : -Infinity);
   const end = Date.parse(item.end_at);
   if (!(end > start)) continue;
   first = dateInZone(start, formatter); last = dateInZone(end - 1, formatter);
   if (item.display_from_date && item.display_from_date > first) first = item.display_from_date;
  }
  for (const day of days) if (day >= first && day <= last) groups[day].push(item);
 }
 for (const items of Object.values(groups)) items.sort((a, b) => Number(b.is_all_day) - Number(a.is_all_day) || (a.start_at ?? a.start_date ?? '').localeCompare(b.start_at ?? b.start_date ?? '') || a.id.localeCompare(b.id));
 return groups;
}
