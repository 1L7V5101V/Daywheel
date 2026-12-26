import type { ActivityRecord } from '../../api/timewheel';
import { dayRange } from '../../lib/timewheel';
export interface WheelSegment {
    start: number;
    end: number;
    record?: ActivityRecord;
}

/** Records never overlap. After sorting, only the neighbours can constrain a drag. */
export function wheelBoundaries(records: ActivityRecord[], start: number, end: number, anchor: string | null, now: number) {
    const rows = records.filter(record => !record.deleted_at)
        .map(record => ({ record, from: Date.parse(record.start_at), to: Date.parse(record.end_at) }))
        .sort((a, b) => a.from - b.from);
    const handles: { ms: number; left?: ActivityRecord; right?: ActivityRecord; low: number; high: number }[] = [];
    const first = anchor ? Date.parse(anchor) : start;
    for (const [index, row] of rows.entries()) {
        const previous = rows[index - 1], next = rows[index + 1];
        if (row.from > start && row.from < end && row.from <= now && previous?.to !== row.from) {
            handles.push({ ms: row.from, right: row.record, low: Math.max(first, previous?.to ?? first), high: Math.min(now, row.to) });
        }
        if (row.to > start && row.to < end && row.to <= now) {
            const adjacent = next?.from === row.to;
            handles.push({ ms: row.to, left: row.record, right: adjacent ? next.record : undefined,
                low: row.from, high: Math.min(now, adjacent ? next.to : next?.from ?? now) });
        }
    }
    return handles;
}

/** Balance the text rectangle's clearance from both angular sides of a sector. */
export function wheelLabelPosition(a: number, b: number, width: number, height: number, radius = 136) {
 const span = Math.max(0, Math.min(Math.PI * 2, b - a));
 if (span >= Math.PI * 2 - .00001) return { x: 210, y: 210 };
 const middle = (a + b) / 2, half = span / 2;
 const supportA = Math.abs(Math.cos(a)) * width / 2 + Math.abs(Math.sin(a)) * height / 2;
 const supportB = Math.abs(Math.cos(b)) * width / 2 + Math.abs(Math.sin(b)) * height / 2;
 const tangent = Math.abs(Math.cos(half)) < .00001 ? 0 : (supportA - supportB) / (2 * Math.cos(half));
 const center = (distance: number) => ({ x: Math.sin(middle) * distance + Math.cos(middle) * tangent, y: -Math.cos(middle) * distance + Math.sin(middle) * tangent });
 let distance: number;
 if (span > Math.PI) distance = 4 * radius * Math.sin(half) / (3 * span);
 else {
  let low = 0, high = radius;
  for (let iteration = 0; iteration < 32; iteration++) {
   const candidate = (low + high) / 2, p = center(candidate);
   const sideSpace = Math.cos(a) * p.x + Math.sin(a) * p.y - supportA;
   const farthest = Math.hypot(Math.abs(p.x) + width / 2, Math.abs(p.y) + height / 2);
   if (sideSpace < radius - farthest) low = candidate; else high = candidate;
  }
  distance = (low + high) / 2;
 }
 const p = center(distance);
 return { x: 210 + p.x, y: 210 + p.y };
}
export function splitDay(records: ActivityRecord[], day: string, anchor: string | null, now: number): WheelSegment[] {
    const [start, end] = dayRange(day);
    const cutoff = Math.min(end, now);
    const segments: WheelSegment[] = [];
    const rows = records.filter(r => !r.deleted_at).map(record => ({ start: Math.max(start, Date.parse(record.start_at)), end: Math.min(end, Date.parse(record.end_at), now), record })).filter(r => r.start < r.end).sort((a, b) => a.start - b.start);
    let cursor = Math.max(start, anchor ? Date.parse(anchor) : cutoff);
    for (const row of rows) {
        if (cursor < row.start && cursor < cutoff)
            segments.push({ start: cursor, end: Math.min(row.start, cutoff) });
        segments.push(row);
        cursor = Math.max(cursor, row.end);
    }
    if (cursor < cutoff)
        segments.push({ start: cursor, end: cutoff });
    return segments;
}
