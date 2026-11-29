import { useEffect, useRef, useState } from 'react';
import { Bell, ChevronLeft, ChevronRight, GripVertical } from 'lucide-react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { timewheelApi, type ActivityType, type Boundary, type Selection } from '../../api/timewheel';
import { ApiError, queryClient } from '../../api/client';
import { LoadError } from '../../components/shared/Feedback';
import TimeWheelSvg from '../../components/shared/TimeWheelSvg';
import type { WheelSegment } from '../../components/shared/timewheelGeometry';
import { splitDay } from '../../components/shared/timewheelGeometry';
import { clock, dayRange, duration, localDate, localInput, toWholeSecondIso } from '../../lib/timewheel';
import { selectedDate } from '../../lib/calendar';
import TimeWheelHeader from './TimeWheelHeader';
import RecordModal from './RecordModal';
import { calendarApi, calendarFailure, type CalendarEventCreateInput, type CalendarOccurrence } from '../../api/calendar';
import { upcomingAndTodayEvents } from '../../components/shared/timewheelOuterRing';
import { buildUpdatePayload, computeRescheduledRange, occurrenceKey } from '../../lib/calendarGrid';
import EventModal, { CalendarDialog, ReadOnlyDetailModal, RecurrenceScopeDialog, type EventPrefill, type EventScope } from '../calendar/EventModal';
import PlannedComparisonPanel from './PlannedComparisonPanel';
function QuickButton({ type, disabled, color, onQuick, onLong, onMove }: {
    type: ActivityType;
    disabled: boolean;
    color: string;
    onQuick: () => void;
    onLong: () => void;
    onMove: (id: string, target: string) => void;
}) {
    const gesture = useRef<{
        x: number;
        y: number;
        timer: ReturnType<typeof setTimeout>;
        mode: 'press' | 'long' | 'sort';
        id: number;
    } | null>(null);
    const [sorting, setSorting] = useState(false);
    useEffect(() => () => { if (gesture.current)
        clearTimeout(gesture.current.timer); }, []);
    return <button disabled={disabled} onClick={e => { if (e.detail === 0 && !gesture.current)
        onQuick(); }} className={'quick-activity' + (sorting ? ' sorting' : '')} data-activity-id={type.id} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        if (e.shiftKey)
            onLong();
        else
            onQuick();
    } }} onPointerDown={e => { if (e.button !== 0)
        return; const handle = (e.target as HTMLElement).closest('[data-sort-handle]'); e.currentTarget.setPointerCapture(e.pointerId); const g = { x: e.clientX, y: e.clientY, id: e.pointerId, mode: handle ? 'sort' : 'press' as 'press' | 'long' | 'sort', timer: setTimeout(() => { if (gesture.current?.mode === 'press') {
            gesture.current.mode = 'long';
            onLong();
        } }, 450) }; gesture.current = g; if (handle) {
        clearTimeout(g.timer);
        setSorting(true);
    } }} onPointerMove={e => { const g = gesture.current; if (g && g.mode === 'press' && Math.hypot(e.clientX - g.x, e.clientY - g.y) > 8) {
        clearTimeout(g.timer);
        if (type.id === 'unrecorded') {
            gesture.current = null;
            return;
        }
        g.mode = 'sort';
        setSorting(true);
    } }} onPointerUp={e => { const g = gesture.current; gesture.current = null; setSorting(false); if (!g)
        return; clearTimeout(g.timer); if (g.mode === 'press')
        onQuick(); if (g.mode === 'sort') {
        const target = document.elementFromPoint(e.clientX, e.clientY)?.closest('[data-activity-id]')?.getAttribute('data-activity-id');
        if (target && target !== type.id)
            onMove(type.id, target);
    } }} onPointerCancel={() => { if (gesture.current)
        clearTimeout(gesture.current.timer); gesture.current = null; setSorting(false); }}>
 <i className="activity-dot" style={{ background: color }}/><span>{type.name}</span>{type.id !== 'unrecorded' && <GripVertical size={18} data-sort-handle aria-label="拖动排序"/>}</button>;
}
function SqueezeDialog({ onConfirm, onCancel, label }: {
    onConfirm: () => void;
    onCancel: () => void;
    label: string;
}) { const ref = useRef<HTMLDialogElement>(null); useEffect(() => { ref.current?.showModal(); }, []); return <dialog ref={ref} onCancel={onCancel} aria-labelledby="squeeze-title"><h2 id="squeeze-title">删除被挤掉的记录？</h2><p>{label}</p><p>确认后将删除该记录并保存边界调整。取消会恢复拖动前的状态。</p><div className="actions"><button className="danger" onClick={onConfirm}>确认删除并保存</button><button onClick={onCancel}>取消调整</button></div></dialog>; }
export default function TimeWheelPage() {
    const [searchParams, setSearchParams] = useSearchParams();
    const day = selectedDate(searchParams.toString(), localDate());
    const setDay = (value: string) => { const next = new URLSearchParams(searchParams); next.set('date', value); setSearchParams(next); };
    const [now, setNow] = useState(Date.now());
    const [busy, setBusy] = useState(false);
    const lock = useRef(false);
    const [message, setMessage] = useState('');
    const [failed, setFailed] = useState(false);
    const [modal, setModal] = useState<WheelSegment | null>(null);
    const [backfill, setBackfill] = useState<{
        selection: Selection;
        start: number;
        end: number;
        color: string;
        name: string;
    } | null>(null);
    const [confirm, setConfirm] = useState<Boundary | null>(null);
    const categories = useQuery({ queryKey: ['timewheel', 'categories'], queryFn: () => timewheelApi.categories(true), staleTime: 30_000 });
    const [start, end] = dayRange(day);
    const records = useQuery({ queryKey: ['timewheel', 'records', day], queryFn: async () => ({ ...await timewheelApi.records(start, end), day }), refetchInterval: 30000, staleTime: 30_000, placeholderData: keepPreviousData });
    const data = records.data;
    const displayDay = data?.day ?? day;
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    const [calendarStart, calendarEnd] = dayRange(displayDay);
    const sources = useQuery({ queryKey: ['calendar', 'sources'], queryFn: calendarApi.calendars });
    const calendarEvents = useQuery({ queryKey: ['calendar', 'events', toWholeSecondIso(calendarStart), toWholeSecondIso(calendarEnd), tz], queryFn: () => calendarApi.events({ from: toWholeSecondIso(calendarStart), to: toWholeSecondIso(calendarEnd), tz }), placeholderData: keepPreviousData });
    const comparison = useQuery({ queryKey: ['calendar', 'comparison', displayDay, tz], queryFn: () => calendarApi.comparison({ date: displayDay, tz }), refetchInterval: 30_000, placeholderData: keepPreviousData });
    const [editor, setEditor] = useState<{ item?: CalendarOccurrence; scope?: EventScope; prefill: EventPrefill } | null>(null);
    const [detail, setDetail] = useState<CalendarOccurrence | null>(null);
    const [scopeAction, setScopeAction] = useState<{ kind: 'edit' | 'delete'; item: CalendarOccurrence } | null>(null);
    const [deleting, setDeleting] = useState<CalendarOccurrence | null>(null);
    const [calendarBusy, setCalendarBusy] = useState(false), calendarLock = useRef(false);
    const [calendarError, setCalendarError] = useState('');
    const writable = sources.data?.some(source => source.source_type === 'local' && !source.read_only) ?? false;
    const scheduleLocked = calendarBusy || busy || !!backfill || !!confirm || records.isPlaceholderData || calendarEvents.isPlaceholderData;
    // Keep the previous day's list intact until its replacement has arrived.
    const scheduleDay = calendarEvents.isPlaceholderData && calendarEvents.data ? localDate(new Date(calendarEvents.data.range_start)) : displayDay;
    const { todayList, highlight } = upcomingAndTodayEvents(calendarEvents.data?.occurrences ?? [], scheduleDay, now, tz);
    const scheduleTime = (item: CalendarOccurrence) => item.is_all_day ? '全天' : `${clock(item.start_at!)}–${clock(item.end_at!)}`;
    function openPlanned(item: CalendarOccurrence) {
        if (scheduleLocked) return;
        setCalendarError('');
        if (item.read_only) setDetail(item);
        else if (item.is_recurring) setScopeAction({ kind: 'edit', item });
        else setEditor({ item, prefill: {} });
    }
    function createPlanned(prefill = { startMin: 540, endMin: 600 }) {
        if (!writable || scheduleLocked) return;
        setCalendarError('');
        setEditor({ prefill: { is_all_day: false, ...computeRescheduledRange({ targetDay: displayDay, ...prefill, timeZone: tz }) } });
    }
    async function mutateCalendar(action: () => Promise<unknown>, done: () => void) {
        if (calendarLock.current) return;
        calendarLock.current = true; setCalendarBusy(true); setCalendarError('');
        try { await action(); await queryClient.invalidateQueries({ queryKey: ['calendar'] }); done(); }
        catch (error) { setCalendarError(calendarFailure(error)); }
        finally { calendarLock.current = false; setCalendarBusy(false); }
    }
    function savePlanned(patch: CalendarEventCreateInput, recurrenceModified: boolean, recurrenceEndModified = true) {
        if (!editor) return;
        const { calendar_id, event_timezone, ...update } = patch;
        const { item, scope } = editor;
        void mutateCalendar(() => item ? calendarApi.updateEvent(item.event_id, buildUpdatePayload({ item, scope, patch: update, recurrenceModified, recurrenceEndModified })) : calendarApi.createEvent(patch), () => setEditor(null));
    }
    function requestDeletePlanned(item: CalendarOccurrence) {
        setCalendarError('');
        if (item.is_recurring) setScopeAction({ kind: 'delete', item }); else setDeleting(item);
    }
    function removePlanned(item: CalendarOccurrence, scope?: EventScope) {
        void mutateCalendar(() => calendarApi.deleteEvent(item.event_id, item.is_recurring ? { scope, occurrence_date: item.occurrence_date } : {}), () => { setEditor(null); setScopeAction(null); setDeleting(null); });
    }
    useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer); }, []);
    useEffect(() => { if (!message || failed) return; const timer = setTimeout(() => setMessage(''), 2500); return () => clearTimeout(timer); }, [message, failed]);
    async function refresh() { await Promise.all([queryClient.invalidateQueries({ queryKey: ['timewheel'] }), queryClient.invalidateQueries({ queryKey: ['calendar', 'comparison'] })]); }
    async function run(fn: () => Promise<unknown>) { if (lock.current)
        return; lock.current = true; setBusy(true); setMessage(''); setFailed(false); try {
        const result = await fn();
        await refresh();
        if (result !== false)
            setMessage('已保存');
    }
    catch (e) {
        setFailed(true);
        setMessage(e instanceof Error ? e.message : '未保存：请求失败');
    }
    finally {
        lock.current = false;
        setBusy(false);
    } }
    const types = categories.data?.display_order.filter(t => !t.archived_at).sort((a, b) => a.display_order - b.display_order) ?? [];
    const colorFor = (t: ActivityType) => categories.data?.categories.find(c => c.id === t.category_id)?.color ?? '#B6B7BA';
    function begin(t?: ActivityType) { const data = records.data; if (!data)
        return; const anchor = data.first_record_start_at; const latest = data.latest_record_end_at; if (!anchor) {
        setFailed(true);
        setMessage('先单击一个活动开始记录');
        return;
    } const fixed = Date.parse(latest ?? anchor); if (fixed > now) {
        setFailed(true);
        setMessage(clock(fixed) + ' 后可继续记录');
        return;
    } setBackfill({ selection: { activity_type_id: t?.id ?? null, is_unrecorded: !t }, start: fixed, end: now, color: t ? colorFor(t) : '#B6B7BA', name: t?.name ?? '未记录' }); }
    async function submitBackfill(ms: number) { if (!backfill)
        return; const b = backfill; setBackfill(null); await run(() => timewheelApi.backfill({ ...b.selection, end_at: toWholeSecondIso(Math.min(ms, Date.now())) })); }
    async function adjust(body: Boundary) { await run(async () => { try {
        await timewheelApi.adjustBoundary(body);
    }
    catch (e) {
        if (e instanceof ApiError && e.detail?.code === 'SQUEEZE_DELETE_CONFIRM_REQUIRED') {
            setConfirm({ ...body, confirm_delete_record_id: String(e.detail.target_record_id) });
            return false;
        }
        throw e;
    } }); }
    function moveDay(delta: number) { const d = new Date(day + 'T12:00:00'); d.setDate(d.getDate() + delta); setDay(localDate(d)); }
    const total = splitDay(data?.records ?? [], displayDay, data?.first_record_start_at ?? null, now).filter(s => s.record && !s.record.is_unrecorded).reduce((n, s) => n + s.end - s.start, 0);
    const unrecorded = { id: 'unrecorded', name: '未记录' } as ActivityType;
    return <section className="timewheel-page" aria-busy={busy || calendarBusy || records.isFetching}><TimeWheelHeader description="我已经做了什么" controls={<div className="date-navigation"><button aria-label="上一天" onClick={() => moveDay(-1)}><ChevronLeft size={18}/></button><label className="date-label"><span className="sr-only">选择日期</span><input type="date" className="font-mono-time" value={day} onChange={e => { if (e.target.value)
        setDay(e.target.value); }}/></label><button aria-label="下一天" disabled={day >= localDate()} onClick={() => moveDay(1)}><ChevronRight size={18}/></button><button onClick={() => setDay(localDate())}>今天</button></div>}/>
 {(categories.error || records.error) && <LoadError error={categories.error ?? records.error!} retry={() => { void categories.refetch(); void records.refetch(); }}/>}
 {sources.error && <LoadError error={sources.error} retry={() => void sources.refetch()}/>}
 {calendarEvents.error && <LoadError error={calendarEvents.error} retry={() => void calendarEvents.refetch()}/>}
 {calendarError && !editor && !scopeAction && !deleting && <p className="feedback error" role="alert">{calendarError}</p>}

 {data && categories.data ? <><div className="timewheel-layout"><div><TimeWheelSvg day={displayDay} now={now} records={data.records} categories={categories.data} anchor={data.first_record_start_at} disabled={busy || calendarBusy || !!confirm || records.isPlaceholderData} plannedOccurrences={calendarEvents.data?.occurrences} onSelectPlanned={openPlanned} onCreatePlanned={writable ? createPlanned : undefined} backfill={backfill ?? undefined} onBackfillEnd={(ms, commit) => { if (commit)
        void submitBackfill(ms);
    else
        setBackfill(b => b ? { ...b, end: ms } : null); }} onSelect={s => { if (s.record) {
        setModal(s);
        return;
    } void run(async () => { if (!data.first_record_start_at)
        return false; const all = await timewheelApi.records(Date.parse(data.first_record_start_at), Date.now()); const rows = all.records.sort((a, b) => Date.parse(a.start_at) - Date.parse(b.start_at)); const previous = rows.filter(r => Date.parse(r.end_at) <= s.start).at(-1); const next = rows.find(r => Date.parse(r.start_at) >= s.end); setModal({ start: previous ? Date.parse(previous.end_at) : Date.parse(data.first_record_start_at!), end: next ? Math.min(Date.parse(next.start_at), Date.now()) : Date.now() }); return false; }); }} onBoundary={b => void adjust(b)}/><p className="day-total">当天已记录 <span className="font-mono-time">{duration(total)}</span></p></div>
 <div className="quick-panel">
 {highlight && <button className="schedule-highlight" disabled={scheduleLocked} onClick={() => openPlanned(highlight.occurrence)}><span className="schedule-highlight-heading"><span><Bell size={15}/>{highlight.mode === 'upcoming' ? '即将开始' : '进行中'}</span><span>{highlight.minutes} 分钟{highlight.mode === 'upcoming' ? '后开始' : '后结束'}</span></span><strong>{highlight.occurrence.title}</strong><small>{scheduleTime(highlight.occurrence)} · {highlight.occurrence.calendar_name}</small></button>}
 <h2>记录活动</h2><p className="hint">单击记录 · 原地长按补录 · 拖动手柄排序</p>{types.length === 0 && <p>还没有活动，先到<Link to="/settings">设置</Link>添加一个。</p>}<div className="quick-grid">{[...types, unrecorded].map(t => <QuickButton key={t.id} type={t} disabled={busy || !!backfill || !!confirm || records.isPlaceholderData} color={t.id === 'unrecorded' ? '#B6B7BA' : colorFor(t)} onQuick={() => void run(() => t.id === 'unrecorded' ? timewheelApi.markUnrecorded() : timewheelApi.quick(t.id))} onLong={() => begin(t.id === 'unrecorded' ? undefined : t)} onMove={(id, target) => { const order = types.map(t => t.id); const from = order.indexOf(id), to = order.indexOf(target); if (from < 0 || to < 0)
        return; order.splice(to, 0, ...order.splice(from, 1)); void run(() => timewheelApi.displayOrder(order.map((id, display_order) => ({ id, display_order })))); }}/>)}</div><p className="hint">键盘 Enter 记录，Shift + Enter 补录。</p>
 {backfill && <div className="backfill-panel"><h3>补录 · {backfill.name}</h3><p className="font-mono-time">固定起点 {localInput(backfill.start).replace('T', ' ')}</p><p className="hint">拖动圆盘结束线并松手保存，或切换日期选择跨日终点。</p><label>结束日期与时间<input type="datetime-local" step="1" min={localInput(backfill.start)} max={localInput(now)} value={localInput(backfill.end)} onChange={e => { const ms = Date.parse(e.target.value); if (Number.isFinite(ms))
        setBackfill({ ...backfill, end: Math.max(backfill.start, Math.min(now, ms)) }); }}/></label><div className="actions"><button disabled={busy || backfill.end <= backfill.start} onClick={() => void submitBackfill(backfill.end)}>确认补录</button><button onClick={() => setBackfill(null)}>取消</button></div></div>}
 {message ? <p role={failed ? 'alert' : 'status'} className={'feedback action-toast' + (failed ? ' error' : '')}>{message}</p> : busy && <p role="status" className="feedback action-toast action-toast-delayed">正在保存…</p>}
 <section className="wheel-schedules" aria-busy={calendarEvents.isFetching} aria-labelledby="wheel-schedules-title"><header><h2 id="wheel-schedules-title">{scheduleDay === localDate(new Date(now)) ? '今日日程' : '当日日程'}</h2><button disabled={!writable || scheduleLocked} onClick={() => createPlanned()}>+ 添加日程</button></header>
 {calendarEvents.isPending && !calendarEvents.data ? <p className="schedule-empty" role="status">正在读取日程…</p> : todayList.length === 0 ? <p className="schedule-empty">{calendarEvents.error ? '日程暂时无法显示，请重试。' : '当天还没有日程。'}</p> : <ul className="wheel-schedule-list">{todayList.map(item => <li key={occurrenceKey(item)}><button disabled={scheduleLocked} onClick={() => openPlanned(item)}><i className="schedule-color-bar" style={{ background: item.color }}/><span><time>{scheduleTime(item)}</time><strong>{item.title}</strong><small>{item.calendar_name}{item.read_only && ' · 只读'}</small></span><ChevronRight size={16}/></button></li>)}</ul>}
 </section></div></div>
 <PlannedComparisonPanel data={comparison.data} pending={comparison.isFetching} error={comparison.error} onRetry={() => void comparison.refetch()}/>
 {modal && <RecordModal record={modal.record} start={modal.record ? Date.parse(modal.record.start_at) : modal.start} end={modal.record ? Date.parse(modal.record.end_at) : modal.end} categories={categories.data} onClose={() => setModal(null)} onSaved={refresh}/>}
 {confirm && <SqueezeDialog label={(() => { const r = data.records.find(r => r.id === confirm.confirm_delete_record_id); return r ? `${localInput(r.start_at).replace('T', ' ')} 至 ${localInput(r.end_at).replace('T', ' ')}` : '被挤掉的相邻记录'; })()} onCancel={() => { setConfirm(null); setMessage('已取消，边界未保存'); }} onConfirm={() => { const b = confirm; setConfirm(null); void adjust(b); }}/>}
 </> : <div className="timewheel-loading" role="status">{categories.error || records.error ? '时间轮暂时无法显示，请重试。' : '正在读取时间轮…'}</div>}
 {editor && <EventModal key={editor.item ? occurrenceKey(editor.item) + ':' + (editor.scope ?? '') : 'create'} {...editor} sources={sources.data ?? []} busy={calendarBusy} failure={calendarError} onSave={savePlanned} onDelete={requestDeletePlanned} onClose={() => setEditor(null)}/>}
 {detail && <ReadOnlyDetailModal item={detail} onClose={() => setDetail(null)}/>}
 {scopeAction && <RecurrenceScopeDialog item={scopeAction.item} action={scopeAction.kind === 'edit' ? '编辑' : '删除'} busy={calendarBusy} failure={calendarError} onChoose={scope => { if (scopeAction.kind === 'delete') removePlanned(scopeAction.item, scope); else { setEditor({ item: scopeAction.item, scope, prefill: {} }); setScopeAction(null); } }} onClose={() => setScopeAction(null)}/>}
 {deleting && <CalendarDialog title="删除日程" busy={calendarBusy} onClose={() => setDeleting(null)}><p>确认删除「{deleting.title}」？</p>{calendarError && <p role="alert" className="feedback error">{calendarError}</p>}<div className="actions"><button className="danger" disabled={calendarBusy} onClick={() => removePlanned(deleting)}>确认删除</button><button disabled={calendarBusy} onClick={() => setDeleting(null)}>取消</button></div></CalendarDialog>}
 </section>;
}
