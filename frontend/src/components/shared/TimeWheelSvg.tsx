import { useRef, useState, useEffect } from 'react';
import type { ActivityRecord, Categories, Boundary } from '../../api/timewheel';
import { clock, dayRange, duration, localDate, toWholeSecondIso } from '../../lib/timewheel';
import { splitDay, type WheelSegment } from './timewheelGeometry';
interface Props {
    day: string;
    now: number;
    records: ActivityRecord[];
    categories: Categories;
    anchor: string | null;
    disabled?: boolean;
    plannedSegments?: readonly {
        start_at: string;
        end_at: string;
        color: string;
    }[];
    backfill?: {
        start: number;
        end: number;
        color: string;
    };
    onBackfillEnd?: (ms: number, commit: boolean) => void;
    onSelect: (s: WheelSegment) => void;
    onBoundary: (b: Boundary) => void;
}
const point = (angle: number, r = 170) => ({ x: 210 + Math.sin(angle) * r, y: 210 - Math.cos(angle) * r });
function wedge(a: number, b: number) { const p = point(a), q = point(b); if (b - a >= Math.PI * 2 - .00001)
    return 'M210 40 A170 170 0 1 1 209.999 40 L210 210Z'; return `M210 210 L${p.x} ${p.y} A170 170 0 ${b - a > Math.PI ? 1 : 0} 1 ${q.x} ${q.y}Z`; }
