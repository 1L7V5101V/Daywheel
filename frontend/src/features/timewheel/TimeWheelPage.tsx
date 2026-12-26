import Button from '../../components/shared/Button';
import { useDialogClose } from '../../components/shared/motion';
import Dialog from '../../components/shared/Dialog';
import DateNavigation from '../../components/shared/DateNavigation';
import DateInput from '../../components/shared/DateInput';
import { lazy, memo, Suspense, useEffect, useRef, useState, type CSSProperties } from 'react';
import { Bell, ChevronRight, Equal } from 'lucide-react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { timewheelApi, type ActivityType, type Boundary, type RecordInput, type Records, type Selection } from '../../api/timewheel';
import type { OfflineIntentType } from '../../api/sync';
import { previewOnlineTimewheelWrite } from '../../desktop/offlineQueue';
import { ApiError, queryClient } from '../../api/client';
import { LoadError } from '../../components/shared/Feedback';
import TimeWheelSvg from '../../components/shared/TimeWheelSvg';
import type { WheelSegment } from '../../components/shared/timewheelGeometry';
import { splitDay } from '../../components/shared/timewheelGeometry';
import { clock, dayRange, duration, localDate, localInput, toWholeSecondIso } from '../../lib/timewheel';
import { selectedDate } from '../../lib/calendar';
import TimeWheelHeader from './TimeWheelHeader';
import RecordModal from './RecordModal';
import { calendarApi, type CalendarOccurrence } from '../../api/calendar';
import { upcomingAndTodayEvents } from '../../components/shared/timewheelOuterRing';
import { computeRescheduledRange, occurrenceKey } from '../../lib/calendarGrid';
import { useCalendarEventEditor } from '../calendar/useCalendarEventEditor';
import ComparisonPanel from './PlannedComparisonPanel';
import DailyStatsCard from './DailyStatsCard';
const PlannedComparisonPanel = memo(ComparisonPanel);

function calendarQueries(date: string, tz: string) {
    const [from, to] = dayRange(date).map(toWholeSecondIso);
    return {
        events: { queryKey: ['calendar', 'events', from, to, tz], queryFn: () => calendarApi.events({ from, to, tz }) },
        comparison: { queryKey: ['calendar', 'comparison', date, tz], queryFn: () => calendarApi.comparison({ date, tz }) },
    };
}

const GlassLayer = lazy(() => import('../../vendor/liquid-glass/glass-layer')
    .catch(() => ({ default: () => <></> })));
