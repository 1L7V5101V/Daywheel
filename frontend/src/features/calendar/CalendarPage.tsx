import { useRef, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { calendarApi, calendarFailure, type CalendarEventCreateInput, type CalendarEventUpdateInput, type CalendarOccurrence } from '../../api/calendar';
import { queryClient } from '../../api/client';
import { LoadError } from '../../components/shared/Feedback';
import { localDate } from '../../lib/timewheel';
import { buildUpdatePayload, computeRescheduledRange, occurrenceKey, parseCalendarView, shiftAnchor, viewRangeBounds, type CalendarView } from '../../lib/calendarGrid';
import EventModal, { CalendarDialog, ReadOnlyDetailModal, RecurrenceScopeDialog, type EventPrefill, type EventScope } from './EventModal';
import TimeGridView from './TimeGridView';
import MonthGridView from './MonthGridView';

type PendingDrop = { item: CalendarOccurrence; patch: Pick<CalendarEventUpdateInput, 'start_at' | 'end_at'> };
type ScopeAction = { kind: 'edit' | 'drop' | 'delete'; item: CalendarOccurrence };
type Editor = { item?: CalendarOccurrence; scope?: EventScope; prefill: EventPrefill };

export default function CalendarPage() {
 const [search, setSearch] = useSearchParams();
 const { view, date } = parseCalendarView(search.toString(), localDate());
 const range = viewRangeBounds(view, date), tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
 const [busy, setBusy] = useState(false), busyRef = useRef(false), [failure, setFailure] = useState('');
 const [editor, setEditor] = useState<Editor | null>(null), [detail, setDetail] = useState<CalendarOccurrence | null>(null);
 const [scopeAction, setScopeAction] = useState<ScopeAction | null>(null), [deleting, setDeleting] = useState<CalendarOccurrence | null>(null);
 const [pendingDrop, setPendingDrop] = useState<PendingDrop | null>(null);
 const timeGridScroll = useRef<number | null>(null);
 const sources = useQuery({ queryKey: ['calendar', 'sources'], queryFn: calendarApi.calendars });
 const events = useQuery({ queryKey: ['calendar', 'events', range.fromUtc, range.toUtc, tz], queryFn: () => calendarApi.events({ from: range.fromUtc, to: range.toUtc, tz }), placeholderData: keepPreviousData });
 const writable = sources.data?.some(source => source.source_type === 'local' && !source.read_only) ?? false;
 const locked = busy || !!scopeAction || !!pendingDrop;
 const occurrences = (events.data?.occurrences ?? []).map(item => pendingDrop && occurrenceKey(item) === occurrenceKey(pendingDrop.item) ? { ...item, ...pendingDrop.patch } : item);
 function navigate(nextView: CalendarView, nextDate: string) {
  const params = new URLSearchParams(search); params.set('view', nextView); params.set('date', nextDate); setSearch(params);
 }
 async function mutate(action: () => Promise<unknown>, done?: () => void) {
  if (busyRef.current) return;
  busyRef.current = true; setBusy(true); setFailure('');
  try { await action(); await queryClient.invalidateQueries({ queryKey: ['calendar'] }); done?.(); }
  catch (error) { setPendingDrop(null); setScopeAction(null); setFailure(calendarFailure(error)); }
  finally { busyRef.current = false; setBusy(false); }
 }
 function open(item: CalendarOccurrence) {
  setFailure('');
  if (item.read_only) setDetail(item);
  else if (item.is_recurring) setScopeAction({ kind: 'edit', item });
  else setEditor({ item, prefill: {} });
 }
 function create(prefill?: EventPrefill) {
  setFailure(''); setEditor({ prefill: prefill ?? { is_all_day: false, ...computeRescheduledRange({ targetDay: date, startMin: 540, endMin: 600 }) } });
 }
 function save(patch: CalendarEventCreateInput, recurrenceModified: boolean, recurrenceEndModified = true) {
  if (!editor) return;
  const item = editor.item;
  const { calendar_id, event_timezone, ...update } = patch;
  void mutate(() => item ? calendarApi.updateEvent(item.event_id, buildUpdatePayload({ item, scope: editor.scope, patch: update, recurrenceModified, recurrenceEndModified })) : calendarApi.createEvent(patch), () => setEditor(null));
 }
 function commitDrop(drop: PendingDrop, scope?: EventScope) {
  void mutate(() => calendarApi.updateEvent(drop.item.event_id, buildUpdatePayload({ item: drop.item, scope, patch: drop.patch })), () => { setPendingDrop(null); setScopeAction(null); });
 }
 function reschedule(item: CalendarOccurrence, patch: PendingDrop['patch']) {
  const drop = { item, patch }; setFailure(''); setPendingDrop(drop);
  if (item.is_recurring) setScopeAction({ kind: 'drop', item }); else commitDrop(drop);
 }
 function requestDelete(item: CalendarOccurrence) {
  setFailure('');
  if (item.is_recurring) setScopeAction({ kind: 'delete', item }); else setDeleting(item);
 }
 function remove(item: CalendarOccurrence, scope?: EventScope) {
  void mutate(() => calendarApi.deleteEvent(item.event_id, item.is_recurring ? { scope, occurrence_date: item.occurrence_date } : {}), () => { setEditor(null); setScopeAction(null); setDeleting(null); });
 }
 function chooseScope(scope: EventScope) {
  if (!scopeAction) return;
  if (scopeAction.kind === 'drop' && pendingDrop) commitDrop(pendingDrop, scope);
  else if (scopeAction.kind === 'delete') remove(scopeAction.item, scope);
  else { setEditor({ item: scopeAction.item, scope, prefill: {} }); setScopeAction(null); }
 }
 function cancelScope() {
  if (scopeAction?.kind === 'drop') { setPendingDrop(null); setFailure('未保存：已取消改期。'); }
  setScopeAction(null);
 }
 const viewName = { day: '日', week: '周', month: '月' }[view];
 return <section className="calendar-page module-page" aria-busy={busy || events.isFetching}>
  <header className="calendar-heading"><div><h1>日历</h1><p className="page-description">我什么时候要做什么</p></div><button className="primary" disabled={!writable || locked} onClick={() => create()}>+ 新建日程</button></header>
  <div className="calendar-toolbar"><div className="calendar-view-tabs" aria-label="日历视图">{(['day', 'week', 'month'] as const).map(value => <button key={value} aria-pressed={view === value} disabled={locked} onClick={() => navigate(value, date)}>{{ day: '日', week: '周', month: '月' }[value]}</button>)}</div>
   <div className="calendar-navigation"><button disabled={locked} onClick={() => navigate(view, shiftAnchor(view, date, -1))}>上一{viewName}</button><button disabled={locked} onClick={() => navigate(view, localDate())}>今天</button><button disabled={locked} onClick={() => navigate(view, shiftAnchor(view, date, 1))}>下一{viewName}</button></div>
   <span className="calendar-range font-mono-time" aria-live="polite">{range.label}</span>
  </div>
  <div className="calendar-sources" aria-label="显示的日历">{sources.data?.map(source => <button key={source.id} aria-pressed={source.is_selected} disabled={locked} onClick={() => void mutate(() => calendarApi.updateCalendar(source.id, { is_selected: !source.is_selected }))}><i className="activity-dot" style={{ background: source.color }}/>{source.name}{(source.read_only || source.source_type === 'google') && <small className="badge">只读</small>}</button>)}</div>
  {sources.error && <LoadError error={sources.error} retry={() => void sources.refetch()}/>}{events.error && <LoadError error={events.error} retry={() => void events.refetch()}/>}
  {failure && <p className="feedback error" role="alert">{failure}</p>}{busy && <p className="feedback action-toast action-toast-delayed" role="status">保存中…</p>}
  {((sources.isPending && !sources.data) || (events.isPending && !events.data)) ? <p className="calendar-loading" role="status">正在加载日程…</p> : view === 'month'
   ? <MonthGridView days={range.days} month={date.slice(0, 7)} occurrences={occurrences} onSelectDay={day => navigate('week', day)} onOpen={open} disabled={locked || events.isPlaceholderData}/>
   : <TimeGridView days={range.days} occurrences={occurrences} scrollPosition={timeGridScroll} disabled={locked || events.isPlaceholderData || !!events.error} canCreate={writable} onCreate={create} onOpen={open} onReschedule={reschedule}/>}
  {editor && <EventModal key={editor.item ? occurrenceKey(editor.item) + ':' + (editor.scope ?? '') : 'create'} {...editor} sources={sources.data ?? []} busy={busy} failure={failure} onSave={save} onDelete={requestDelete} onClose={() => setEditor(null)}/>}
  {detail && <ReadOnlyDetailModal item={detail} onClose={() => setDetail(null)}/>}
  {scopeAction && <RecurrenceScopeDialog item={scopeAction.item} action={{ edit: '编辑', drop: '改期', delete: '删除' }[scopeAction.kind]} busy={busy} onChoose={chooseScope} onClose={cancelScope}/>}
  {deleting && <CalendarDialog title="删除日程" busy={busy} onClose={() => setDeleting(null)}><p>确认删除「{deleting.title}」？</p>{failure && <p role="alert" className="feedback error">{failure}</p>}<div className="actions"><button className="danger" disabled={busy} onClick={() => remove(deleting)}>确认删除</button><button disabled={busy} onClick={() => setDeleting(null)}>取消</button></div></CalendarDialog>}
 </section>;
}
