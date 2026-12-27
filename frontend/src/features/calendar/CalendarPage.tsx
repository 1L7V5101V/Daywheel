import Button from '../../components/shared/Button';
import { useMemo, useRef, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { calendarApi, calendarFailure } from '../../api/calendar';
import { queryClient } from '../../api/client';
import { LoadError } from '../../components/shared/Feedback';
import { localDate } from '../../lib/timewheel';
import { computeRescheduledRange, parseCalendarView, shiftAnchor, viewRangeBounds, type CalendarView } from '../../lib/calendarGrid';
import { useCalendarEventEditor, type EventPrefill } from './useCalendarEventEditor';
import TimeGridView from './TimeGridView';
import MonthGridView from './MonthGridView';
import MotionNav from '../../components/shared/MotionNav';
import { useContentMotion } from '../../components/shared/motion';
import { ChevronLeft, ChevronRight, Plus } from 'lucide-react';

function calendarPeriod(view: CalendarView, date: string, days: string[]): string {
 const formatMonth = (day: string) => `${day.slice(0, 4)}年${Number(day.slice(5, 7))}月`;
 if (view === 'day') return `${formatMonth(date)}${Number(date.slice(8))}日`;
 if (view === 'month') return formatMonth(date);
 const first = days[0], last = days[days.length - 1];
 if (first.slice(0, 7) === last.slice(0, 7)) return formatMonth(first);
 return `${formatMonth(first)} – ${first.slice(0, 4) === last.slice(0, 4) ? `${Number(last.slice(5, 7))}月` : formatMonth(last)}`;
}

export default function CalendarPage() {
 const [search, setSearch] = useSearchParams();
 const { view, date } = parseCalendarView(search.toString(), localDate());
 const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
 const range = useMemo(() => viewRangeBounds(view, date), [view, date, tz]);
 const [busy, setBusy] = useState(false), busyRef = useRef(false), [failure, setFailure] = useState('');
 const [pendingSource, setPendingSource] = useState<{ id: string; selected: boolean }>();
 const timeGridScroll = useRef<number | null>(null);
 const sources = useQuery({ queryKey: ['calendar', 'sources'], queryFn: calendarApi.calendars });
 const events = useQuery({ queryKey: ['calendar', 'events', range.fromUtc, range.toUtc, tz], queryFn: () => calendarApi.events({ from: range.fromUtc, to: range.toUtc, tz }), placeholderData: keepPreviousData });
 const eventEditor = useCalendarEventEditor({ sources: sources.data ?? [], disabled: busy });
 const writable = eventEditor.canCreate, locked = busy || eventEditor.locked;
 const visible = eventEditor.preview(events.data?.occurrences ?? []);
 const occurrences = pendingSource?.selected === false ? visible.filter(item => item.calendar_id !== pendingSource.id) : visible;
 function navigate(nextView: CalendarView, nextDate: string) {
  const params = new URLSearchParams(search); params.set('view', nextView); params.set('date', nextDate); setSearch(params);
 }
 async function mutate(action: () => Promise<unknown>) {
  if (busyRef.current || eventEditor.locked) return;
  busyRef.current = true; setBusy(true); setFailure('');
  try { await action(); await queryClient.invalidateQueries({ queryKey: ['calendar'] }); }
  catch (error) { setFailure(calendarFailure(error)); }
  finally { busyRef.current = false; setBusy(false); setPendingSource(undefined); }
 }
 function create(prefill?: EventPrefill) {
  setFailure(''); eventEditor.create(prefill ?? { is_all_day: false, ...computeRescheduledRange({ targetDay: date, startMin: 540, endMin: 600 }) });
 }
 const content = useRef<HTMLDivElement>(null);
 useContentMotion(content, view + date, Number(date.replaceAll('-', '')) * 3 + ['day', 'week', 'month'].indexOf(view), 'x');
 const viewName = { day: '日', week: '周', month: '月' }[view];
 return <section className="calendar-page module-page" aria-busy={busy || eventEditor.busy || events.isFetching}>
  <header className="calendar-heading"><h1>日历</h1><Button className="primary" aria-label="+ 新建日程" disabled={!writable || locked} onClick={() => create()}><Plus size={20} aria-hidden="true"/>新建日程</Button></header>
  <div className="calendar-toolbar">
   <div className="calendar-navigation"><button type="button" className="calendar-today" disabled={locked} onClick={() => navigate(view, localDate())}>今天</button><button className="calendar-step" aria-label={`上一${viewName}`} title={`上一${viewName}`} disabled={locked} onClick={() => navigate(view, shiftAnchor(view, date, -1))}><ChevronLeft size={20}/></button><button className="calendar-step" aria-label={`下一${viewName}`} title={`下一${viewName}`} disabled={locked} onClick={() => navigate(view, shiftAnchor(view, date, 1))}><ChevronRight size={20}/></button></div>
   <span className="calendar-range font-mono-time" aria-live="polite" title={range.label}>{calendarPeriod(view, date, range.days)}</span>
   <MotionNav segmented as="div" selected={view} className="calendar-view-tabs" aria-label="日历视图">{(['day', 'week', 'month'] as const).map(value => <button key={value} aria-pressed={view === value} disabled={locked} onClick={() => navigate(value, date)}>{{ day: '日', week: '周', month: '月' }[value]}</button>)}</MotionNav>
  </div>
  <div className="calendar-sources" aria-label="显示的日历">{sources.data?.map(source => <button key={source.id} aria-pressed={pendingSource?.id === source.id ? pendingSource.selected : source.is_selected} disabled={locked} onClick={() => void mutate(() => {
   const selected = !source.is_selected;
   setPendingSource({ id: source.id, selected });
   return calendarApi.updateCalendar(source.id, { is_selected: selected });
  })}><i className="activity-dot" style={{ background: source.color }}/>{source.name}{(source.read_only || source.source_type === 'google') && <small className="badge">只读</small>}</button>)}</div>
  {sources.error && <LoadError error={sources.error} retry={() => void sources.refetch()}/>}{events.error && <LoadError error={events.error} retry={() => void events.refetch()}/>}
  {failure && <p className="feedback error" role="alert">{failure}</p>}{busy && <p className="feedback action-toast action-toast-delayed" role="status">保存中…</p>}
  {eventEditor.feedback}
  <div ref={content} className="calendar-view-content">{((sources.isPending && !sources.data) || (events.isPending && !events.data)) ? <p className="calendar-loading" role="status">正在加载日程…</p> : view === 'month'
   ? <MonthGridView days={range.days} month={date.slice(0, 7)} occurrences={occurrences} onSelectDay={day => navigate('week', day)} onOpen={eventEditor.open} disabled={locked || events.isPlaceholderData}/>
   : <div className="calendar-grid-frame"><TimeGridView days={range.days} occurrences={occurrences} scrollPosition={timeGridScroll} disabled={locked || events.isPlaceholderData || !!events.error} canCreate={writable} onCreate={create} onOpen={eventEditor.open} onReschedule={eventEditor.reschedule}/></div>}
  </div>{eventEditor.dialogs}
 </section>;
}
