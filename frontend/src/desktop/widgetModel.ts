import type { CalendarOccurrence } from '../api/calendar';
import type { TodoResponse } from '../api/todos';
import { upcomingAndTodayEvents } from '../components/shared/timewheelOuterRing';
import { sortTodos } from '../lib/todo';
import type { Records } from '../api/timewheel';
import { dayRange } from '../lib/timewheel';

export const OFFLINE_HISTORY_NOTICE = '当前离线，编辑或新增历史区间需要联网';
export function historyActionNotice(offline: boolean): string | null { return offline ? OFFLINE_HISTORY_NOTICE : null; }
export function desktopTodos(todos: readonly TodoResponse[]) {
 const sorted = sortTodos([...todos]);
 return [...sorted.filter(todo => !todo.completed_at), ...sorted.filter(todo => !!todo.completed_at).slice(0, 3)];
}
export function desktopNextEvent(occurrences: readonly CalendarOccurrence[], day: string, nowMs: number, timeZone?: string) {
 // The shared Web helper prefers future events. The widget also keeps active
 // events visible and includes the next day's first event near local midnight.
 const timed = occurrences.filter(item => !item.is_all_day && item.start_at && item.end_at && Date.parse(item.end_at) > nowMs && Date.parse(item.end_at) > Date.parse(item.start_at));
 const active = timed.filter(item => Date.parse(item.start_at!) <= nowMs);
 const { highlight } = upcomingAndTodayEvents(active.length ? active : timed, day, nowMs, timeZone);
 const candidate = highlight && (highlight.mode === 'in_progress' || Date.parse(highlight.occurrence.start_at!) - nowMs < 30 * 60_000) ? highlight : null;
 if (candidate) return candidate;
 const next = timed.filter(item => Date.parse(item.start_at!) > nowMs && Date.parse(item.start_at!) - nowMs < 30 * 60_000).sort((a, b) => Date.parse(a.start_at!) - Date.parse(b.start_at!))[0];
 return next ? { occurrence: next, mode: 'upcoming' as const, minutes: Math.max(1, Math.ceil((Date.parse(next.start_at!) - nowMs) / 60000)) } : null;
}
export function unrecordedMinutes(snapshot: Records, day: string, nowMs: number) {
 if (!snapshot.first_record_start_at) return null;
 const [start, end] = dayRange(day);
 let cursor = Math.max(start, Date.parse(snapshot.first_record_start_at)), total = 0;
 const until = Math.min(end, nowMs);
 for (const record of [...snapshot.records].filter(record => !record.deleted_at).sort((a, b) => Date.parse(a.start_at) - Date.parse(b.start_at))) {
  const from = Date.parse(record.start_at), to = Date.parse(record.end_at);
  if (to <= cursor) continue;
  if (from >= until) break;
  total += Math.max(0, from - cursor);
  cursor = Math.max(cursor, to);
 }
 return Math.floor((total + Math.max(0, until - cursor)) / 60_000);
}
