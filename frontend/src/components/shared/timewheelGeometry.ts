import type { ActivityRecord } from '../../api/timewheel';
import { dayRange } from '../../lib/timewheel';
export interface WheelSegment {
    start: number;
    end: number;
    record?: ActivityRecord;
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