const QUICK_GLASS_OPTICS = { light: 0.62, rim: 0.58, rimWidth: 0.55, bevel: 0.38, fresnel: 0.42, inner: 0.16, reflection: 0.42, shadow: 0.14, shadowOffset: 0.32 };
function QuickButton({ type, disabled, color, onQuick, onLong, onMove, before, after }: {
    type: ActivityType;
    disabled: boolean;
    color: string;
    onQuick: () => void;
    onLong: () => void;
    onMove: (id: string, target: string) => void;
    before?: string; after?: string;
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
    return <button disabled={disabled} data-glass-host="" data-glass-tempo="quick" onClick={e => { if (e.detail === 0 && !gesture.current)
        onQuick(); }} className={'quick-activity' + (sorting ? ' sorting' : '')} style={{ '--activity-color': color } as CSSProperties} data-activity-id={type.id} aria-keyshortcuts="Enter Shift+Enter Alt+ArrowLeft Alt+ArrowRight" onKeyDown={e => { if (e.altKey && type.id !== 'unrecorded' && ['ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown'].includes(e.key)) { e.preventDefault(); const target = ['ArrowLeft', 'ArrowUp'].includes(e.key) ? before : after; if (target) onMove(type.id, target); return; } if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        if (e.shiftKey)
            onLong();
        else
            onQuick();
    } }} onPointerDown={e => { if (e.button !== 0)
        return; const box = e.currentTarget.getBoundingClientRect(); e.currentTarget.style.setProperty('--glow-x', (e.clientX - box.left) + 'px'); e.currentTarget.style.setProperty('--glow-y', (e.clientY - box.top) + 'px'); const handle = (e.target as Element).closest('[data-sort-handle]'); e.currentTarget.setPointerCapture(e.pointerId); const g = { x: e.clientX, y: e.clientY, id: e.pointerId, mode: handle ? 'sort' : 'press' as 'press' | 'long' | 'sort', timer: setTimeout(() => { if (gesture.current?.mode === 'press') {
            gesture.current.mode = 'long';
            onLong();
        } }, 450) }; gesture.current = g; if (handle) { clearTimeout(g.timer); setSorting(true); } }} onPointerMove={e => { const g = gesture.current; if (g && g.mode === 'press' && Math.hypot(e.clientX - g.x, e.clientY - g.y) > 8) {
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
 <Suspense fallback={null}><GlassLayer material="tinted" optics={QUICK_GLASS_OPTICS} pull={!sorting}/></Suspense><span>{type.name}</span>{type.id !== 'unrecorded' && <span className="quick-sort-handle" data-sort-handle title="拖动排序" aria-hidden="true"><Equal size={16} strokeWidth={1.5}/></span>}</button>;
}
function SqueezeDialog({ onConfirm, onCancel: closeImmediately, label }: {
    onConfirm: () => void;
    onCancel: () => void;
    label: string;
}) { const ref = useRef<HTMLDialogElement>(null); const onCancel = useDialogClose(ref, closeImmediately); useEffect(() => { ref.current?.showModal(); }, []); return <Dialog onDismiss={onCancel} ref={ref} onCancel={event => { event.preventDefault(); onCancel(); }} aria-labelledby="squeeze-title"><h2 id="squeeze-title">删除被挤掉的记录？</h2><p>{label}</p><p>确认后将删除该记录并保存边界调整。取消会恢复拖动前的状态。</p><div className="actions"><button className="danger" onClick={onConfirm}>确认删除并保存</button><button onClick={onCancel}>取消调整</button></div></Dialog>; }
export default function TimeWheelPage() {
    const [searchParams, setSearchParams] = useSearchParams();
    const day = selectedDate(searchParams.toString(), localDate());
    const setDay = (value: string) => { const next = new URLSearchParams(searchParams); next.set('date', value); setSearchParams(next); };
    const [now, setNow] = useState(Date.now());
    const [saving, setSaving] = useState(false);
    const [gap, setGap] = useState<{ day: string; anchor: number; segment: WheelSegment }>();
    const busy = saving || gap?.day === day;
    const [preview, setPreview] = useState<(Records & { day: string }) | null>(null);
    const [pendingOrder, setPendingOrder] = useState<string[]>();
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
    const [redLineEnd, setRedLineEnd] = useState<number | null>(null);
    const categories = useQuery({ queryKey: ['timewheel', 'categories'], queryFn: () => timewheelApi.categories(true), staleTime: 30_000 });
    const [start, end] = dayRange(day);
    const records = useQuery({ queryKey: ['timewheel', 'records', day], queryFn: async () => ({ ...await timewheelApi.records(start, end), day }), refetchInterval: 30000, staleTime: 30_000, placeholderData: keepPreviousData });
    const data = preview && preview.day === records.data?.day ? preview : records.data;
    const displayDay = data?.day ?? day;
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    // Fetch all three resources in parallel while the old wheel and its schedule stay together.
    useEffect(() => {
        if (day === displayDay) return;
        const next = calendarQueries(day, tz);
        void queryClient.prefetchQuery(next.events);
        void queryClient.prefetchQuery(next.comparison);
    }, [day, displayDay, tz]);
    const queries = calendarQueries(displayDay, tz);
    const sources = useQuery({ queryKey: ['calendar', 'sources'], queryFn: calendarApi.calendars });
    const calendarEvents = useQuery({ ...queries.events, placeholderData: keepPreviousData });
    const comparison = useQuery({ ...queries.comparison, refetchInterval: 30_000, placeholderData: keepPreviousData });
    const eventEditor = useCalendarEventEditor({ sources: sources.data ?? [], disabled: busy || !!backfill || !!confirm || records.isPlaceholderData || calendarEvents.isPlaceholderData });
    const plannedOccurrences = eventEditor.preview(calendarEvents.data?.occurrences ?? []);
    const calendarBusy = eventEditor.busy, writable = eventEditor.canCreate;
    const scheduleLocked = eventEditor.locked || busy || !!backfill || !!confirm || records.isPlaceholderData || calendarEvents.isPlaceholderData;
    // Keep the previous day's list intact until its replacement has arrived.
    const scheduleDay = calendarEvents.isPlaceholderData && calendarEvents.data ? localDate(new Date(calendarEvents.data.range_start)) : displayDay;
    const { todayList, highlight } = upcomingAndTodayEvents(plannedOccurrences, scheduleDay, now, tz);
    const scheduleTime = (item: CalendarOccurrence) => item.is_all_day ? '全天' : `${clock(item.start_at!)}–${clock(item.end_at!)}`;
    function openPlanned(item: CalendarOccurrence) {
        if (scheduleLocked) return;
        eventEditor.open(item);
    }
    function createPlanned(prefill = { startMin: 540, endMin: 600 }) {
        if (!writable || scheduleLocked) return;
        eventEditor.create({ is_all_day: false, ...computeRescheduledRange({ targetDay: displayDay, ...prefill, timeZone: tz }) });
    }
    useEffect(() => {
        let timer: ReturnType<typeof setInterval> | undefined;
        const update = () => setNow(Date.now());
        const sync = () => {
            clearInterval(timer);
            if (document.hidden) return;
            update();
            timer = setInterval(update, 1000);
        };
        sync();
        document.addEventListener('visibilitychange', sync);
        return () => { clearInterval(timer); document.removeEventListener('visibilitychange', sync); };
    }, []);
    useEffect(() => { if (!message || failed) return; const timer = setTimeout(() => setMessage(''), 2500); return () => clearTimeout(timer); }, [message, failed]);
    async function run(fn: () => Promise<unknown>) { if (lock.current)
        return; lock.current = true; setSaving(true); setMessage(''); setFailed(false); try {
        const result = await fn();
        if (result === false) return false;
        // Invalidation alone could reuse the first, pre-save read when there is no cached data yet.
        const comparisons = { queryKey: ['calendar', 'comparison'] };
        void queryClient.cancelQueries(comparisons).then(() => queryClient.invalidateQueries(comparisons));
        await queryClient.invalidateQueries({ queryKey: ['timewheel'] });
        setMessage('已保存');
        return true;
    }
    catch (e) {
        setFailed(true);
        setMessage(e instanceof Error ? e.message : '未保存：请求失败');
        return false;
    }
    finally {
        setPreview(null);
        setPendingOrder(undefined);
        lock.current = false;
        setSaving(false);
    } }
    async function saveManualRecord(id: string | undefined, body: RecordInput | null) {
        return await run(() => {
            const base = records.data;
            if (base) {
                const remaining = base.records.filter(record => record.id !== id);
                if (!body) setPreview({ ...base, records: remaining });
                else if (!remaining.some(record => !record.deleted_at && Date.parse(record.start_at) < Date.parse(body.end_at) && Date.parse(record.end_at) > Date.parse(body.start_at))) {
                    const pending = { ...body, id: id ?? 'offline:saving:manual', note: body.note ?? '', deleted_at: null, is_placeholder: false };
                    setPreview({ ...base, records: [...remaining, pending], first_record_start_at: base.first_record_start_at ?? body.start_at });
                }
            }
            if (!body && id) return timewheelApi.deleteRecord(id);
            if (body) return id ? timewheelApi.patchRecord(id, body) : timewheelApi.createRecord(body);
            return Promise.resolve(false);
        }) === true;
    }
    function saveRecordIntent(type: OfflineIntentType, payload: Record<string, unknown>, save: () => Promise<unknown>, rollback?: () => void) {
        void run(() => {
            const base = records.data;
            if (base) {
                const at = Date.now();
                setNow(at);
                setPreview({ ...previewOnlineTimewheelWrite(base, type, payload, at), day: base.day });
            }
            return save().catch(error => { rollback?.(); throw error; });
        });
    }
    const types = categories.data?.display_order.filter(t => !t.archived_at).sort((a, b) =>
        pendingOrder ? pendingOrder.indexOf(a.id) - pendingOrder.indexOf(b.id) : a.display_order - b.display_order) ?? [];
    const colorFor = (t: ActivityType) => categories.data?.categories.find(c => c.id === t.category_id)?.color ?? '#A79B8E';
    const confirmed = records.data;
    const fixedStart = confirmed?.first_record_start_at
        ? Math.max(Date.parse(confirmed.first_record_start_at), confirmed.latest_record_end_at ? Date.parse(confirmed.latest_record_end_at) : 0)
        : undefined;
    useEffect(() => { setRedLineEnd(null); }, [displayDay]);
    useEffect(() => {
        if (redLineEnd === null) return;
        if (displayDay !== localDate(new Date(now)) || fixedStart === undefined || fixedStart >= redLineEnd) {
            setRedLineEnd(null);
        }
    }, [redLineEnd, displayDay, now, fixedStart]);
    function begin(t?: ActivityType) { const data = records.data; if (!data)
        return; const anchor = data.first_record_start_at; const latest = data.latest_record_end_at; if (!anchor) {
        setFailed(true);
        setMessage('先单击一个活动开始记录');
        return;
    } const fixed = Date.parse(latest ?? anchor); if (fixed > now) {
        setFailed(true);
        setMessage(clock(fixed) + ' 后可继续记录');
        return;
    } setRedLineEnd(null); setBackfill({ selection: { activity_type_id: t?.id ?? null, is_unrecorded: !t }, start: fixed, end: now, color: t ? colorFor(t) : 'var(--unrecorded, var(--gray))', name: t?.name ?? '未记录' }); }
    function handleQuick(t: ActivityType) {
        if (redLineEnd !== null) {
            if (fixedStart === undefined || redLineEnd <= fixedStart) {
                setRedLineEnd(null);
                return;
            }
            const payload = {
                activity_type_id: t.id === 'unrecorded' ? null : t.id,
                is_unrecorded: t.id === 'unrecorded',
                end_at: toWholeSecondIso(Math.min(redLineEnd, Date.now())),
            };
            saveRecordIntent('timewheel.backfill', payload, async () => {
                await timewheelApi.backfill(payload);
                setRedLineEnd(null);
            });
            return;
        }
        if (t.id === 'unrecorded') saveRecordIntent('timewheel.mark_unrecorded', {}, timewheelApi.markUnrecorded);
        else saveRecordIntent('timewheel.quick', { activity_type_id: t.id }, () => timewheelApi.quick(t.id));
    }
    function submitBackfill(ms: number) {
        if (!backfill || lock.current) return;
        const draft = { ...backfill, end: ms };
        const payload = { ...draft.selection, end_at: toWholeSecondIso(Math.min(ms, Date.now())) };
        setBackfill(null);
        saveRecordIntent('timewheel.backfill', payload, () => timewheelApi.backfill(payload), () => setBackfill(draft));
    }
    async function adjust(body: Boundary) { await run(async () => { try {
        const base = records.data;
        if (base) {
            const left = base.records.find(record => record.id === body.left_record_id);
            const right = base.records.find(record => record.id === body.right_record_id);
            const end = Date.parse(body.new_boundary_at);
            const squeezed = left && Date.parse(left.start_at) === end ? left : right && Date.parse(right.end_at) === end ? right : undefined;
            if (!squeezed || squeezed.id === body.confirm_delete_record_id) {
                setPreview({ ...base, records: base.records.filter(record => record !== squeezed).map(record =>
                    record === left ? { ...record, end_at: body.new_boundary_at, is_placeholder: false } :
                    record === right ? { ...record, start_at: body.new_boundary_at, is_placeholder: false } : record) });
            }
        }
        await timewheelApi.adjustBoundary(body);
    }
    catch (e) {
        if (e instanceof ApiError && e.detail?.code === 'SQUEEZE_DELETE_CONFIRM_REQUIRED') {
            setConfirm({ ...body, confirm_delete_record_id: String(e.detail.target_record_id) });
            return false;
        }
        throw e;
    } }); }
    function openSegment(segment: WheelSegment) {
        if (!data) return;
        setMessage(''); setFailed(false);
        if (segment.record) { setModal(segment); return; }
        const anchor = data.first_record_start_at;
        if (!anchor) return;
        // Only a gap clipped by midnight needs neighbours outside the loaded day.
        if ((segment.start > start || segment.start === Date.parse(anchor)) && segment.end < end) {
            setModal({ start: segment.start, end: segment.end === now ? Date.now() : segment.end });
            return;
        }
        setGap({ day, anchor: Date.parse(anchor), segment });
    }
    useEffect(() => {
        if (!gap) return;
        if (gap.day !== day) { setGap(undefined); return; }
        let current = true;
        void timewheelApi.records(gap.anchor, Date.now()).then(({ records }) => {
            if (!current) return;
            let start = gap.anchor, end = Date.now();
            for (const record of records) {
                if (record.deleted_at) continue;
                const from = Date.parse(record.start_at), to = Date.parse(record.end_at);
                if (to <= gap.segment.start) start = Math.max(start, to);
                if (from >= gap.segment.end) end = Math.min(end, from);
            }
            setModal({ start, end });
        }).catch(error => {
            if (!current) return;
            setFailed(true);
            setMessage(error instanceof Error ? error.message : '无法读取相邻记录，请重试。');
        }).finally(() => { if (current) setGap(undefined); });
        return () => { current = false; };
    }, [gap, day]);
    function moveDay(delta: number) { const d = new Date(day + 'T12:00:00'); d.setDate(d.getDate() + delta); setDay(localDate(d)); }
    const total = splitDay(data?.records ?? [], displayDay, data?.first_record_start_at ?? null, now).filter(s => s.record && !s.record.is_unrecorded).reduce((n, s) => n + s.end - s.start, 0);
    const unrecorded = { id: 'unrecorded', name: '未记录' } as ActivityType;
    return <section className="timewheel-page" aria-busy={busy || calendarBusy || records.isFetching}><TimeWheelHeader description="我已经做了什么" controls={<DateNavigation value={day} label="选择日期" current={localDate()} onChange={setDay} onPrevious={() => moveDay(-1)} onNext={() => moveDay(1)} nextDisabled={day >= localDate()}/>}/>
 {(categories.error || records.error) && <LoadError error={categories.error ?? records.error!} retry={() => { void categories.refetch(); void records.refetch(); }}/>}
 {sources.error && <LoadError error={sources.error} retry={() => void sources.refetch()}/>}
 {calendarEvents.error && <LoadError error={calendarEvents.error} retry={() => void calendarEvents.refetch()}/>}
 {eventEditor.feedback}

 {data && categories.data ? <><div className="timewheel-layout"><div><TimeWheelSvg day={displayDay} now={now} records={data.records} categories={categories.data} anchor={data.first_record_start_at} disabled={busy || calendarBusy || !!confirm || records.isPlaceholderData} plannedOccurrences={plannedOccurrences} onSelectPlanned={openPlanned} onCreatePlanned={writable ? createPlanned : undefined} backfill={backfill ?? undefined} onBackfillEnd={(ms, commit) => { if (commit)
        void submitBackfill(ms);
    else
        setBackfill(b => b && b.end !== ms ? { ...b, end: ms } : b); }} redLineEnd={redLineEnd} redLineMin={fixedStart} onRedLineChange={setRedLineEnd} onSelect={openSegment} onBoundary={b => void adjust(b)}/><p className="day-total">当天已记录 <span className="font-mono-time">{duration(total)}</span></p></div>
 <div className="quick-panel">
 <h2>快速记录</h2>
 {highlight && <button className="schedule-highlight" disabled={scheduleLocked} onClick={() => openPlanned(highlight.occurrence)}><span className="schedule-highlight-heading"><span><Bell size={15}/>{highlight.mode === 'upcoming' ? '即将开始' : '进行中'}</span><span>{highlight.minutes} 分钟{highlight.mode === 'upcoming' ? '后开始' : '后结束'}</span></span><strong>{highlight.occurrence.title}</strong><small>{scheduleTime(highlight.occurrence)} · {highlight.occurrence.calendar_name}</small></button>}
 {redLineEnd !== null && !backfill && fixedStart !== undefined && <div className="red-line-banner"><span>红线结束时间 <strong className="font-mono-time">{clock(redLineEnd)}</strong>（时长 {duration(Math.max(0, redLineEnd - fixedStart))}），点击下方活动新增</span><button type="button" className="red-line-reset" disabled={busy} onClick={() => setRedLineEnd(null)}>恢复当前时间</button></div>}
 {types.length === 0 && <p>还没有活动，先到<Link to="/settings">设置</Link>添加一个。</p>}<div className="quick-grid">{[...types, unrecorded].map((t, index) => <QuickButton before={types[index - 1]?.id} after={types[index + 1]?.id} key={t.id} type={t} disabled={busy || !!backfill || !!confirm || records.isPlaceholderData} color={t.id === 'unrecorded' ? 'var(--unrecorded, var(--gray))' : colorFor(t)} onQuick={() => handleQuick(t)} onLong={() => begin(t.id === 'unrecorded' ? undefined : t)} onMove={(id, target) => { const order = types.map(t => t.id); const from = order.indexOf(id), to = order.indexOf(target); if (from < 0 || to < 0)
        return; order.splice(to, 0, ...order.splice(from, 1)); void run(() => { setPendingOrder(order); return timewheelApi.displayOrder(order.map((id, display_order) => ({ id, display_order }))); }); }}/>)}</div>
 {backfill && <div className="backfill-panel"><h3>补录 · {backfill.name}</h3><p className="font-mono-time">固定起点 {localInput(backfill.start).replace('T', ' ')}</p><p className="hint">拖动圆盘结束线并松手保存，或切换日期选择跨日终点。</p><label>结束日期与时间<DateInput type="datetime-local" step="1" min={localInput(backfill.start)} max={localInput(now)} value={localInput(backfill.end)} onChange={e => { const ms = Date.parse(e.target.value); if (Number.isFinite(ms))
        setBackfill({ ...backfill, end: Math.max(backfill.start, Math.min(now, ms)) }); }}/></label><div className="actions"><Button disabled={busy || backfill.end <= backfill.start} onClick={() => void submitBackfill(backfill.end)}>确认补录</Button><button onClick={() => setBackfill(null)}>取消</button></div></div>}
 {message ? <p role={failed ? 'alert' : 'status'} className={'feedback action-toast' + (failed ? ' error' : '')}>{message}</p> : busy && <p role="status" className="feedback action-toast action-toast-delayed">{saving ? '正在保存…' : '正在读取相邻记录…'}</p>}
 <section className="wheel-schedules" aria-busy={calendarEvents.isFetching} aria-labelledby="wheel-schedules-title"><header><h2 id="wheel-schedules-title">{scheduleDay === localDate(new Date(now)) ? '今日日程' : '当日日程'}</h2><Button disabled={!writable || scheduleLocked} onClick={() => createPlanned()}>+ 添加日程</Button></header>
 {calendarEvents.isPending && !calendarEvents.data ? <p className="schedule-empty" role="status">正在读取日程…</p> : todayList.length === 0 ? <p className="schedule-empty">{calendarEvents.error ? '日程暂时无法显示，请重试。' : '当天还没有日程。'}</p> : <ul className="wheel-schedule-list">{todayList.map(item => <li key={occurrenceKey(item)}><button disabled={scheduleLocked} onClick={() => openPlanned(item)}><i className="schedule-color-bar" style={{ background: item.color }}/><span><time>{scheduleTime(item)}</time><strong>{item.title}</strong><small>{item.calendar_name}{item.read_only && ' · 只读'}</small></span><ChevronRight size={16}/></button></li>)}</ul>}
 </section></div></div>
 <DailyStatsCard day={displayDay} now={now} records={data.records} categories={categories.data} anchor={data.first_record_start_at}/>
 <PlannedComparisonPanel data={comparison.data} pending={comparison.isFetching} error={comparison.error} onRetry={comparison.refetch}/>
 {modal && <RecordModal record={modal.record} start={modal.record ? Date.parse(modal.record.start_at) : modal.start} end={modal.record ? Date.parse(modal.record.end_at) : modal.end} categories={categories.data} onClose={() => setModal(null)} onSave={saveManualRecord} failure={failed ? message : ''}/>}
 {confirm && <SqueezeDialog label={(() => { const r = data.records.find(r => r.id === confirm.confirm_delete_record_id); return r ? `${localInput(r.start_at).replace('T', ' ')} 至 ${localInput(r.end_at).replace('T', ' ')}` : '被挤掉的相邻记录'; })()} onCancel={() => { setConfirm(null); setMessage('已取消，边界未保存'); }} onConfirm={() => { const b = confirm; setConfirm(null); void adjust(b); }}/>}
 </> : <div className="timewheel-loading" role="status">{categories.error || records.error ? '时间轮暂时无法显示，请重试。' : '正在读取时间轮…'}</div>}
 {eventEditor.dialogs}
 </section>;
}
