export function toWholeSecondIso(dateOrMs: Date | number | string): string {
    const ms = dateOrMs instanceof Date ? dateOrMs.getTime() : typeof dateOrMs === 'string' ? Date.parse(dateOrMs) : dateOrMs;
    if (!Number.isFinite(ms))
        throw new RangeError('无效的时间');
    return new Date(Math.floor(ms / 1000) * 1000).toISOString().replace('.000Z', 'Z');
}
export function localDate(date = new Date()): string { return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`; }
export function dayRange(day: string): [
    number,
    number
] { const start = new Date(day + 'T00:00:00'); const end = new Date(start); end.setDate(end.getDate() + 1); return [+start, +end]; }
export function localInput(ms: number | string): string { const d = new Date(ms); return `${localDate(d)}T${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`; }
export function clock(ms: number | string): string {
    const date = new Date(ms);
    return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}
export function duration(ms: number): string { const minutes = Math.floor(ms / 60000); return `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分`; }
