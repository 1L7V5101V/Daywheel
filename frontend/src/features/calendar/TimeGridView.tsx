import { useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { Repeat } from 'lucide-react';
import type { CalendarEventUpdateInput, CalendarOccurrence } from '../../api/calendar';
import { shiftDate } from '../../lib/calendar';
import { groupOccurrencesByDay } from '../../lib/calendarEvents';
import { clipTimedOccurrenceToDay, computeRescheduledRange, layoutDaySegments, occurrenceKey, snapMinutes } from '../../lib/calendarGrid';
import { localDate, toWholeSecondIso } from '../../lib/timewheel';
import CalendarEventChip, { eventStyle, eventTime } from './CalendarEventChip';
import type { EventPrefill } from './useCalendarEventEditor';

export const HOUR_HEIGHT = 56;
export const TOUCH_LONG_PRESS_MS = 350;
const TOUCH_CANCEL_PX = 8;
type RangePatch = Pick<CalendarEventUpdateInput, 'start_at' | 'end_at'>;
type Gesture = { kind: 'select' | 'move' | 'resize'; day: string; minute: number; x: number; y: number; moved: boolean; pointerId: number; touch: boolean; armed: boolean; timer?: ReturnType<typeof setTimeout>; item?: CalendarOccurrence; patch?: RangePatch; lastSlot?: { day: string; minute: number } };
type Selection = { day: string; start: number; end: number };
const minuteLabel = (min: number) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(Math.floor(min % 60)).padStart(2, '0')}`;
const selectionBounds = (a: number, b: number) => ({ start: Math.min(a, b), end: Math.min(1440, Math.max(Math.min(a, b) + 15, a, b)) });

export default function TimeGridView({ days, occurrences, disabled, canCreate, onCreate, onOpen, onReschedule, scrollPosition }: {
 days: string[]; occurrences: CalendarOccurrence[]; disabled: boolean; canCreate: boolean;
 onCreate: (prefill: EventPrefill) => void; onOpen: (item: CalendarOccurrence) => void;
 onReschedule: (item: CalendarOccurrence, patch: RangePatch) => void;
 scrollPosition?: { current: number | null };
}) {
 const scroll = useRef<HTMLDivElement>(null), grid = useRef<HTMLDivElement>(null), gesture = useRef<Gesture | null>(null);
 const [now, setNow] = useState(() => new Date());
 const [selection, setSelection] = useState<Selection | null>(null);
 const [preview, setPreview] = useState<{ key: string; patch: RangePatch } | null>(null);
 const [touchDragging, setTouchDragging] = useState(false);
 const today = localDate(now), todayVisible = days.includes(today);
 const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
 const timezoneLabel = useMemo(() => new Intl.DateTimeFormat('en', { timeZone, timeZoneName: 'shortOffset' }).formatToParts(now).find(part => part.type === 'timeZoneName')?.value, [now, timeZone]);
 useEffect(() => { const timer = window.setInterval(() => setNow(new Date()), 30000); return () => window.clearInterval(timer); }, []);
 useEffect(() => () => { if (gesture.current?.timer !== undefined) clearTimeout(gesture.current.timer); }, []);
 useEffect(() => {
  if (scroll.current) scroll.current.scrollTop = scrollPosition?.current ?? (todayVisible ? Math.max(0, new Date().getHours() - 2) : 7.5) * HOUR_HEIGHT;
  // Initial mount only; date navigation retains the user's scroll position.
 }, []);
 const layout = useMemo(() => {
  const visible = preview ? occurrences.map(item => preview.key === occurrenceKey(item) ? { ...item, ...preview.patch } : item) : occurrences;
  const groups = groupOccurrencesByDay(visible, days);
  return days.map(day => {
   const segments = groups[day].flatMap(item => {
    const clip = clipTimedOccurrenceToDay(item, day);
    return clip ? [{ ...clip, key: occurrenceKey(item), occurrence: item, time: eventTime(item) }] : [];
   });
   return { day, allDay: groups[day].filter(item => item.is_all_day), timed: layoutDaySegments(segments) };
  });
 }, [days, occurrences, preview, timeZone]);
 function position(event: PointerEvent, fallbackDay: string) {
  const columns = [...(grid.current?.querySelectorAll<HTMLElement>('.calendar-time-column') ?? [])];
  const column = columns.find(column => { const rect = column.getBoundingClientRect(); return event.clientX >= rect.left && event.clientX < rect.right; }) ?? columns.find(column => column.dataset.day === fallbackDay)!;
  return { day: column.dataset.day!, minute: Math.max(0, Math.min(1440, (event.clientY - column.getBoundingClientRect().top) / HOUR_HEIGHT * 60)) };
 }
 function clearGesture() {
  if (gesture.current?.timer !== undefined) clearTimeout(gesture.current.timer);
  gesture.current = null;
  setTouchDragging(false);
 }
 function begin(event: PointerEvent, day: string, item?: CalendarOccurrence, resize = false) {
  if (disabled || event.button !== 0 || (item ? item.read_only : !canCreate)) return;
  const isTouch = event.pointerType === 'touch' && !resize;
  if (gesture.current?.timer !== undefined) clearTimeout(gesture.current.timer);
  const point = position(event, day);
  const next: Gesture = { kind: item ? resize ? 'resize' : 'move' : 'select', day, minute: point.minute, x: event.clientX, y: event.clientY, moved: false, pointerId: event.pointerId, touch: isTouch, armed: !isTouch, item };
  if (!isTouch) {
   event.preventDefault(); event.stopPropagation();
   gesture.current = next;
   grid.current?.setPointerCapture(event.pointerId);
   return;
  }
  if (item) event.stopPropagation();
  next.timer = setTimeout(() => {
   const current = gesture.current;
   if (!current || current.pointerId !== next.pointerId || current.armed) return;
   current.armed = true;
   current.timer = undefined;
   setTouchDragging(true);
   try { grid.current?.setPointerCapture(next.pointerId); } catch {}
   if (current.kind === 'select') {
    const start = Math.min(1425, snapMinutes(current.minute));
    setSelection({ day: current.day, ...selectionBounds(start, start) });
   }
  }, TOUCH_LONG_PRESS_MS);
  gesture.current = next;
 }
 function createSelection(day: string, start: number, end: number) {
  onCreate({ is_all_day: false, ...computeRescheduledRange({ targetDay: day, startMin: start, endMin: end }) });
 }
 function move(event: PointerEvent) {
  const active = gesture.current;
  if (!active || active.pointerId !== event.pointerId) return;
  if (active.touch && !active.armed) {
   if (Math.hypot(event.clientX - active.x, event.clientY - active.y) > TOUCH_CANCEL_PX) clearGesture();
   return;
  }
  if (Math.hypot(event.clientX - active.x, event.clientY - active.y) > 4) active.moved = true;
  if (!active.moved) return;
  const point = position(event, active.day);
  const slotDay = active.kind === 'select' ? active.day : point.day;
  const minute = snapMinutes(point.minute);
  if (active.lastSlot?.day === slotDay && active.lastSlot.minute === minute) return;
  active.lastSlot = { day: slotDay, minute };
  if (active.kind === 'select') {
   setSelection({ day: active.day, ...selectionBounds(Math.min(1425, snapMinutes(active.minute)), minute) }); return;
  }
  const item = active.item!;
  if (!item.start_at || !item.end_at) return;
  if (active.kind === 'move') {
   const original = new Date(item.start_at), originalDay = localDate(original);
   const dayDelta = Math.round((Date.parse(point.day) - Date.parse(active.day)) / 86400000);
   const total = original.getHours() * 60 + original.getMinutes() + dayDelta * 1440 + minute - snapMinutes(active.minute);
   const day = shiftDate(originalDay, Math.floor(total / 1440)), startMin = ((total % 1440) + 1440) % 1440;
   const start = computeRescheduledRange({ targetDay: day, startMin, endMin: startMin + 15 }).start_at;
   active.patch = { start_at: start, end_at: toWholeSecondIso(Date.parse(start) + Date.parse(item.end_at) - Date.parse(item.start_at)) };
  } else {
   const range = computeRescheduledRange({ targetDay: minute === 0 ? shiftDate(point.day, -1) : point.day, startMin: Math.max(0, minute - 15), endMin: minute === 0 ? 1440 : minute });
   active.patch = { start_at: item.start_at, end_at: toWholeSecondIso(Math.max(Date.parse(item.start_at) + 15 * 60000, Date.parse(range.end_at))) };
  }
  setPreview({ key: occurrenceKey(item), patch: active.patch });
 }
 function finish(event: PointerEvent, cancelled = false) {
  const active = gesture.current;
  if (!active || active.pointerId !== event.pointerId) return;
  clearGesture();
  if (grid.current?.hasPointerCapture(event.pointerId)) grid.current.releasePointerCapture(event.pointerId);
  setSelection(null); setPreview(null);
  if (cancelled) return;
  if (active.kind === 'select') {
   if (active.moved) {
    const point = position(event, active.day), a = Math.min(1425, snapMinutes(active.minute)), b = snapMinutes(point.minute);
    const bounds = selectionBounds(a, b); createSelection(active.day, bounds.start, bounds.end);
   } else {
    const start = Math.min(1410, snapMinutes(active.minute, 30)); createSelection(active.day, start, Math.min(1440, start + 60));
   }
  } else if (active.moved && active.patch) {
   if (active.patch.start_at !== active.item!.start_at || active.patch.end_at !== active.item!.end_at) onReschedule(active.item!, active.patch);
  } else if (!active.moved) onOpen(active.item!);
 }
 // The 48 keyboard targets per day stay fixed while the drag preview moves.
 const slots = useMemo(() => days.map(day => (
  <div className="calendar-slot-buttons">{Array.from({ length: 48 }, (_, index) => <button type="button" key={index} tabIndex={index === 18 ? 0 : -1}
   disabled={disabled || !canCreate} className="calendar-slot" style={{ top: index * HOUR_HEIGHT / 2 }} aria-label={`${day} ${minuteLabel(index * 30)} 新建日程`}
   onClick={event => { if (event.detail === 0 && !disabled && canCreate) createSelection(day, index * 30, Math.min(1440, index * 30 + 60)); }} onKeyDown={event => {
    const direction = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
    if (direction) { event.preventDefault(); const buttons = event.currentTarget.parentElement!.querySelectorAll<HTMLButtonElement>('button'); buttons[Math.max(0, Math.min(47, index + direction))].focus(); }
   }}/>)}</div>
 )), [days, disabled, canCreate, onCreate]);
 return <div className={`calendar-grid-scroll${days.length === 1 ? ' is-day-view' : ''}`} ref={scroll} onScroll={event => { if (scrollPosition) scrollPosition.current = event.currentTarget.scrollTop; }}>
  <div className={touchDragging ? 'calendar-time-grid is-touch-dragging' : 'calendar-time-grid'} style={{ '--day-count': days.length } as CSSProperties} ref={grid}
   onPointerMove={move} onPointerUp={event => finish(event)} onPointerCancel={event => finish(event, true)}
   onLostPointerCapture={event => { if (gesture.current) finish(event, true); }}
   onKeyDown={event => { if (event.key === 'Escape') { clearGesture(); setSelection(null); setPreview(null); } }}>
   <div className="calendar-time-head"><div className="calendar-hour-corner" title={timeZone}>{timezoneLabel}</div>{days.map(day => <div key={day} className={`calendar-column-heading${day === today ? ' is-today' : ''}`}>
    <span>周{'日一二三四五六'[new Date(day + 'T12:00:00Z').getUTCDay()]}</span><time dateTime={day} className="calendar-date-number" aria-current={day === today ? 'date' : undefined}>{Number(day.slice(8))}</time><small>{day.slice(5, 7)} 月</small>
   </div>)}</div>
   <div className="calendar-all-day"><span className="calendar-hour-corner">全天</span>{layout.map(({ day, allDay }) => <div className={`calendar-all-day-cell${day === today ? ' is-today' : ''}`} key={day}>
    <button className="calendar-all-day-blank" aria-label={`在 ${day} 新建全天日程`} disabled={disabled || !canCreate} onClick={() => onCreate({ is_all_day: true, start_date: day, end_date: day })}/>
    {allDay.map(item => <CalendarEventChip key={occurrenceKey(item)} item={item} onOpen={onOpen} disabled={disabled}/>)}
   </div>)}</div>
   <div className="calendar-time-body"><div className="calendar-hour-column" aria-hidden="true">{Array.from({ length: 24 }, (_, hour) => <time key={hour} style={{ top: hour * HOUR_HEIGHT }}>{String(hour).padStart(2, '0')}:00</time>)}<time className="calendar-end-tick">24:00</time></div>
    {layout.map(({ day, timed }, dayIndex) => {
     return <div key={day} data-day={day} className={`calendar-time-column${day === today ? ' is-today' : ''}`} onPointerDown={event => begin(event, day)}>
      {slots[dayIndex]}
      {timed.map(({ item: segment, colIndex, colCount }) => {
       const item = segment.occurrence;
       return <div key={segment.key} className={`calendar-timed-event${item.read_only ? ' is-read-only' : ''}`} style={{ ...eventStyle(item.color), top: segment.startMin / 60 * HOUR_HEIGHT, height: Math.max(14, (segment.endMin - segment.startMin) / 60 * HOUR_HEIGHT), left: `calc(${colIndex / colCount * 100}% + 3px)`, width: `calc(${100 / colCount}% - 6px)` }}>
        <button type="button" disabled={disabled} className="calendar-event-body" onPointerDown={event => { if (item.read_only) event.stopPropagation(); else begin(event, day, item); }}
         onClick={event => { event.stopPropagation(); if (event.detail === 0 || item.read_only) onOpen(item); }}
         aria-label={`${item.title}，${segment.time}${item.read_only ? '，只读' : '，点击编辑或拖动改期'}`}>
         <strong>{segment.startsBeforeDay && <span aria-label="从前一天延续">‹ </span>}{item.title}{segment.endsAfterDay && <span aria-label="延续到下一天"> ›</span>}</strong>
         <span className="font-mono-time">{segment.time}</span><span className="calendar-event-meta">{item.is_recurring && <Repeat size={12} aria-label="重复日程"/>}{item.read_only && <small>只读</small>}</span>
        </button>
        {!item.read_only && !segment.endsAfterDay && <button type="button" className="calendar-resize" tabIndex={-1} disabled={disabled} aria-label={`拖动调整 ${item.title} 的结束时间`} onPointerDown={event => begin(event, day, item, true)} onClick={event => event.stopPropagation()}/>}
       </div>;
      })}
      {selection?.day === day && <div className="calendar-selection" style={{ top: selection.start / 60 * HOUR_HEIGHT, height: (selection.end - selection.start) / 60 * HOUR_HEIGHT }}>{minuteLabel(selection.start)}–{minuteLabel(selection.end)}</div>}
      {day === today && <div className="calendar-now" style={{ top: (now.getHours() + now.getMinutes() / 60) * HOUR_HEIGHT }} aria-label={`当前时间 ${minuteLabel(now.getHours() * 60 + now.getMinutes())}`}><i/></div>}
     </div>;
    })}
   </div>
  </div>
 </div>;
}
