import { useRef, useState, useEffect, useLayoutEffect, useMemo } from 'react';
import { motionAllowed } from './motion';
import type { ActivityRecord, Categories, Boundary } from '../../api/timewheel';
import { clock, dayRange, duration, localDate, toWholeSecondIso } from '../../lib/timewheel';
import { splitDay, wheelBoundaries, wheelLabelPosition, type WheelSegment } from './timewheelGeometry';
import type { CalendarOccurrence } from '../../api/calendar';
import { snapMinutes } from '../../lib/calendarGrid';
import { layoutOuterRingTracks, ringArcPath, type OuterRingArc } from './timewheelOuterRing';
interface Props {
    day: string;
    dashboard?: boolean;
    totalMs?: number;
    now: number;
    records: ActivityRecord[];
    categories: Categories;
    anchor: string | null;
    disabled?: boolean;
    plannedOccurrences?: readonly CalendarOccurrence[];
    onSelectPlanned?: (item: CalendarOccurrence) => void;
    onCreatePlanned?: (prefill: { startMin: number; endMin: number }) => void;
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
    redLineEnd?: number | null;
    redLineMin?: number;
    onRedLineChange?: (ms: number | null) => void;
    onSelect: (s: WheelSegment) => void;
    onBoundary: (b: Boundary) => void;
}
const point = (angle: number, r = 136) => ({ x: 210 + Math.sin(angle) * r, y: 210 - Math.cos(angle) * r });
function wedge(a: number, b: number) { const p = point(a), q = point(b); if (b - a >= Math.PI * 2 - .00001)
    return 'M210 74 A136 136 0 1 1 210 346 A136 136 0 1 1 210 74Z'; return `M210 210 L${p.x} ${p.y} A136 136 0 ${b - a > Math.PI ? 1 : 0} 1 ${q.x} ${q.y}Z`; }