export default function TimeWheelSvg({ day, now, records, categories, anchor, disabled, backfill, onBackfillEnd, onSelect, onBoundary }: Props) {
    const svg = useRef<SVGSVGElement>(null);
    const [drag, setDrag] = useState<{
        left?: ActivityRecord;
        right?: ActivityRecord;
        low: number;
        high: number;
        value: number;
    } | null>(null);
    const dragRef = useRef(drag);
    const suppress = useRef(false);
    const [tip, setTip] = useState<WheelSegment | null>(null);
    useEffect(() => { setDrag(null); dragRef.current = null; setTip(null); }, [day]);
    const [start, end] = dayRange(day);
    const angle = (ms: number) => { const d = new Date(ms); return (d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds()) / 86400 * Math.PI * 2; };
    const at = (ms: number) => ms === end ? Math.PI * 2 : angle(ms);
    const preview = records.map(r => drag ? { ...r, ...(r.id === drag.left?.id ? { end_at: toWholeSecondIso(drag.value) } : {}), ...(r.id === drag.right?.id ? { start_at: toWholeSecondIso(drag.value) } : {}) } : r);
    const segments = splitDay(preview, day, anchor, now);
    const lookup = (r: ActivityRecord) => { for (const c of categories.categories) {
        const t = c.types.find(t => t.id === r.activity_type_id);
        if (t)
            return { name: t.name, color: c.color };
    } return { name: '已归档活动', color: '#B6B7BA' }; };
    function value(e: React.PointerEvent<SVGSVGElement>) { const rect = svg.current!.getBoundingClientRect(); let a = Math.atan2((e.clientX - rect.left) / rect.width * 420 - 210, 210 - (e.clientY - rect.top) / rect.height * 420); if (a < 0)
        a += 2 * Math.PI; const sec = Math.round(a / (Math.PI * 2) * 1440) * 60; const d = new Date(start); d.setSeconds(sec); const reference = dragRef.current?.value ?? (backfill ? Math.max(start, Math.min(end, backfill.end)) : +d); const candidate = +d; const nearest = [candidate, candidate + (end - start), candidate - (end - start)].sort((a, b) => Math.abs(a - reference) - Math.abs(b - reference))[0]; return Math.min(now, Math.max(start, Math.min(end, nearest))); }
    const boundaries = records.filter(r => !r.deleted_at).flatMap(r => ['start', 'end'].flatMap(side => { const ms = Date.parse(side === 'start' ? r.start_at : r.end_at); if (ms <= start || ms >= end || ms > now)
        return []; const left = side === 'end' ? r : records.find(x => x.end_at === r.start_at); const right = side === 'start' ? r : records.find(x => x.start_at === r.end_at); if (side === 'start' && left)
        return []; const low = left ? Date.parse(left.start_at) : Math.max(anchor ? Date.parse(anchor) : start, ...records.filter(x => Date.parse(x.end_at) <= ms && x.id !== r.id).map(x => Date.parse(x.end_at))); const high = Math.min(now, right ? Date.parse(right.end_at) : Math.min(now, ...records.filter(x => Date.parse(x.start_at) >= ms && x.id !== r.id).map(x => Date.parse(x.start_at)))); return [{ ms, left, right, low, high }]; }));
    return <div className="wheel-wrap"><svg ref={svg} viewBox="0 0 420 420" className="timewheel-svg" aria-label={`${day} 24 小时时间轮`} onPointerMove={e => { if (disabled)
        return; if (dragRef.current) {
        const next = { ...dragRef.current, value: Math.max(dragRef.current.low, Math.min(dragRef.current.high, value(e))) };
        dragRef.current = next;
        setDrag(next);
    }
    else if (backfill && e.buttons)
        onBackfillEnd?.(Math.max(backfill.start, Math.min(now, value(e))), false); }} onPointerDown={e => { if (backfill && !disabled) {
        e.currentTarget.setPointerCapture(e.pointerId);
        onBackfillEnd?.(Math.max(backfill.start, value(e)), false);
    } }} onPointerUp={e => { if (dragRef.current) {
        const d = dragRef.current;
        dragRef.current = null;
        setDrag(null);
        suppress.current = true;
        setTimeout(() => { suppress.current = false; }, 0);
        onBoundary({ left_record_id: d.left?.id, right_record_id: d.right?.id, new_boundary_at: toWholeSecondIso(d.value) });
    }
    else if (backfill && !disabled)
        onBackfillEnd?.(Math.max(backfill.start, value(e)), true); }} onPointerCancel={() => { dragRef.current = null; setDrag(null); }}>
 <circle cx="210" cy="210" r="170" fill="var(--surface)" stroke="var(--line)"/>
 {segments.map((s, i) => { const info = s.record && !s.record.is_unrecorded ? lookup(s.record) : null; const a = at(s.start), b = at(s.end); const p = point((a + b) / 2, 118); return <g key={s.record?.id ?? 'gap' + i}><path d={wedge(a, b)} fill={info?.color ?? '#B6B7BA'} stroke="var(--bg)" strokeWidth="1" tabIndex={disabled ? -1 : 0} role="button" aria-label={info ? `${info.name} ${clock(s.start)} 至 ${clock(s.end)}` : s.record ? '编辑未记录' : '新增空缺记录'} onMouseEnter={() => setTip(info ? s : null)} onMouseLeave={() => setTip(null)} onClick={() => { if (suppress.current) {
        suppress.current = false;
        return;
    } if (!disabled && !backfill)
        onSelect(s); }} onKeyDown={e => { if (e.key === 'Enter' && !disabled && !backfill)
        onSelect(s); }}>{info && <title>{`${info.name} ${clock(s.record!.start_at)}–${clock(s.record!.end_at)} ${duration(Date.parse(s.record!.end_at) - Date.parse(s.record!.start_at))}`}</title>}</path>{info && b - a > .24 && <text x={p.x} y={p.y} textAnchor="middle" className="wheel-label" pointerEvents="none">{info.name}</text>}</g>; })}
 {backfill && Math.min(end, backfill.end) > Math.max(start, backfill.start) && <path d={wedge(at(Math.max(start, backfill.start)), at(Math.min(end, backfill.end)))} fill={backfill.color} opacity=".6" stroke="var(--focus)" strokeWidth="2" pointerEvents="none"/>}
 {Array.from({ length: 24 }, (_, h) => { const p = point(h / 24 * Math.PI * 2, 193); return <text key={h} x={p.x} y={p.y + 4} textAnchor="middle" className="wheel-hour">{String(h).padStart(2, '0')}</text>; })}
 {!disabled && !backfill && boundaries.map(b => { const p = point(at(b.ms), 166); return <circle key={b.ms} cx={p.x} cy={p.y} r="9" className="boundary-handle" aria-label={`拖动 ${clock(b.ms)} 边界`} onPointerDown={e => { e.preventDefault(); e.stopPropagation(); svg.current!.setPointerCapture(e.pointerId); const d = { ...b, value: b.ms }; dragRef.current = d; setDrag(d); }}/>; })}
 {backfill && backfill.end >= start && backfill.end <= end && (() => { const p = point(at(backfill.end)); return <line x1="210" y1="210" x2={p.x} y2={p.y} stroke="var(--focus)" strokeWidth="4"/>; })()}
 {day === localDate(new Date(now)) && (() => { const p = point(angle(now)); return <line x1="210" y1="210" x2={p.x} y2={p.y} stroke="#bb5558" strokeWidth="2" strokeDasharray="5 4" pointerEvents="none"/>; })()}<circle cx="210" cy="210" r="4" fill="var(--text)"/>
 </svg><div className="wheel-detail" aria-live="polite">{drag ? <>{clock(drag.value)} · {drag.left && duration(drag.value - Date.parse(drag.left.start_at))} / {drag.right && duration(Date.parse(drag.right.end_at) - drag.value)}</> : tip?.record ? <>{lookup(tip.record).name} <span className="font-mono-time">{clock(tip.record.start_at)}–{clock(tip.record.end_at)}</span> · {duration(Date.parse(tip.record.end_at) - Date.parse(tip.record.start_at))}</> : null}</div></div>;
}
