import { useRef, useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { calendarApi, calendarFailure, type CalendarOccurrence, type CalendarDeleteParams, type RecurrenceRule } from '../../api/calendar';
import { queryClient } from '../../api/client';
import { LoadError } from '../../components/shared/Feedback';
import { localDate, toWholeSecondIso } from '../../lib/timewheel';
import { shiftDate } from '../../lib/calendar';
import { groupOccurrencesByDay, weekBounds } from '../../lib/calendarEvents';

export default function CalendarPage() {
 const [anchor, setAnchor] = useState(localDate);
 const [busy, setBusy] = useState(false), [failure, setFailure] = useState('');
 const [allDay, setAllDay] = useState(false), [freq, setFreq] = useState(''), [endType, setEndType] = useState('never');
 const [deleting, setDeleting] = useState<CalendarOccurrence | null>(null);
 const editor = useRef<HTMLDialogElement>(null), confirmation = useRef<HTMLDialogElement>(null);
 const week = weekBounds(anchor), tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
 const sources = useQuery({ queryKey: ['calendar', 'sources'], queryFn: calendarApi.calendars });
 const events = useQuery({ queryKey: ['calendar', 'events', week.monday, tz], queryFn: () => calendarApi.events({ from: week.fromUtc, to: week.toUtc, tz }) });
 const groups = groupOccurrencesByDay(events.data?.occurrences ?? [], week.days, tz);
 const writable = sources.data?.filter(source => source.source_type === 'local' && !source.read_only) ?? [];
 async function mutate(action: () => Promise<unknown>, done?: () => void) {
  setBusy(true); setFailure('');
  try { await action(); done?.(); await queryClient.invalidateQueries({ queryKey: ['calendar'] }); }
  catch (error) { setFailure(calendarFailure(error)); }
  finally { setBusy(false); }
 }
 function create(event: FormEvent<HTMLFormElement>) {
  event.preventDefault();
  const data = new FormData(event.currentTarget), text = (key: string) => String(data.get(key) ?? '');
  const start = text('start'), end = text('end');
  if (allDay ? end < start : Date.parse(end) <= Date.parse(start)) { setFailure('未保存：结束时间须在开始之后，全天日程可在同日结束。'); return; }
  const recurrence: RecurrenceRule | null = freq ? { freq: freq as RecurrenceRule['freq'], interval: Number(text('interval')), end_type: endType as RecurrenceRule['end_type'], ...(endType === 'until' ? { until_date: text('until') } : endType === 'count' ? { count: Number(text('count')) } : {}) } : null;
  void mutate(() => calendarApi.createEvent({ calendar_id: text('calendar'), title: text('title').trim(), is_all_day: allDay, event_timezone: tz,
   ...(allDay ? { start_date: start, end_date: end } : { start_at: toWholeSecondIso(start), end_at: toWholeSecondIso(end) }),
   recurrence, location: text('location'), description: text('description') }), () => editor.current?.close());
 }
 function remove(item: CalendarOccurrence, scope?: CalendarDeleteParams['scope']) {
  void mutate(() => calendarApi.deleteEvent(item.event_id, scope ? { scope, occurrence_date: item.occurrence_date } : {}), () => { confirmation.current?.close(); setDeleting(null); });
 }
 const time = (value: string | null) => value ? new Intl.DateTimeFormat('zh-CN', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(value)) : '';
 const feedback = failure ? <p className="feedback error" role="alert">{failure}</p> : null;
 return <section className="calendar-page module-page">
  <header className="calendar-heading"><div><h1>日历</h1><p className="page-description">我什么时候要做什么</p></div><button disabled={!writable.length || busy} onClick={() => { setFailure(''); setAllDay(false); setFreq(''); setEndType('never'); editor.current?.querySelector('form')?.reset(); editor.current?.showModal(); }}>+ 新建日程</button></header>
  <div className="calendar-toolbar"><div className="actions"><button onClick={() => setAnchor(shiftDate(anchor, -7))}>上一周</button><button onClick={() => setAnchor(localDate())}>本周</button><button onClick={() => setAnchor(shiftDate(anchor, 7))}>下一周</button></div><span className="font-mono-time">{week.monday} 至 {week.sunday}</span></div>
  <div className="calendar-sources" aria-label="显示的日历">{sources.data?.map(source => <button key={source.id} aria-pressed={source.is_selected} disabled={busy} onClick={() => void mutate(() => calendarApi.updateCalendar(source.id, { is_selected: !source.is_selected }))}><i className="activity-dot" style={{ background: source.color }}/>{source.name}{source.read_only && <small>只读</small>}</button>)}</div>
  {sources.error && <LoadError error={sources.error} retry={() => void sources.refetch()}/>}{events.error && <LoadError error={events.error} retry={() => void events.refetch()}/>}
  {feedback}{(sources.isPending || events.isPending) && <p role="status">正在加载日程…</p>}
  <div className="calendar-week">{week.days.map((day, index) => <section className="calendar-day surface" key={day} aria-label={day}><h2><span>周{'一二三四五六日'[index]}</span><time className="font-mono-time" dateTime={day}>{day.slice(5)}</time></h2><ul>{groups[day].map(item => <li className="calendar-event" key={item.id} style={{ borderLeftColor: item.color }}><span className="font-mono-time">{item.is_all_day ? '全天' : `${time(item.start_at)}–${time(item.end_at)}`}</span><h3>{item.title}</h3><small className="calendar-badge">{item.calendar_name}</small>{item.read_only && <small>只读</small>}<button aria-label={`删除 ${item.title}`} disabled={busy || item.read_only} onClick={() => { setFailure(''); setDeleting(item); confirmation.current?.showModal(); }}>删除</button></li>)}</ul>{!events.isPending && !events.error && !groups[day].length && <p className="muted">暂无日程</p>}</section>)}</div>
  <dialog ref={editor} aria-labelledby="calendar-create-title" onCancel={event => { if (busy) event.preventDefault(); }}><form onSubmit={create}><h2 id="calendar-create-title">新建日程</h2>{feedback}<fieldset disabled={busy} className="calendar-fields">
   <label>标题<input name="title" required maxLength={200} autoFocus/></label>
   <label>日历<select name="calendar">{writable.map(source => <option key={source.id} value={source.id}>{source.name}</option>)}</select></label>
   <label className="calendar-checkbox"><input type="checkbox" checked={allDay} onChange={event => setAllDay(event.target.checked)}/>全天</label>
   <label>开始<input key={`start-${allDay}`} name="start" type={allDay ? 'date' : 'datetime-local'} required defaultValue={allDay ? anchor : anchor + 'T09:00'}/></label>
   <label>结束{allDay && '（含当天）'}<input key={`end-${allDay}`} name="end" type={allDay ? 'date' : 'datetime-local'} required defaultValue={allDay ? anchor : anchor + 'T10:00'}/></label>
   <label>重复<select value={freq} onChange={event => setFreq(event.target.value)}><option value="">不重复</option>{Object.entries({ daily: '每天', weekly: '每周', monthly: '每月', yearly: '每年' }).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
   {freq && <><label>间隔<input name="interval" type="number" min="1" step="1" required defaultValue="1"/></label><label>结束条件<select value={endType} onChange={event => setEndType(event.target.value)}><option value="never">永不结束</option><option value="until">截至日期</option><option value="count">重复次数</option></select></label>{endType === 'until' && <label>截至日期<input name="until" type="date" min={anchor} required/></label>}{endType === 'count' && <label>次数<input name="count" type="number" min="1" step="1" required defaultValue="10"/></label>}</>}
   <label>地点（选填）<input name="location"/></label><label>备注（选填）<textarea name="description"/></label>
   <div className="actions"><button type="button" onClick={() => editor.current?.close()}>取消</button><button type="submit" disabled={!writable.length}>{busy ? '保存中…' : '保存日程'}</button></div>
  </fieldset></form></dialog>
  <dialog ref={confirmation} aria-labelledby="calendar-delete-title" onCancel={event => { if (busy) event.preventDefault(); }}><h2 id="calendar-delete-title">删除日程</h2><p>{deleting?.title}</p>{feedback}<div className="actions"><button disabled={busy} onClick={() => confirmation.current?.close()}>取消</button>{deleting?.is_recurring ? <><button disabled={busy} onClick={() => remove(deleting, 'single')}>仅此次</button><button disabled={busy} onClick={() => remove(deleting, 'this_and_following')}>此次及以后</button></> : <button disabled={busy || !deleting} onClick={() => deleting && remove(deleting)}>确认删除</button>}</div></dialog>
 </section>;
}
