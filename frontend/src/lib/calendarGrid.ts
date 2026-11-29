import type { CalendarEventUpdateInput, CalendarOccurrence } from '../api/calendar';
import { monthRange, shiftDate, shiftMonth, validDate } from './calendar';
import { weekBounds } from './calendarEvents';
import { toWholeSecondIso } from './timewheel';

export type CalendarView = 'day' | 'week' | 'month';

export function parseCalendarView(search: string, fallbackDate: string): { view: CalendarView; date: string } {
 const params = new URLSearchParams(search), view = params.get('view'), date = params.get('date');
 return { view: view === 'day' || view === 'month' ? view : 'week', date: validDate(date) ? date : fallbackDate };
}

export function viewRangeBounds(view: CalendarView, anchorDate: string, offset?: string) {
 if (!validDate(anchorDate)) throw new RangeError('无效的日期');
 const midnight = (day: string) => toWholeSecondIso(day + 'T00:00:00' + (offset ?? ''));
 if (view === 'day') return { days: [anchorDate], fromUtc: midnight(anchorDate), toUtc: midnight(shiftDate(anchorDate, 1)), label: anchorDate };
 if (view === 'week') {
  const week = weekBounds(anchorDate, offset);
  return { ...week, label: `${week.monday} 至 ${week.sunday}` };
 }
 const month = anchorDate.slice(0, 7), [first, last] = monthRange(month);
 const start = weekBounds(first, offset).monday;
 const length = Math.max(35, Math.ceil(((Date.parse(last) - Date.parse(start)) / 86400000 + 1) / 7) * 7);
 const days = Array.from({ length }, (_, index) => shiftDate(start, index));
 return { month, days, fromUtc: midnight(start), toUtc: midnight(shiftDate(days[days.length - 1], 1)), label: `${month.slice(0, 4)} 年 ${Number(month.slice(5))} 月` };
}

export function shiftAnchor(view: CalendarView, anchorDate: string, delta: number): string {
 if (!validDate(anchorDate)) throw new RangeError('无效的日期');
 if (view !== 'month') return shiftDate(anchorDate, delta * (view === 'week' ? 7 : 1));
 const month = shiftMonth(anchorDate.slice(0, 7), delta), [, last] = monthRange(month);
 return month + '-' + String(Math.min(Number(anchorDate.slice(8)), Number(last.slice(8)))).padStart(2, '0');
}

export function occurrenceKey(item: Pick<CalendarOccurrence, 'event_id' | 'occurrence_date'>): string {
 return `${item.event_id}:${item.occurrence_date}`;
}

const zoneFormatters = new Map<string, Intl.DateTimeFormat>();
function zoneParts(timestamp: number, timeZone: string) {
 let formatter = zoneFormatters.get(timeZone);
 if (!formatter) {
  formatter = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
  zoneFormatters.set(timeZone, formatter);
 }
 const parts = formatter.formatToParts(timestamp);
 const value = (key: string) => parts.find(part => part.type === key)!.value;
 return { day: `${value('year')}-${value('month')}-${value('day')}`, min: Number(value('hour')) * 60 + Number(value('minute')), second: Number(value('second')) };
}

// Resolve wall time with Date-compatible DST behavior: earlier fold, forward through gaps.
function wallTime(day: string, minutes: number, offset?: string, timeZone?: string): number {
 const actualDay = shiftDate(day, Math.floor(minutes / 1440)), minute = minutes % 1440;
 const wall = `${actualDay}T${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(Math.floor(minute % 60)).padStart(2, '0')}:00`;
 if (offset !== undefined || !timeZone) return Date.parse(wall + (offset ?? ''));
 const desired = Date.parse(wall + 'Z');
 const wallStamp = (timestamp: number) => {
  const parts = zoneParts(timestamp, timeZone);
  return Date.parse(parts.day + 'T00:00:00Z') + parts.min * 60000 + parts.second * 1000;
 };
 const offsets = new Set([-48, -24, 0, 24, 48].map(hours => {
  const sample = desired + hours * 3600000;
  return wallStamp(sample) - sample;
 }));
 const candidates = [...offsets].map(zoneOffset => desired - zoneOffset);
 const exact = candidates.filter(candidate => wallStamp(candidate) === desired);
 if (exact.length) return Math.min(...exact);
 return candidates.filter(candidate => wallStamp(candidate) > desired).sort((a, b) => wallStamp(a) - wallStamp(b))[0] ?? Math.max(...candidates);
}