const DASHBOARD_OUTER = 169;
const DASHBOARD_INNER = 108;
const annulus = (a: number, b: number) => ringArcPath(210, 210, DASHBOARD_INNER, DASHBOARD_OUTER, a, b);
function dashboardLabel(a: number, b: number, width: number, height: number) {
 const center = point((a + b) / 2, (DASHBOARD_INNER + DASHBOARD_OUTER) / 2);
 // Only show horizontal labels when the entire rectangle fits inside the annular sector.
 const fits = [-1, 1].every(x => [-1, 1].every(y => {
  const dx = center.x - 210 + x * (width / 2 + 2), dy = center.y - 210 + y * (height / 2 + 2);
  const r = Math.hypot(dx, dy), angle = Math.atan2(dx, -dy);
  const delta = (angle - a + 4 * Math.PI) % (2 * Math.PI);
  return r >= DASHBOARD_INNER && r <= DASHBOARD_OUTER && delta <= b - a;
 }));
 return fits ? center : null;
}
function wheelTextColor(color: string) {
 const hex = color.trim().replace(/^#/, '');
 if (/^[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$/.test(hex)) {
  const full = hex.length === 3 ? hex.split('').map(c => c + c).join('') : hex;
  const channels = [0, 2, 4].map(i => {
   const s = parseInt(full.slice(i, i + 2), 16) / 255;
   return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  const luminance = 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
  return luminance > 0.33 ? `color-mix(in srgb, ${color} 20%, #17181c)` : '#ffffff';
 }
 return 'var(--text)';
}

type FillFrame = { element: SVGPathElement; from: number; to: number; targetFrom: number; targetTo: number; frame: number };
/** Tween actual SVG geometry, including arcs that cross the large-arc boundary. */
function useWheelFill(svg: React.RefObject<SVGSVGElement | null>, day: string, segments: WheelSegment[], followingPointer: boolean, pathFor: (a: number, b: number) => string) {
    const fills = useRef(new Map<string, FillFrame>());
    const renderedDay = useRef<string | null>(null);
    const finish = (fill: FillFrame) => {
        cancelAnimationFrame(fill.frame);
        fill.from = fill.targetFrom; fill.to = fill.targetTo;
        fill.element.setAttribute('d', pathFor(fill.from, fill.to));
        delete fill.element.dataset.wheelFilling;
    };
    useLayoutEffect(() => {
        const sameDay = renderedDay.current === day;
        renderedDay.current = day;
        const animate = sameDay && !followingPointer && motionAllowed() && document.visibilityState !== 'hidden';
        const live = new Set<string>();
        const previous = new Map(fills.current);
        svg.current?.querySelectorAll<SVGPathElement>('[data-wheel-record]').forEach(element => {
            const key = element.dataset.wheelRecord!;
            live.add(key);
            const a = Number(element.dataset.wheelStart), b = Number(element.dataset.wheelEnd);
            const old = previous.get(key) ?? [...previous.values()].find(fill =>
                (key.startsWith('offline:saving:') || fill.element.dataset.wheelRecord?.startsWith('offline:saving:'))
                && fill.element.dataset.wheelActivity === element.dataset.wheelActivity
                && fill.targetFrom === a);
            if (old && sameDay && old.targetFrom === a && old.targetTo === b) {
                const moving = old.element.hasAttribute('data-wheel-filling');
                // A clock tick or another sector's edit leaves this path intact.
                if (old.element === element && (!moving || animate)) return;
                old.element = element;
                fills.current.set(key, old);
                if (animate && moving) {
                    element.setAttribute('d', pathFor(old.from, old.to));
                    element.dataset.wheelFilling = '';
                } else finish(old);
                return;
            }
            if (old) cancelAnimationFrame(old.frame);
            const from = old && sameDay ? old.from : a, to = old && sameDay ? old.to : animate ? a : b;
            const fill: FillFrame = { element, from, to, targetFrom: a, targetTo: b, frame: 0 };
            fills.current.set(key, fill);
            // Clock ticks and pointer previews stay immediate; only meaningful edits tween.
            if (!animate || Math.max(Math.abs(from - a), Math.abs(to - b)) < .002) { finish(fill); return; }
            const started = performance.now();
            element.setAttribute('d', pathFor(from, to));
            element.dataset.wheelFilling = '';
            const tick = (at: number) => {
                if (!motionAllowed()) { finish(fill); return; }
                const progress = Math.min(1, Math.max(0, (at - started) / 360)), eased = 1 - (1 - progress) ** 3;
                fill.from = from + (a - from) * eased; fill.to = to + (b - to) * eased;
                fill.element.setAttribute('d', pathFor(fill.from, fill.to));
                if (progress < 1) fill.frame = requestAnimationFrame(tick);
                else finish(fill);
            };
            fill.frame = requestAnimationFrame(tick);
        });
        const retained = new Set([...live].map(key => fills.current.get(key)));
        fills.current.forEach((fill, key) => { if (!live.has(key)) { if (!retained.has(fill)) cancelAnimationFrame(fill.frame); fills.current.delete(key); } });
    }, [svg, day, segments, followingPointer, pathFor]);
    useLayoutEffect(() => () => { fills.current.forEach(fill => cancelAnimationFrame(fill.frame)); fills.current.clear(); renderedDay.current = null; }, []);
}
export default function TimeWheelSvg({ day, dashboard = false, totalMs = 0, now, records, categories, anchor, disabled, backfill, onBackfillEnd, redLineEnd, redLineMin, onRedLineChange, onSelect, onBoundary, plannedOccurrences, onSelectPlanned, onCreatePlanned }: Props) {
    const svg = useRef<SVGSVGElement>(null);
    const pathFor = dashboard ? annulus : wedge;
    const outer = dashboard ? DASHBOARD_OUTER : 136;
    const plannedInner = dashboard ? 172 : 144, plannedOuter = dashboard ? 180 : 176;
    const markerRadius = dashboard ? 181 : 178;
    const [labelMetrics, setLabelMetrics] = useState<Record<string, { width: number; height: number; dx: number; dy: number }>>({});
    useEffect(() => {
        const reset = () => setLabelMetrics({});
        document.fonts?.addEventListener('loadingdone', reset);
        return () => document.fonts?.removeEventListener('loadingdone', reset);
    }, []);
    const [drag, setDrag] = useState<{
        left?: ActivityRecord;
        right?: ActivityRecord;
        low: number;
        high: number;
        value: number;
    } | null>(null);
    const dragRef = useRef(drag);
    const [redLineDrag, setRedLineDrag] = useState<number | null>(null);
    const redLineDragRef = useRef<{ value: number; atNow: boolean } | null>(null);
    const suppress = useRef(false);
    const [tip, setTip] = useState<WheelSegment | null>(null);
    const [plannedTip, setPlannedTip] = useState<OuterRingArc | null>(null);
    useEffect(() => { setDrag(null); dragRef.current = null; setRedLineDrag(null); redLineDragRef.current = null; setTip(null); setPlannedTip(null); }, [day]);
    useEffect(() => { setPlannedTip(null); }, [plannedOccurrences]);
    const [start, end] = dayRange(day);
    const { tracks } = useMemo(() => layoutOuterRingTracks(plannedOccurrences ?? [], day, undefined, { innerR: plannedInner, outerR: plannedOuter }), [plannedOccurrences, day, start, end, plannedInner, plannedOuter]);
    const minuteLabel = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(Math.floor(minutes % 60)).padStart(2, '0')}`;
    const plannedLabel = (arc: OuterRingArc) => `[日程] ${arc.occurrence.title} · ${arc.isAllDay ? '全天' : `${minuteLabel(arc.startMin)}–${minuteLabel(arc.endMin)}`} · ${duration((arc.endMin - arc.startMin) * 60000)} · ${arc.occurrence.calendar_name}`;
    const angle = (ms: number) => { const d = new Date(ms); return (d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds()) / 86400 * Math.PI * 2; };
    const at = (ms: number) => ms === end ? Math.PI * 2 : angle(ms);
    const isToday = day === localDate(new Date(now));
    const canMoveRedLine = isToday && !disabled && !backfill && !!onRedLineChange && redLineMin !== undefined && redLineMin < now;
    const redLineLow = redLineMin !== undefined ? Math.min(now, Math.max(start, redLineMin + 1000)) : start;
    const committedRedLine = isToday && redLineEnd != null && redLineMin !== undefined && redLineEnd > redLineMin ? Math.min(now, Math.max(redLineLow, redLineEnd)) : null;
    const activeRedLine = redLineDrag ?? committedRedLine ?? now;
    const isRedLineMoved = isToday && (redLineDrag !== null ? !redLineDragRef.current?.atNow : committedRedLine !== null);
    const cutoff = Math.min(now, end);
    const segments = useMemo(() => {
        if (!drag) return splitDay(records, day, anchor, cutoff);
        const boundary = toWholeSecondIso(drag.value);
        const preview = records.map(r => r.id === drag.left?.id ? { ...r, end_at: boundary }
            : r.id === drag.right?.id ? { ...r, start_at: boundary } : r);
        return splitDay(preview, day, anchor, cutoff);
    }, [records, day, start, end, anchor, cutoff, drag]);
    useLayoutEffect(() => {
        if (!svg.current) return;
        let changed = false;
        const next = { ...labelMetrics };
        svg.current.querySelectorAll<SVGTextElement>('.wheel-label').forEach(element => {
            const name = element.textContent ?? '';
            if (Object.hasOwn(next, name)) return;
            const box = element.getBBox();
            if (!box.width || !box.height) return;
            const measured = { width: box.width, height: box.height, dx: box.x + box.width / 2 - Number(element.getAttribute('x')), dy: box.y + box.height / 2 - Number(element.getAttribute('y')) };
            next[name] = measured;
            changed = true;
        });
        if (changed) setLabelMetrics(next);
    }, [segments, categories, labelMetrics]);
    useWheelFill(svg, day, segments, !!drag || !!backfill || redLineDrag !== null, pathFor);
    const activities = useMemo(() => new Map(categories.categories.flatMap(category =>
        category.types.map(type => [type.id, { name: type.name, color: category.color }] as const)
    )), [categories]);
    const lookup = (r: ActivityRecord) => activities.get(r.activity_type_id ?? '') ?? { name: '已归档活动', color: '#A79B8E' };
    function pointerMs(e: React.PointerEvent<SVGSVGElement>, reference?: number) {
        const rect = svg.current!.getBoundingClientRect();
        let a = Math.atan2((e.clientX - rect.left) / rect.width * 420 - 210, 210 - (e.clientY - rect.top) / rect.height * 420);
        if (a < 0)
            a += 2 * Math.PI;
        const sec = Math.round(a / (Math.PI * 2) * 1440) * 60;
        const d = new Date(start);
        d.setSeconds(sec);
        const candidate = +d;
        const ref = reference ?? candidate;
        return [candidate, candidate + (end - start), candidate - (end - start)].sort((a, b) => Math.abs(a - ref) - Math.abs(b - ref))[0];
    }
    function value(e: React.PointerEvent<SVGSVGElement>) {
        const reference = dragRef.current?.value ?? (backfill ? Math.max(start, Math.min(end, backfill.end)) : undefined);
        const nearest = pointerMs(e, reference);
        return Math.min(now, Math.max(start, Math.min(end, nearest)));
    }
    function redLinePosition(e: React.PointerEvent<SVGSVGElement>) {
        const reference = redLineDragRef.current?.value ?? committedRedLine ?? now;
        const nearest = pointerMs(e, reference);
        const atNow = nearest >= now;
        return { value: atNow ? now : Math.max(redLineLow, Math.min(end, nearest)), atNow };
    }
    const boundaries = useMemo(() => wheelBoundaries(records, start, end, anchor, now), [records, start, end, anchor, now]);
    return <div className="wheel-wrap"><svg ref={svg} viewBox="0 0 420 420" className={'timewheel-svg' + (dashboard ? ' dashboard-wheel' : '')} aria-label={`${day} 24 小时时间轮`} onPointerMove={e => { if (disabled)
        return; if (dragRef.current) {
        const next = { ...dragRef.current, value: Math.max(dragRef.current.low, Math.min(dragRef.current.high, value(e))) };
        if (next.value === dragRef.current.value) return;
        dragRef.current = next;
        setDrag(next);
    }
    else if (redLineDragRef.current) {
        const next = redLinePosition(e);
        redLineDragRef.current = next;
        setRedLineDrag(next.value);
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
    else if (redLineDragRef.current) {
        const d = redLineDragRef.current;
        redLineDragRef.current = null;
        setRedLineDrag(null);
        suppress.current = true;
        setTimeout(() => { suppress.current = false; }, 0);
        onRedLineChange?.(d.atNow ? null : d.value);
    }
    else if (backfill && !disabled)
        onBackfillEnd?.(Math.max(backfill.start, value(e)), true); }} onPointerCancel={() => { dragRef.current = null; setDrag(null); redLineDragRef.current = null; setRedLineDrag(null); }}>
 {dashboard ? <path className="dashboard-wheel-track" d={annulus(0, 2 * Math.PI)} fillRule="evenodd"/> : <circle cx="210" cy="210" r="136" fill="var(--surface)" stroke="var(--line)"/>}
 <g onPointerDown={e => e.stopPropagation()} onPointerUp={e => e.stopPropagation()}>
  <path className={'planned-ring-background' + (dashboard && !tracks.length ? ' dashboard-empty-planned' : '')} d={ringArcPath(210, 210, plannedInner, plannedOuter, 0, Math.PI * 2)} fillRule="evenodd" aria-label="点击外圈空白处添加日程" onClick={e => {
   if (disabled || backfill || !onCreatePlanned || suppress.current) return;
   const matrix = svg.current?.getScreenCTM();
   if (!matrix) return;
   const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(matrix.inverse());
   const angle = (Math.atan2(p.x - 210, 210 - p.y) + Math.PI * 2) % (Math.PI * 2);
   const startMin = Math.min(1410, snapMinutes(angle / (Math.PI * 2) * 1440, 30));
   onCreatePlanned({ startMin, endMin: Math.min(1440, startMin + 60) });
  }}><title>点击外圈空白处添加日程</title></path>
  {tracks.map(arc => <path key={arc.key} className="planned-ring-arc" d={ringArcPath(210, 210, arc.rInner, arc.rOuter, arc.startMin / 1440 * Math.PI * 2, arc.endMin / 1440 * Math.PI * 2)} fill={arc.occurrence.color} stroke={arc.occurrence.color} strokeWidth=".6" fillRule="evenodd" role="button" tabIndex={disabled || backfill || !onSelectPlanned ? -1 : 0} aria-label={plannedLabel(arc)} onMouseEnter={() => { setTip(null); setPlannedTip(arc); }} onMouseLeave={() => setPlannedTip(null)} onFocus={() => setPlannedTip(arc)} onBlur={() => setPlannedTip(null)} onClick={e => { e.stopPropagation(); if (!disabled && !backfill && !suppress.current) onSelectPlanned?.(arc.occurrence); }} onKeyDown={e => { if ((e.key === 'Enter' || e.key === ' ') && !disabled && !backfill) { e.preventDefault(); onSelectPlanned?.(arc.occurrence); } }}><title>{plannedLabel(arc)}</title></path>)}
 </g>
 {segments.map((s, i) => { const info = s.record && !s.record.is_unrecorded ? lookup(s.record) : null; const a = at(s.start), b = at(s.end); const metrics = info ? labelMetrics[info.name] : undefined; const p = info && b - a > .24 ? (dashboard ? dashboardLabel(a, b, metrics?.width ?? info.name.length * 14, metrics?.height ?? 15) : wheelLabelPosition(a, b, metrics?.width ?? info.name.length * 16, metrics?.height ?? 16)) : null; return <g key={s.record?.id ?? 'gap' + i}><path data-wheel-segment="" data-wheel-record={s.record?.id} data-wheel-activity={s.record ? s.record.activity_type_id ?? 'unrecorded' : undefined} data-wheel-start={a} data-wheel-end={b} d={pathFor(a, b)} fillRule="evenodd" fill={info ? (dashboard ? `color-mix(in srgb, ${info.color} 54%, var(--surface))` : info.color) : 'var(--unrecorded, var(--gray))'} stroke="var(--surface)" strokeWidth="1" tabIndex={disabled ? -1 : 0} role="button" aria-label={info ? `${info.name} ${clock(s.start)} 至 ${clock(s.end)}` : s.record ? '编辑未记录' : '新增空缺记录'} onMouseEnter={() => { setPlannedTip(null); setTip(info ? s : null); }} onMouseLeave={() => setTip(null)} onClick={() => { if (suppress.current) {
        suppress.current = false;
        return;
    } if (!disabled && !backfill)
        onSelect(s); }} onKeyDown={e => { if (e.key === 'Enter' && !disabled && !backfill)
        onSelect(s); }}>{info && <title>{`${info.name} ${clock(s.record!.start_at)}–${clock(s.record!.end_at)} ${duration(Date.parse(s.record!.end_at) - Date.parse(s.record!.start_at))}`}</title>}</path>{info && p && <text x={p.x - (metrics?.dx ?? 0)} y={p.y - (metrics?.dy ?? 0)} textAnchor="middle" dominantBaseline="central" className="wheel-label" style={{ fill: dashboard ? 'var(--text)' : wheelTextColor(info.color) }} pointerEvents="none">{info.name}</text>}</g>; })}
 <g className="wheel-dividers" pointerEvents="none">{segments.map((segment, index) => {
  const next = segments[index + 1] ?? segments[0];
  if (segments.length < 2 || !(segment.end === next.start || (segment.end === end && next.start === start))) return null;

  const edge = point(at(segment.end), outer - 1);
  const innerEdge = dashboard ? point(at(segment.end), DASHBOARD_INNER) : { x: 210, y: 210 };
  return <line key={segment.end} className="wheel-separator" x1={innerEdge.x} y1={innerEdge.y} x2={edge.x} y2={edge.y} stroke="var(--surface)" strokeWidth={dashboard ? 1.2 : 2.5}/>;
 })}</g>
 {isRedLineMoved && redLineMin !== undefined && activeRedLine > Math.max(start, redLineMin) && <path className="red-line-preview" d={pathFor(at(Math.max(start, redLineMin)), at(Math.min(end, activeRedLine)))} fill="#bb5558" fillOpacity=".14" pointerEvents="none"/>}
 {backfill && Math.min(end, backfill.end) > Math.max(start, backfill.start) && <path d={pathFor(at(Math.max(start, backfill.start)), at(Math.min(end, backfill.end)))} fill={backfill.color} opacity=".6" stroke="var(--focus)" strokeWidth="2" pointerEvents="none"/>}
 {dashboard && <g className="wheel-ticks" pointerEvents="none">{Array.from({ length: 144 }, (_, i) => {
  const a = i / 144 * Math.PI * 2, major = i % 6 === 0, from = point(a, 182), to = point(a, major ? 191 : i % 3 === 0 ? 188 : 186);
  return <line key={i} x1={from.x} y1={from.y} x2={to.x} y2={to.y} className={major ? 'major-tick' : 'minor-tick'}/>;
 })}</g>}
 {Array.from({ length: 24 }, (_, h) => { const a = h / 24 * Math.PI * 2, p = point(a, dashboard ? 202 : 197), from = point(a, 178), to = point(a, 183); return <g key={h} pointerEvents="none">{!dashboard && <line x1={from.x} y1={from.y} x2={to.x} y2={to.y} stroke="var(--line)"/>}<text x={p.x} y={p.y + 4} textAnchor="middle" className="wheel-hour">{String(h).padStart(2, '0')}</text></g>; })}
 {!disabled && !backfill && boundaries.map(b => { const p = point(at(b.ms), outer - 4); return <g key={b.ms} className="boundary-handle" transform={`translate(${p.x} ${p.y}) rotate(${at(b.ms) * 180 / Math.PI})`} aria-label={`拖动 ${clock(b.ms)} 边界`} onPointerDown={e => { e.preventDefault(); e.stopPropagation(); svg.current!.setPointerCapture(e.pointerId); const d = { ...b, value: b.ms }; dragRef.current = d; setDrag(d); }}><rect x="-12" y="-14" width="24" height="28" rx="4" fill="transparent" stroke="none" pointerEvents="all"/></g>; })}
 {backfill && backfill.end >= start && backfill.end <= end && (() => { const p = point(at(backfill.end), outer); const inner = dashboard ? point(at(backfill.end), DASHBOARD_INNER) : { x: 210, y: 210 }; return <line x1={inner.x} y1={inner.y} x2={p.x} y2={p.y} stroke="var(--focus)" strokeWidth="4"/>; })()}
 {isToday && (() => {
  const redAngle = at(activeRedLine);
  const redP = point(redAngle, markerRadius);
  const nowP = point(angle(now), markerRadius);
  const redInner = dashboard ? point(redAngle, DASHBOARD_INNER) : { x: 210, y: 210 };
  const nowInner = dashboard ? point(angle(now), DASHBOARD_INNER) : { x: 210, y: 210 };
  const label = point(redAngle, 208);
  const labelX = Math.max(22, Math.min(398, label.x)), labelY = Math.max(12, Math.min(408, label.y));
  return <>
   {isRedLineMoved && <line className="red-line-now-ghost" x1={nowInner.x} y1={nowInner.y} x2={nowP.x} y2={nowP.y} stroke="#bb5558" strokeOpacity=".32" strokeWidth="1.5" strokeDasharray="2 4" pointerEvents="none"/>}
   {(!dashboard || isRedLineMoved) && <line x1={redInner.x} y1={redInner.y} x2={redP.x} y2={redP.y} stroke="#bb5558" strokeWidth={isRedLineMoved ? '2.5' : '2'} strokeDasharray="5 4" pointerEvents="none"/>}
   {dashboard && <g className="dashboard-now-label" pointerEvents="none">
    <defs>
     <linearGradient id="clock-glass" x2="0" y2="1">
      <stop stopColor="white" stopOpacity=".84"/>
      <stop offset=".48" stopColor="var(--surface)" stopOpacity=".48"/>
      <stop offset="1" stopColor="var(--accent-soft)" stopOpacity=".88"/>
     </linearGradient>
     <radialGradient id="clock-bead" cx=".36" cy=".28" r=".76">
      <stop stopColor="white"/>
      <stop offset=".35" stopColor="currentColor" stopOpacity=".38"/>
      <stop offset=".78" stopColor="currentColor" stopOpacity=".84"/>
      <stop offset="1" stopColor="white" stopOpacity=".86"/>
     </radialGradient>
    </defs>
    <g transform={`translate(${labelX} ${labelY})`}>
     <rect x="-22" y="-11" width="44" height="22" rx="8"/>
     <path d="M-20 -4 Q-19 -10 -13 -10 H13 Q18 -10 20 -5" fill="none" stroke="white" strokeOpacity=".85"/>
     <text x="0" y="4" textAnchor="middle">{clock(activeRedLine)}</text>
    </g>
   </g>}
   {canMoveRedLine && <g
    className={'red-line-handle' + (redLineDrag !== null ? ' is-dragging' : '') + (isRedLineMoved ? ' is-moved' : '')}
    transform={`translate(210 210) rotate(${redAngle * 180 / Math.PI})`}
    role="slider"
    tabIndex={0}
    aria-label={`拖动红线设置新增活动结束时间，当前 ${clock(activeRedLine)}`}
    aria-valuemin={Math.floor((redLineLow - start) / 60000)}
    aria-valuemax={Math.floor((now - start) / 60000)}
    aria-valuenow={Math.floor((activeRedLine - start) / 60000)}
    aria-valuetext={clock(activeRedLine)}
    onPointerDown={e => {
     e.preventDefault();
     e.stopPropagation();
     svg.current!.setPointerCapture(e.pointerId);
     const initial = { value: activeRedLine, atNow: !isRedLineMoved };
     redLineDragRef.current = initial;
     setRedLineDrag(initial.value);
    }}
    onKeyDown={e => {
     const step = e.shiftKey ? 60000 : 300000;
     if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
      e.preventDefault();
      const next = activeRedLine + step;
      onRedLineChange?.(next >= now ? null : next);
     } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
      e.preventDefault();
      const next = Math.max(redLineLow, activeRedLine - step);
      onRedLineChange?.(next >= now ? null : next);
     } else if (e.key === 'Escape' || e.key === 'End') {
      e.preventDefault();
      onRedLineChange?.(null);
     }
    }}>
    <rect x="-12" y={dashboard ? -190 : -186} width="24" height={dashboard ? 24 : 162} rx="12" fill="transparent" stroke="none" pointerEvents="all"/>
    <circle className="red-line-knob" cx="0" cy={-markerRadius} r={redLineDrag !== null ? '7' : '5.5'}/>
    <title>拖动红线调整新增活动结束时间</title>
   </g>}
  </>;
 })()}
 {dashboard && <g className="dashboard-wheel-summary" pointerEvents="none" aria-label={'当天已记录 ' + duration(totalMs)}>
  <line x1="142" x2="165" y1="185" y2="185"/><line x1="255" x2="278" y1="185" y2="185"/>
  <text x="210" y="189" textAnchor="middle" className="dashboard-wheel-caption">当天已记录</text>
  <text x="210" y="224" textAnchor="middle" className="dashboard-wheel-total"><tspan>{Math.floor(totalMs / 3600000)}</tspan><tspan className="dashboard-wheel-unit"> 小时 </tspan><tspan>{Math.floor(totalMs / 60000) % 60}</tspan><tspan className="dashboard-wheel-unit"> 分</tspan></text>
 </g>}
 </svg><div className="wheel-detail" aria-live="polite">{drag ? <>{clock(drag.value)} · {drag.left && duration(drag.value - Date.parse(drag.left.start_at))} / {drag.right && duration(Date.parse(drag.right.end_at) - drag.value)}</> : redLineDrag !== null && redLineMin !== undefined ? <>红线结束时间 <span className="font-mono-time">{clock(redLineDrag)}</span> · 时长 {duration(Math.max(0, redLineDrag - redLineMin))}</> : plannedTip ? plannedLabel(plannedTip) : tip?.record ? <>{lookup(tip.record).name} <span className="font-mono-time">{clock(tip.record.start_at)}–{clock(tip.record.end_at)}</span> · {duration(Date.parse(tip.record.end_at) - Date.parse(tip.record.start_at))}</> : isRedLineMoved && redLineMin !== undefined ? <>红线终点 <span className="font-mono-time">{clock(activeRedLine)}</span> · 时长 {duration(Math.max(0, activeRedLine - redLineMin))} · 点击活动新增</> : null}</div></div>;
}
