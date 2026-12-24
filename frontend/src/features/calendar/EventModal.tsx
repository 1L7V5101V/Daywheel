import { Switch } from '../../components/shared/ChoiceControls';
import Button from '../../components/shared/Button';
import { useDialogClose } from '../../components/shared/motion';
import Dialog from '../../components/shared/Dialog';
import Select from '../../components/shared/Select';
import ColorPalette from '../../components/shared/ColorPalette';
import DateInput from '../../components/shared/DateInput';
import { useEffect, useId, useRef, useState, type ReactNode, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { calendarApi, type CalendarEventCreateInput, type CalendarOccurrence, type CalendarSource, type RecurrenceRule, type ReminderSpec } from '../../api/calendar';
import { LoadError } from '../../components/shared/Feedback';
import { localInput, toWholeSecondIso } from '../../lib/timewheel';

export type EventScope = 'single' | 'this_and_following';
export type EventPrefill = Pick<CalendarEventCreateInput, 'is_all_day' | 'start_at' | 'end_at' | 'start_date' | 'end_date'>;

export function CalendarDialog({ title, onClose: closeImmediately, busy = false, children }: { title: string; onClose: () => void; busy?: boolean; children: ReactNode | ((dismiss: () => void) => ReactNode) }) {
 const ref = useRef<HTMLDialogElement>(null), titleId = useId();
 const onClose = useDialogClose(ref, closeImmediately);
 useEffect(() => {
  const previous = document.activeElement, dialog = ref.current;
  dialog?.showModal();
  return () => { dialog?.close(); if (previous instanceof HTMLElement && previous.isConnected) previous.focus(); };
 }, []);
 return <Dialog onDismiss={onClose} dismissDisabled={busy} className="calendar-dialog" ref={ref} aria-labelledby={titleId} aria-busy={busy} onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
  <h2 id={titleId}>{title}</h2>{typeof children === 'function' ? children(onClose) : children}
 </Dialog>;
}

export function RecurrenceScopeDialog({ item, action, busy, failure, onChoose, onClose }: {
 item: CalendarOccurrence; action: string; busy?: boolean; failure?: string; onChoose: (scope: EventScope) => void; onClose: () => void;
}) {
 return <CalendarDialog title={`${action}重复日程`} onClose={onClose} busy={busy}>{dismiss => <>
  <p>{item.title}<br/><time dateTime={item.occurrence_date}>{item.occurrence_date}</time> · 请选择{action}范围</p>
  <p className="muted">仅此次只影响选中的场次。此次及以后会同时调整后续日程，之前的日程保留。</p>
  {failure && <p role="alert" className="feedback error">{failure}</p>}
  <div className="actions"><button disabled={busy} onClick={() => onChoose('single')}>仅此次</button><button disabled={busy} onClick={() => onChoose('this_and_following')}>此次及以后</button><button disabled={busy} onClick={dismiss}>取消</button></div>
 </>}</CalendarDialog>;
}

function remindersText(reminders: ReminderSpec[]): string {
 return reminders.length ? reminders.map(reminder => 'minutes_before' in reminder ? `提前 ${reminder.minutes_before} 分钟` : `提前 ${reminder.days_before} 天 ${reminder.time_hhmm}（${reminder.timezone}）`).join('；') : '关闭';
}

export function ReadOnlyDetailModal({ item, onClose }: { item: CalendarOccurrence; onClose: () => void }) {
 const safeLink = (() => { try { const url = new URL(item.external_html_link ?? ''); return ['https:', 'http:'].includes(url.protocol) ? url.href : undefined; } catch { return undefined; } })();
 const dateTime = (value: string | null) => value ? new Date(value).toLocaleString('zh-CN', { hourCycle: 'h23' }) : '';
 return <CalendarDialog title={item.title} onClose={onClose}>{dismiss => <>
  <dl className="calendar-details"><dt>时间</dt><dd>{item.is_all_day ? `${item.start_date} 至 ${item.end_date}（全天，含结束当天）` : `${dateTime(item.start_at)} 至 ${dateTime(item.end_at)}（${Intl.DateTimeFormat().resolvedOptions().timeZone}）`}</dd>
   <dt>日历来源</dt><dd>{item.calendar_name} · 只读</dd><dt>地点</dt><dd>{item.location || '未填写'}</dd>
   <dt>描述</dt><dd>{item.description || '未填写'}</dd><dt>提醒</dt><dd>{remindersText(item.reminders)}</dd>
  </dl>
  <p>Google Calendar 单向同步的日程为只读。请在 Google Calendar 编辑、改期或删除，后续同步会更新此处。</p>
  <div className="actions">{safeLink && <a className="calendar-external" href={safeLink} target="_blank" rel="noopener noreferrer">在 Google Calendar 打开</a>}<button onClick={dismiss}>关闭</button></div>
 </>}</CalendarDialog>;
}

function defaultReminders(allDay: boolean, timezone: string): ReminderSpec[] {
 return allDay ? [{ days_before: 1, time_hhmm: '18:00', timezone }] : [{ minutes_before: 30 }];
}

export default function EventModal({ item, scope, prefill, sources, busy, failure, onClose, onSave, onDelete }: {
 item?: CalendarOccurrence; scope?: EventScope; prefill: EventPrefill; sources: CalendarSource[]; busy: boolean; failure: string;
 onClose: () => void; onSave: (patch: CalendarEventCreateInput, recurrenceModified: boolean, recurrenceEndModified: boolean) => void; onDelete: (item: CalendarOccurrence) => void;
}) {
 const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
 const initial = item ?? prefill, [allDay, setAllDay] = useState(initial.is_all_day ?? false);
 const [start, setStart] = useState(initial.is_all_day ? initial.start_date ?? '' : initial.start_at ? localInput(initial.start_at).slice(0, 16) : '');
 const [end, setEnd] = useState(initial.is_all_day ? initial.end_date ?? '' : initial.end_at ? localInput(initial.end_at).slice(0, 16) : '');
 const [color, setColor] = useState<string | null>(null), colorHydrated = useRef(false);
 // Occurrences contain the resolved source color; load the stored nullable override separately.
 const detail = useQuery({ queryKey: ['calendar', 'detail', item?.event_id], queryFn: () => calendarApi.event(item!.event_id), enabled: !!item });
 useEffect(() => { if (detail.data && !colorHydrated.current) { setColor(detail.data.color); colorHydrated.current = true; } }, [detail.data]);
 const [freq, setFreq] = useState<RecurrenceRule['freq'] | ''>(item?.recurrence?.freq ?? '');
 const [interval, setInterval] = useState(item?.recurrence?.interval ?? 1);
 const [endType, setEndType] = useState<RecurrenceRule['end_type']>(item?.recurrence?.end_type ?? 'never');
 const [until, setUntil] = useState(item?.recurrence?.until_date ?? ''), [count, setCount] = useState(item?.recurrence?.count ?? 10);
 const [recurrenceModified, setRecurrenceModified] = useState(false), [recurrenceEndModified, setRecurrenceEndModified] = useState(false), [validation, setValidation] = useState('');
 const [reminderMode, setReminderMode] = useState<'default' | 'custom' | 'off'>(item ? item.reminders.length ? 'custom' : 'off' : 'default');
 const [reminders, setReminders] = useState<ReminderSpec[]>(item?.reminders ?? defaultReminders(allDay, tz));
 const writable = sources.filter(source => source.source_type === 'local' && !source.read_only);
 const locked = busy || (!!item && (detail.isPending || !!detail.error));
 function toggleAllDay(next: boolean) {
  setAllDay(next);
  setReminders(defaultReminders(next, tz));
  setStart(next ? start.slice(0, 10) : start.slice(0, 10) + 'T09:00');
  setEnd(next ? end.slice(0, 10) : end.slice(0, 10) + 'T10:00');
 }
 function submit(event: FormEvent<HTMLFormElement>) {
  event.preventDefault();
  if (locked) return;
  setValidation('');
  const data = new FormData(event.currentTarget), text = (key: string) => String(data.get(key) ?? '');
  if (!text('title').trim()) { setValidation('未保存：请填写标题。'); return; }
  if (allDay ? end < start : !(Date.parse(end) > Date.parse(start))) { setValidation('未保存：结束时间须晚于开始时间，全天日程可在同日结束。'); return; }
  const recurrence: RecurrenceRule | null = freq ? { freq, interval, end_type: endType, ...(endType === 'until' ? { until_date: until } : endType === 'count' ? { count } : {}) } : null;
  const patch: CalendarEventCreateInput = {
   title: text('title').trim(), description: text('description'), location: text('location'), color, is_all_day: allDay,
   ...(allDay ? { start_date: start, end_date: end, start_at: null, end_at: null } : { start_at: toWholeSecondIso(start), end_at: toWholeSecondIso(end), start_date: null, end_date: null }),
   ...(scope === 'single' ? {} : { recurrence }),
   reminders: reminderMode === 'off' ? [] : reminderMode === 'default' ? defaultReminders(allDay, tz) : reminders,
   ...(!item ? { calendar_id: text('calendar'), event_timezone: tz } : {}),
  };
  onSave(patch, recurrenceModified, recurrenceEndModified);
 }
 function changeReminder(index: number, reminder: ReminderSpec) { setReminders(current => current.map((value, i) => i === index ? reminder : value)); }
 return <CalendarDialog title={item ? `编辑日程${scope === 'single' ? ' · 仅此次' : scope ? ' · 此次及以后' : ''}` : '新建日程'} onClose={onClose} busy={busy}>{dismiss => <>
  {detail.error && <LoadError error={detail.error} retry={() => void detail.refetch()}/>}
  {!!item && detail.isPending && <p role="status">正在读取日程…</p>}
  {(validation || failure) && <p role="alert" className="feedback error">{validation || failure}</p>}
  <form onSubmit={submit}><fieldset disabled={locked} className="calendar-fields">
   <label>标题<input name="title" required maxLength={200} defaultValue={item?.title ?? ''} autoFocus/></label>
   {!item && <label>日历<Select name="calendar" required defaultValue={writable.find(source => source.is_primary_local)?.id ?? writable[0]?.id}>{writable.map(source => <option key={source.id} value={source.id}>{source.name}</option>)}</Select></label>}
   <label className="check"><Switch checked={allDay} onChange={event => toggleAllDay(event.target.checked)}/>全天</label>
   <div className="calendar-form-pair"><label>开始<DateInput type={allDay ? 'date' : 'datetime-local'} required value={start} onChange={event => setStart(event.target.value)}/></label>
    <label>结束{allDay && '（含当天）'}<DateInput type={allDay ? 'date' : 'datetime-local'} required value={end} min={allDay ? start : undefined} onChange={event => setEnd(event.target.value)}/></label></div>
   <fieldset><legend>颜色</legend><div className="calendar-color-options"><button type="button" aria-pressed={color === null} onClick={() => setColor(null)}>跟随日历</button><ColorPalette value={color} onChange={setColor}/></div></fieldset>
   <label>提醒<Select value={reminderMode} onChange={event => { setReminderMode(event.target.value as typeof reminderMode); if (!reminders.length) setReminders(defaultReminders(allDay, tz)); }}>
    <option value="default">默认（{allDay ? '前一天 18:00' : '提前 30 分钟'}）</option><option value="custom">自定义</option><option value="off">关闭</option></Select></label>
   {reminderMode === 'custom' && <div className="calendar-reminders">{reminders.map((reminder, index) => <div className="calendar-reminder-row" key={index}>
    {'minutes_before' in reminder ? <label>提前分钟<input type="number" min="0" step="1" required value={reminder.minutes_before} onChange={event => changeReminder(index, { minutes_before: Number(event.target.value) })}/></label> : <>
     <label>提前天数<input type="number" min="0" step="1" required value={reminder.days_before} onChange={event => changeReminder(index, { ...reminder, days_before: Number(event.target.value) })}/></label>
     <label>提醒时间<input type="time" required value={reminder.time_hhmm} onChange={event => changeReminder(index, { ...reminder, time_hhmm: event.target.value })}/></label><span className="muted">{reminder.timezone}</span></>}
    <button type="button" aria-label={`移除第 ${index + 1} 条提醒`} onClick={() => setReminders(current => current.filter((_, i) => i !== index))}>移除</button>
   </div>)}<button type="button" onClick={() => setReminders(current => [...current, ...defaultReminders(allDay, tz)])}>添加提醒</button></div>}
   {scope !== 'single' && <fieldset className="calendar-fields" onChange={() => setRecurrenceModified(true)}><label>重复<Select value={freq} onChange={event => setFreq(event.target.value as typeof freq)}><option value="">不重复</option>{Object.entries({ daily: '每天', weekly: '每周', monthly: '每月', yearly: '每年' }).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</Select></label>
    {freq && <><label>间隔<input type="number" min="1" step="1" required value={interval} onChange={event => setInterval(Number(event.target.value))}/></label><label>结束条件<Select value={endType} onChange={event => { setEndType(event.target.value as typeof endType); setRecurrenceEndModified(true); }}><option value="never">永不结束</option><option value="until">截至日期</option><option value="count">重复次数</option></Select></label>
     {endType === 'until' && <label>截至日期<DateInput type="date" min={start.slice(0, 10)} required value={until} onChange={event => { setUntil(event.target.value); setRecurrenceEndModified(true); }}/></label>}{endType === 'count' && <label>次数<input type="number" min="1" step="1" required value={count} onChange={event => { setCount(Number(event.target.value)); setRecurrenceEndModified(true); }}/></label>}
     {scope === 'this_and_following' && !recurrenceEndModified && <p className="muted">未修改结束条件时，自动沿用原系列剩余次数或截止日期。</p>}</>}
   </fieldset>}
   <label>地点（选填）<input name="location" defaultValue={item?.location ?? ''}/></label><label>描述（选填）<textarea name="description" rows={3} defaultValue={item?.description ?? ''}/></label>
   <div className="actions"><Button type="submit" className="primary" disabled={locked || (!item && !writable.length)}>{busy ? '保存中…' : '保存日程'}</Button><button type="button" disabled={busy} onClick={dismiss}>取消</button>{item && <button type="button" className="danger" onClick={() => onDelete(item)}>删除日程</button>}</div>
  </fieldset></form>
 </>}</CalendarDialog>;
}
