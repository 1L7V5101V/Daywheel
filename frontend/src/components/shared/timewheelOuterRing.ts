import type { CalendarOccurrence } from '../../api/calendar';
import { validDate } from '../../lib/calendar';
import { clipTimedOccurrenceToDay, occurrenceKey } from '../../lib/calendarGrid';

export interface OuterRingArc {
 key: string;
 occurrence: CalendarOccurrence;
 isAllDay: boolean;
 startMin: number;
 endMin: number;
 trackIndex: number;
 trackCount: number;
 rInner: number;
 rOuter: number;
}

function visibleOnDay(item: CalendarOccurrence, day: string, timeZone?: string) {
 if (item.display_from_date && day < item.display_from_date) return null;
 if (item.is_all_day) {
  return item.start_date && item.end_date && item.start_date <= day && day <= item.end_date
   ? { startMin: 0, endMin: 1440 } : null;
 }
 return clipTimedOccurrenceToDay(item, day, timeZone);
}

export function layoutOuterRingTracks(
 occurrences: readonly CalendarOccurrence[], day: string, timeZone?: string,
 ring: { innerR?: number; outerR?: number; gap?: number } = {},
): { tracks: OuterRingArc[]; totalTracks: number } {
 if (!validDate(day)) throw new RangeError('无效的日期');
 const { innerR = 144, outerR = 176, gap = 2 } = ring;
 if (!(innerR > 0 && outerR > innerR && gap >= 0) || ![innerR, outerR, gap].every(Number.isFinite)) throw new RangeError('无效的圆环尺寸');
 const visible = occurrences.flatMap(occurrence => {
  const clip = visibleOnDay(occurrence, day, timeZone);
  return clip ? [{ key: occurrenceKey(occurrence), occurrence, isAllDay: occurrence.is_all_day, startMin: clip.startMin, endMin: clip.endMin }] : [];
 });
 const allDay = visible.filter(item => item.isAllDay).sort((a, b) => a.key.localeCompare(b.key));
 const timed = visible.filter(item => !item.isAllDay).sort((a, b) => a.startMin - b.startMin || b.endMin - a.endMin || a.key.localeCompare(b.key));
 const ends: number[] = [];
 const assigned = timed.map(item => {
  let trackIndex = ends.findIndex(end => end <= item.startMin);
  if (trackIndex < 0) trackIndex = ends.length;
  ends[trackIndex] = item.endMin;
  return { ...item, trackIndex };
 });
 const totalTracks = ends.length + allDay.length;
 if (!totalTracks) return { tracks: [], totalTracks: 0 };
 // Keep every band positive even on a very crowded day by reducing the gap.
 const spacing = Math.min(gap, (outerR - innerR) / (totalTracks * 2));
 const width = (outerR - innerR - spacing * (totalTracks - 1)) / totalTracks;
 const tracks = [...assigned, ...allDay.map((item, i) => ({ ...item, trackIndex: ends.length + i }))].map(item => {
  const rInner = innerR + item.trackIndex * (width + spacing);
  return { ...item, trackCount: totalTracks, rInner, rOuter: Math.min(outerR, rInner + width) };
 });
 return { tracks, totalTracks };
}

export function ringArcPath(cx: number, cy: number, rInner: number, rOuter: number, startAngle: number, endAngle: number): string {
 const point = (a: number, r: number) => `${cx + Math.sin(a) * r} ${cy - Math.cos(a) * r}`;
 if (endAngle - startAngle >= Math.PI * 2 - 1e-5) {
  const half = startAngle + Math.PI;
  return `M${point(startAngle, rOuter)} A${rOuter} ${rOuter} 0 0 1 ${point(half, rOuter)} A${rOuter} ${rOuter} 0 0 1 ${point(startAngle, rOuter)} Z M${point(startAngle, rInner)} A${rInner} ${rInner} 0 0 0 ${point(half, rInner)} A${rInner} ${rInner} 0 0 0 ${point(startAngle, rInner)} Z`;
 }
 const large = endAngle - startAngle > Math.PI ? 1 : 0;
 return `M${point(startAngle, rOuter)} A${rOuter} ${rOuter} 0 ${large} 1 ${point(endAngle, rOuter)} L${point(endAngle, rInner)} A${rInner} ${rInner} 0 ${large} 0 ${point(startAngle, rInner)} Z`;
}

export function upcomingAndTodayEvents(occurrences: readonly CalendarOccurrence[], day: string, nowMs: number, timeZone?: string) {
 const todayList = occurrences.filter(item => visibleOnDay(item, day, timeZone)).sort((a, b) =>
  Number(b.is_all_day) - Number(a.is_all_day) || (Date.parse(a.start_at ?? '') - Date.parse(b.start_at ?? '') || occurrenceKey(a).localeCompare(occurrenceKey(b))));
 const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(nowMs);
 const part = (type: string) => parts.find(item => item.type === type)!.value;
 const today = `${part('year')}-${part('month')}-${part('day')}`;
 type Highlight = { occurrence: CalendarOccurrence; mode: 'upcoming' | 'in_progress'; minutes: number };
 let highlight: Highlight | null = null;
 if (day === today) {
  const timed = todayList.filter(item => !item.is_all_day && item.start_at && item.end_at);
  const upcoming = timed.find(item => Date.parse(item.start_at!) > nowMs);
  const active = timed.find(item => Date.parse(item.start_at!) <= nowMs && nowMs < Date.parse(item.end_at!));
  const occurrence = upcoming ?? active;
  if (occurrence) highlight = {
   occurrence, mode: upcoming ? 'upcoming' : 'in_progress',
   minutes: Math.max(1, Math.ceil((Date.parse(upcoming ? occurrence.start_at! : occurrence.end_at!) - nowMs) / 60000)),
  };
 }
 return { todayList, highlight };
}
