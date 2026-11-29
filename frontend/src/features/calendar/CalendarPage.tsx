import { useRef, useState } from 'react';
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

export default function CalendarPage() {
 const [search, setSearch] = useSearchParams();
 const { view, date } = parseCalendarView(search.toString(), localDate());
 const range = viewRangeBounds(view, date), tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
 const [busy, setBusy] = useState(false), busyRef = useRef(false), [failure, setFailure] = useState('');
 const timeGridScroll = useRef<number | null>(null);
 const sources = useQuery({ queryKey: ['calendar', 'sources'], queryFn: calendarApi.calendars });
 const events = useQuery({ queryKey: ['calendar', 'events', range.fromUtc, range.toUtc, tz], queryFn: () => calendarApi.events({ from: range.fromUtc, to: range.toUtc, tz }), placeholderData: keepPreviousData });
 const eventEditor = useCalendarEventEditor({ sources: sources.data ?? [], disabled: busy });
 const writable = eventEditor.canCreate, locked = busy || eventEditor.locked;
 const occurrences = eventEditor.preview(events.data?.occurrences ?? []);
 function navigate(nextView: CalendarView, nextDate: string) {
  const params = new URLSearchParams(search); params.set('view', nextView); params.set('date', nextDate); setSearch(params);
 }
 async function mutate(action: () => Promise<unknown>) {
  if (busyRef.current || eventEditor.locked) return;
  busyRef.current = true; setBusy(true); setFailure('');
  try { await action(); await queryClient.invalidateQueries({ queryKey: ['calendar'] }); }
  catch (error) { setFailure(calendarFailure(error)); }
  finally { busyRef.current = false; setBusy(false); }
 }
 function create(prefill?: EventPrefill) {
  setFailure(''); eventEditor.create(prefill ?? { is_all_day: false, ...computeRescheduledRange({ targetDay: date, startMin: 540, endMin: 600 }) });
 }
 const viewName = { day: '日', week: '周', month: '月' }[view];
 return <section className="calendar-page module-page" aria-busy={busy || eventEditor.busy || events.isFetching}>
  <header className="calendar-heading"><div><h1>日历</h1><p className="page-description">我什么时候要做什么</p></div><button className="primary" disabled={!writable || locked} onClick={() => create()}>+ 新建日程</button></header>
  <div className="calendar-toolbar"><div className="calendar-view-tabs" aria-label="日历视图">{(['day', 'week', 'month'] as const).map(value => <button key={value} aria-pressed={view === value} disabled={locked} onClick={() => navigate(value, date)}>{{ day: '日', week: '周', month: '月' }[value]}</button>)}</div>
   <div className="calendar-navigation"><button disabled={locked} onClick={() => navigate(view, shiftAnchor(view, date, -1))}>上一{viewName}</button><button disabled={locked} onClick={() => navigate(view, localDate())}>今天</button><button disabled={locked} onClick={() => navigate(view, shiftAnchor(view, date, 1))}>下一{viewName}</button></div>
   <span className="calendar-range font-mono-time" aria-live="polite">{range.label}</span>
  </div>
  <div className="calendar-sources" aria-label="显示的日历">{sources.data?.map(source => <button key={source.id} aria-pressed={source.is_selected} disabled={locked} onClick={() => void mutate(() => calendarApi.updateCalendar(source.id, { is_selected: !source.is_selected }))}><i className="activity-dot" style={{ background: source.color }}/>{source.name}{(source.read_only || source.source_type === 'google') && <small className="badge">只读</small>}</button>)}</div>
  {sources.error && <LoadError error={sources.error} retry={() => void sources.refetch()}/>}{events.error && <LoadError error={events.error} retry={() => void events.refetch()}/>}
  {failure && <p className="feedback error" role="alert">{failure}</p>}{busy && <p className="feedback action-toast action-toast-delayed" role="status">保存中…</p>}
  {eventEditor.feedback}
  {((sources.isPending && !sources.data) || (events.isPending && !events.data)) ? <p className="calendar-loading" role="status">正在加载日程…</p> : view === 'month'
   ? <MonthGridView days={range.days} month={date.slice(0, 7)} occurrences={occurrences} onSelectDay={day => navigate('week', day)} onOpen={eventEditor.open} disabled={locked || events.isPlaceholderData}/>
   : <TimeGridView days={range.days} occurrences={occurrences} scrollPosition={timeGridScroll} disabled={locked || events.isPlaceholderData || !!events.error} canCreate={writable} onCreate={create} onOpen={eventEditor.open} onReschedule={eventEditor.reschedule}/>}
  {eventEditor.dialogs}
 </section>;
}
