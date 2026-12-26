import { lazy, Suspense, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import DateInput from '../components/shared/DateInput';
import TimeWheelSvg from '../components/shared/TimeWheelSvg';
import type { Categories, Records, Selection } from '../api/timewheel';
import type { CalendarOccurrence } from '../api/calendar';
import type { OfflineIntentType } from '../api/sync';
import { clock, localDate, localInput, toWholeSecondIso } from '../lib/timewheel';
import { desktopNextEvent, desktopWheelDay, unrecordedMinutes } from './widgetModel';

const GlassLayer = lazy(() => import('../vendor/liquid-glass/glass-layer')
 .catch(() => ({ default: () => <></> })));
const DESKTOP_QUICK_GLASS_OPTICS = { light: 0.62, rim: 0.58, rimWidth: 0.55, bevel: 0.38, fresnel: 0.42, inner: 0.16, reflection: 0.42, shadow: 0.14, shadowOffset: 0.32 };

function QuickActivity({ name, color, disabled, onQuick, onLong, unrecorded = false }: { name: string; color: string; disabled: boolean; onQuick: () => void; onLong: () => void; unrecorded?: boolean }) {
 const press = useRef<{ x: number; y: number; long: boolean; moved: boolean; timer: ReturnType<typeof setTimeout> } | null>(null);
 const suppressClick = useRef(false);
 function cancel() { if (press.current) clearTimeout(press.current.timer); press.current = null; }
 useEffect(() => cancel, []);
 return <button data-glass-host="" data-glass-tempo="quick" className={'desktop-quick-activity' + (unrecorded ? ' is-unrecorded' : '')} style={{ '--activity-color': color } as CSSProperties} disabled={disabled}
  onPointerDown={e => { if (e.button !== 0) return; const box = e.currentTarget.getBoundingClientRect(); e.currentTarget.style.setProperty('--glow-x', (e.clientX - box.left) + 'px'); e.currentTarget.style.setProperty('--glow-y', (e.clientY - box.top) + 'px'); suppressClick.current = false; press.current = { x: e.clientX, y: e.clientY, long: false, moved: false, timer: setTimeout(() => { if (press.current && !press.current.moved) { press.current.long = true; onLong(); } }, 450) }; }}
  onPointerMove={e => { const p = press.current; if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > 8) { p.moved = true; clearTimeout(p.timer); } }}
  onPointerUp={() => { suppressClick.current = !!press.current?.long || !!press.current?.moved; cancel(); }}
  onPointerCancel={() => { suppressClick.current = true; cancel(); }} onPointerLeave={cancel}
  onClick={() => { if (suppressClick.current) { suppressClick.current = false; return; } onQuick(); }}
  onKeyDown={e => { if (e.key === 'Enter' && e.shiftKey) { e.preventDefault(); onLong(); } }}><Suspense fallback={null}><GlassLayer material="tinted" optics={DESKTOP_QUICK_GLASS_OPTICS} pressScale={0.96}/></Suspense><span>{name}</span></button>;
}
export default function DesktopWheelWidget({ snapshot, categories, occurrences, now, busy, onIntent, onHistory, onOpenCalendar, notice }: {
 snapshot: Records; categories: Categories; occurrences: CalendarOccurrence[]; now: number; busy: boolean;
 onIntent: (type: OfflineIntentType, payload: Record<string, unknown>) => Promise<boolean>;
 onHistory: () => void; onOpenCalendar: () => void; notice: (message: string) => void;
}) {
 const date = new Date(now);
 const day = localDate(date), offset = date.getTimezoneOffset();
 const [backfill, setBackfill] = useState<(Selection & { end: number; color: string }) | null>(null);
 const [redLineEnd, setRedLineEnd] = useState<number | null>(null);
 // A device timezone change can shift today's boundaries without changing its date.
 const { wheel, latestEnd } = useMemo(() => desktopWheelDay(snapshot, day), [snapshot, day, offset]);
 const unrecorded = unrecordedMinutes(wheel, day, now);
 const next = desktopNextEvent(occurrences, day, now);
 const activeTypes = categories.display_order.filter(type => !type.archived_at && !type.archived_with_category);
 const start = Math.max(snapshot.first_record_start_at ? Date.parse(snapshot.first_record_start_at) : now, latestEnd);
 useEffect(() => {
  if (!busy && redLineEnd !== null && (!snapshot.first_record_start_at || start >= redLineEnd || backfill)) {
   setRedLineEnd(null);
  }
 }, [busy, redLineEnd, snapshot.first_record_start_at, start, backfill]);
 function long(selection: Selection, color: string) {
  if (!snapshot.first_record_start_at) { notice('先单击一个活动开始记录'); return; }
  if (start >= now) { notice('占位期结束后可继续记录'); return; }
  setRedLineEnd(null);
  setBackfill({ ...selection, color, end: now });
 }
 async function quickSelect(selection: Selection) {
  if (redLineEnd !== null) {
   if (!snapshot.first_record_start_at || redLineEnd <= start) {
    setRedLineEnd(null);
    return;
   }
   const ok = await onIntent('timewheel.backfill', {
    activity_type_id: selection.activity_type_id,
    is_unrecorded: selection.is_unrecorded,
    end_at: toWholeSecondIso(Math.min(redLineEnd, now)),
   });
   if (ok) setRedLineEnd(null);
   return;
  }
  if (selection.is_unrecorded) {
   if (!snapshot.first_record_start_at) notice('先单击一个活动开始记录');
   else void onIntent('timewheel.mark_unrecorded', {});
   return;
  }
  void onIntent('timewheel.quick', { activity_type_id: selection.activity_type_id });
 }
 async function commit() {
  if (busy || !backfill || backfill.end <= start) return;
  const draft = backfill;
  setBackfill(null);
  const saved = await onIntent('timewheel.backfill', {
   activity_type_id: draft.activity_type_id, is_unrecorded: draft.is_unrecorded, end_at: toWholeSecondIso(draft.end),
  });
  if (!saved) setBackfill(draft);
 }
 return <section className="desktop-wheel-panel" aria-label="时间轮">
  <TimeWheelSvg day={day} now={now} records={wheel.records} categories={categories} anchor={snapshot.first_record_start_at} disabled={busy}
   plannedOccurrences={occurrences} onSelectPlanned={onOpenCalendar} onCreatePlanned={onOpenCalendar}
   onSelect={onHistory} onBoundary={onHistory}
   redLineEnd={redLineEnd}
   redLineMin={snapshot.first_record_start_at && start < now ? start : undefined}
   onRedLineChange={setRedLineEnd}
   backfill={backfill ? { start, end: backfill.end, color: backfill.color } : undefined}
   onBackfillEnd={ms => setBackfill(old => old ? { ...old, end: Math.max(start, Math.min(ms, now)) } : null)}/>
  <p className="desktop-unrecorded" data-testid="unrecorded">{unrecorded === null ? '单击第一个活动，开始今天的记录' : <>待记录 <span className="font-mono-time">{unrecorded}m</span></>}</p>
  {next && <button className="desktop-next-event" onClick={onOpenCalendar} data-testid="next-event"><span>{next.mode === 'in_progress' ? '正在进行' : `${next.minutes} 分钟后`} · {clock(next.occurrence.start_at!)}</span><strong>{next.occurrence.title}</strong></button>}
  {backfill ? <form className="desktop-backfill" onSubmit={e => { e.preventDefault(); void commit(); }}>
   <label>补录截至<DateInput disabled={busy} type="datetime-local" step="1" required min={localInput(start + 1000)} max={localInput(now)} value={localInput(backfill.end)} onChange={e => { const value = +new Date(e.target.value); if (Number.isFinite(value)) setBackfill({ ...backfill, end: value }); }}/></label>
   <small>点时间微调，或拖动圆盘选择终点</small><div><button type="submit" disabled={busy || backfill.end <= start}>确认补录</button><button type="button" onClick={() => setBackfill(null)}>取消</button></div>
  </form> : <>
   {redLineEnd !== null && <div className="desktop-red-line-banner"><span>红线终点 <strong className="font-mono-time">{clock(redLineEnd)}</strong></span><button type="button" disabled={busy} onClick={() => setRedLineEnd(null)}>恢复当前</button></div>}
   <div className="desktop-quick-grid" aria-label="快捷活动">
    {activeTypes.map(type => { const color = categories.categories.find(category => category.id === type.category_id)?.color ?? '#A79B8E'; return <QuickActivity key={type.id} name={type.name} color={color} disabled={busy} onQuick={() => void quickSelect({ activity_type_id: type.id, is_unrecorded: false })} onLong={() => long({ activity_type_id: type.id, is_unrecorded: false }, color)}/>; })}
    <QuickActivity name="未记录" color="#DADCE0" unrecorded disabled={busy} onQuick={() => void quickSelect({ activity_type_id: null, is_unrecorded: true })} onLong={() => long({ activity_type_id: null, is_unrecorded: true }, '#DADCE0')}/>
   </div>
   <p className="desktop-hint">单击记录 · 长按 / Shift+Enter 补录 · 拖动红线定终点</p>
  </>}
 </section>;
}
