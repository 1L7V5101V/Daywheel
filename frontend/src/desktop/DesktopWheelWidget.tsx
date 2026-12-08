import { useEffect, useRef, useState, type CSSProperties } from 'react';
import TimeWheelSvg from '../components/shared/TimeWheelSvg';
import type { Categories, Records, Selection } from '../api/timewheel';
import type { CalendarOccurrence } from '../api/calendar';
import type { OfflineIntentType } from '../api/sync';
import { clock, localDate, localInput, toWholeSecondIso } from '../lib/timewheel';
import { desktopNextEvent, unrecordedMinutes } from './widgetModel';

function QuickActivity({ name, color, disabled, onQuick, onLong, unrecorded = false }: { name: string; color: string; disabled: boolean; onQuick: () => void; onLong: () => void; unrecorded?: boolean }) {
 const press = useRef<{ x: number; y: number; long: boolean; moved: boolean; timer: ReturnType<typeof setTimeout> } | null>(null);
 const suppressClick = useRef(false);
 function cancel() { if (press.current) clearTimeout(press.current.timer); press.current = null; }
 useEffect(() => cancel, []);
 return <button className={'desktop-quick-activity' + (unrecorded ? ' is-unrecorded' : '')} style={{ '--activity-color': color } as CSSProperties} disabled={disabled}
  onPointerDown={e => { if (e.button !== 0) return; suppressClick.current = false; press.current = { x: e.clientX, y: e.clientY, long: false, moved: false, timer: setTimeout(() => { if (press.current && !press.current.moved) { press.current.long = true; onLong(); } }, 450) }; }}
  onPointerMove={e => { const p = press.current; if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > 8) { p.moved = true; clearTimeout(p.timer); } }}
  onPointerUp={() => { suppressClick.current = !!press.current?.long || !!press.current?.moved; cancel(); }}
  onPointerCancel={() => { suppressClick.current = true; cancel(); }} onPointerLeave={cancel}
  onClick={() => { if (suppressClick.current) { suppressClick.current = false; return; } onQuick(); }}
  onKeyDown={e => { if (e.key === 'Enter' && e.shiftKey) { e.preventDefault(); onLong(); } }}>{name}</button>;
}
export default function DesktopWheelWidget({ snapshot, categories, occurrences, now, busy, onIntent, onHistory, onOpenCalendar, notice }: {
 snapshot: Records; categories: Categories; occurrences: CalendarOccurrence[]; now: number; busy: boolean;
 onIntent: (type: OfflineIntentType, payload: Record<string, unknown>) => Promise<boolean>;
 onHistory: () => void; onOpenCalendar: () => void; notice: (message: string) => void;
}) {
 const day = localDate(new Date(now));
 const [backfill, setBackfill] = useState<(Selection & { end: number; color: string }) | null>(null);
 const unrecorded = unrecordedMinutes(snapshot, day, now);
 const next = desktopNextEvent(occurrences, day, now);
 const activeTypes = categories.display_order.filter(type => !type.archived_at && !type.archived_with_category);
 const start = Math.max(snapshot.first_record_start_at ? Date.parse(snapshot.first_record_start_at) : now, ...snapshot.records.filter(r => !r.deleted_at).map(r => Date.parse(r.end_at)));
 function long(selection: Selection, color: string) {
  if (!snapshot.first_record_start_at) { notice('先单击一个活动开始记录'); return; }
  if (start >= now) { notice('占位期结束后可继续记录'); return; }
  setBackfill({ ...selection, color, end: now });
 }
 async function commit() {
  if (backfill && backfill.end > start && await onIntent('timewheel.backfill', { activity_type_id: backfill.activity_type_id, is_unrecorded: backfill.is_unrecorded, end_at: toWholeSecondIso(backfill.end) })) setBackfill(null);
 }
 return <section className="desktop-wheel-panel" aria-label="时间轮">
  <TimeWheelSvg day={day} now={now} records={snapshot.records} categories={categories} anchor={snapshot.first_record_start_at} disabled={busy}
   plannedOccurrences={occurrences} onSelectPlanned={onOpenCalendar} onCreatePlanned={onOpenCalendar}
   onSelect={onHistory} onBoundary={onHistory}
   backfill={backfill ? { start, end: backfill.end, color: backfill.color } : undefined}
   onBackfillEnd={ms => setBackfill(old => old ? { ...old, end: Math.max(start, Math.min(ms, now)) } : null)}/>
  <p className="desktop-unrecorded" data-testid="unrecorded">{unrecorded === null ? '单击第一个活动，开始今天的记录' : <>待记录 <span className="font-mono-time">{unrecorded}m</span></>}</p>
  {next && <button className="desktop-next-event" onClick={onOpenCalendar} data-testid="next-event"><span>{next.mode === 'in_progress' ? '正在进行' : `${next.minutes} 分钟后`} · {clock(next.occurrence.start_at!)}</span><strong>{next.occurrence.title}</strong></button>}
  {backfill ? <form className="desktop-backfill" onSubmit={e => { e.preventDefault(); void commit(); }}>
   <label>补录截至<input type="datetime-local" step="1" required min={localInput(start + 1000)} max={localInput(now)} value={localInput(backfill.end)} onChange={e => { const value = +new Date(e.target.value); if (Number.isFinite(value)) setBackfill({ ...backfill, end: value }); }}/></label>
   <small>拖动圆盘选择结束时间</small><div><button type="submit" disabled={busy || backfill.end <= start}>确认补录</button><button type="button" onClick={() => setBackfill(null)}>取消</button></div>
  </form> : <>
   <div className="desktop-quick-grid" aria-label="快捷活动">
    {activeTypes.map(type => { const color = categories.categories.find(category => category.id === type.category_id)?.color ?? '#A79B8E'; return <QuickActivity key={type.id} name={type.name} color={color} disabled={busy} onQuick={() => void onIntent('timewheel.quick', { activity_type_id: type.id })} onLong={() => long({ activity_type_id: type.id, is_unrecorded: false }, color)}/>; })}
    <QuickActivity name="未记录" color="#DADCE0" unrecorded disabled={busy} onQuick={() => { if (!snapshot.first_record_start_at) notice('先单击一个活动开始记录'); else void onIntent('timewheel.mark_unrecorded', {}); }} onLong={() => long({ activity_type_id: null, is_unrecorded: true }, '#DADCE0')}/>
   </div>
   <p className="desktop-hint">单击记录 · 长按 / Shift+Enter 补录</p>
  </>}
 </section>;
}