export function clipTimedOccurrenceToDay(item: CalendarOccurrence, day: string, timeZone?: string): { startMin: number; endMin: number; startsBeforeDay: boolean; endsAfterDay: boolean } | null {
 if (!validDate(day)) throw new RangeError('无效的日期');
 if (item.is_all_day || !item.start_at || !item.end_at || (item.display_from_date && day < item.display_from_date)) return null;
 const zone = timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
 const start = Math.max(Date.parse(item.start_at), item.display_from_at ? Date.parse(item.display_from_at) : -Infinity);
 const end = Date.parse(item.end_at), dayStart = wallTime(day, 0, undefined, zone), dayEnd = wallTime(day, 1440, undefined, zone);
 if (!(end > start) || end <= dayStart || start >= dayEnd) return null;
 const from = Math.max(start, dayStart), to = Math.min(end, dayEnd);
 const a = zoneParts(from, zone), b = zoneParts(to, zone);
 const startMin = a.min + a.second / 60;
 let endMin = to === dayEnd ? 1440 : b.min + b.second / 60;
 // A fall-back transition can put the end's wall clock before the start's.
 if (endMin <= startMin) endMin = Math.min(1440, startMin + (to - from) / 60000);
 return { startMin, endMin, startsBeforeDay: start < dayStart, endsAfterDay: end > dayEnd };
}

export function layoutDaySegments<T extends { key: string; startMin: number; endMin: number }>(segments: T[]): { item: T; colIndex: number; colCount: number }[] {
 const sorted = [...segments].sort((a, b) => a.startMin - b.startMin || b.endMin - a.endMin || a.key.localeCompare(b.key));
 const result: { item: T; colIndex: number; colCount: number }[] = [];
 let cluster: typeof result = [], columns: number[] = [], clusterEnd = -Infinity;
 const flush = () => { for (const entry of cluster) result.push({ ...entry, colCount: columns.length }); cluster = []; columns = []; };
 for (const item of sorted) {
  if (item.startMin >= clusterEnd) flush();
  let colIndex = columns.findIndex(end => end <= item.startMin);
  if (colIndex < 0) colIndex = columns.length;
  columns[colIndex] = item.endMin;
  cluster.push({ item, colIndex, colCount: 0 });
  clusterEnd = Math.max(cluster.length === 1 ? -Infinity : clusterEnd, item.endMin);
 }
 flush();
 return result;
}

export function snapMinutes(min: number, step = 15): number {
 if (!(step > 0) || !Number.isFinite(step) || !Number.isFinite(min)) throw new RangeError('无效的时间步长或分钟');
 return Math.max(0, Math.min(1440, Math.round(min / step) * step));
}

export function computeRescheduledRange({ targetDay, startMin, endMin, offset, timeZone }: { targetDay: string; startMin: number; endMin: number; offset?: string; timeZone?: string }) {
 if (!validDate(targetDay)) throw new RangeError('无效的日期');
 const start = Math.min(1425, snapMinutes(startMin)), end = Math.min(1440, Math.max(start + 15, snapMinutes(endMin)));
 const from = wallTime(targetDay, start, offset, timeZone);
 let to = wallTime(targetDay, end, offset, timeZone);
 if (to <= from) to = from + (end - start) * 60000;
 return { start_at: toWholeSecondIso(from), end_at: toWholeSecondIso(to) };
}

export function buildUpdatePayload({ item, scope, patch, recurrenceModified = false, recurrenceEndModified = true }: { item: CalendarOccurrence; scope?: 'single' | 'this_and_following'; patch: Omit<CalendarEventUpdateInput, 'scope' | 'occurrence_date'>; recurrenceModified?: boolean; recurrenceEndModified?: boolean }): CalendarEventUpdateInput {
 if (!item.is_recurring) return patch;
 const payload: CalendarEventUpdateInput = { ...patch, scope, occurrence_date: item.occurrence_date };
 if (scope === 'single' || (scope === 'this_and_following' && !recurrenceModified)) delete payload.recurrence;
 else if (scope === 'this_and_following' && !recurrenceEndModified && payload.recurrence && item.recurrence) {
  payload.recurrence = { freq: payload.recurrence.freq, interval: payload.recurrence.interval };
 }
 return payload;
}
