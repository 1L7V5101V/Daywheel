// Use UTC solely for stable date-only calendar arithmetic, independent of DST.
export function validDate(value: string | null): value is string {
 return !!value && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}
export function selectedDate(search: string, fallback: string): string {
 const value = new URLSearchParams(search).get('date');
 return validDate(value) ? value : fallback;
}
export const dayHref = (date: string) => '/timewheel?' + new URLSearchParams({ date });
export function shiftDate(date: string, days: number): string {
 const value = new Date(date + 'T12:00:00Z'); value.setUTCDate(value.getUTCDate() + days);
 return value.toISOString().slice(0, 10);
}
export function monthRange(month: string): [string, string] {
 const start = month + '-01'; const end = new Date(start + 'T12:00:00Z');
 end.setUTCMonth(end.getUTCMonth() + 1, 0);
 return [start, end.toISOString().slice(0, 10)];
}
export function shiftMonth(month: string, delta: number): string {
 const date = new Date(month + '-01T12:00:00Z'); date.setUTCMonth(date.getUTCMonth() + delta);
 return date.toISOString().slice(0, 7);
}
export function weekGrid(from: string, to: string): (string | null)[][] {
 if (!validDate(from) || !validDate(to) || from > to) return [];
 const offset = (new Date(from + 'T12:00:00Z').getUTCDay() + 6) % 7;
 const weeks: (string | null)[][] = [];
 const first = Date.parse(from + 'T12:00:00Z'), last = Date.parse(to + 'T12:00:00Z'), dayMs = 86400000;
 for (let week = first - offset * dayMs; week <= last; week += 7 * dayMs) {
  weeks.push(Array.from({ length: 7 }, (_, i) => { const day = week + i * dayMs; return day < first || day > last ? null : new Date(day).toISOString().slice(0, 10); }));
 }
 return weeks;
}
export function heatLevel(value: number, maxValue: number): number {
 if (!(value > 0)) return 0;
 if (maxValue <= 1) return 4;
 return Math.min(4, Math.max(1, Math.ceil(value / maxValue * 4)));
}
export function heatColor(level: number, color: string): string {
 return level === 0 ? 'var(--heatmap-empty, var(--hover))' : `color-mix(in srgb, ${color} ${[0, 25, 50, 75, 100][level]}%, var(--surface))`;
}
export const hours = (seconds: number) => seconds > 0 && seconds < 180 ? elapsedTime(seconds) : `${(seconds / 3600).toLocaleString('zh-CN', { maximumFractionDigits: 1 })} 小时`;
// Convert elapsed-second API offsets to the same local wall-clock axis as the day wheel.
// Split at timezone transitions so skipped/repeated hours never shift later activities.
export function clockPeriods(date: string, daySeconds: number): { from: number; to: number; wallStart: number }[] {
 const midnight = new Date(date + 'T00:00:00').getTime();
 const initialOffset = new Date(midnight).getTimezoneOffset();
 const offsetAt = (seconds: number) => new Date(midnight + seconds * 1000).getTimezoneOffset();
 const boundaries = [0];
 let previous = initialOffset;
 for (let sample = 3600; sample < daySeconds + 3600; sample += 3600) {
  const end = Math.min(sample, daySeconds - 1);
  if (offsetAt(end) !== previous) {
   let low = Math.max(0, sample - 3600), high = end;
   while (low < high) { const middle = Math.floor((low + high) / 2); if (offsetAt(middle) === previous) low = middle + 1; else high = middle; }
   boundaries.push(low); previous = offsetAt(low);
  }
 }
 boundaries.push(daySeconds);
 return boundaries.slice(0, -1).map((from, i) => ({ from, to: boundaries[i + 1], wallStart: from + (initialOffset - offsetAt(from)) * 60 }));
}
export function clockArcs(periods: ReturnType<typeof clockPeriods>, start: number, end: number): { start: number; end: number }[] {
 return periods.flatMap(period => {
  const from = Math.max(start, period.from), to = Math.min(end, period.to);
  return to > from ? [{ start: period.wallStart + from - period.from, end: period.wallStart + to - period.from }] : [];
 });
}
export function elapsedTime(seconds: number): string {
 const whole = Math.round(Math.max(0, seconds));
 const h = Math.floor(whole / 3600), m = Math.floor(whole % 3600 / 60), s = whole % 60;
 return [h ? `${h} 小时` : '', m ? `${m} 分` : '', s || !whole ? `${s} 秒` : ''].filter(Boolean).join(' ');
}
