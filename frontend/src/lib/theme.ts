import type { Theme } from '../api/types';
export function applyTheme(theme: Theme) { document.documentElement.classList.toggle('dark', theme === 'dark' || (theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches)); document.documentElement.style.colorScheme = document.documentElement.classList.contains('dark') ? 'dark' : 'light'; }
export function deviceTimezone() { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; }
/** Numbers accept Unix seconds or milliseconds; strings use ISO-8601 parsing. */
export function timestampMilliseconds(value: string | number | null): number {
 if (value === null) return NaN;
 return typeof value === 'number' ? (Math.abs(value) < 1e12 ? value * 1000 : value) : Date.parse(value);
}
export function dateTime(value: string | number | null) {
 if (value === null) return '从未使用';
 const milliseconds = timestampMilliseconds(value);
 return Number.isFinite(milliseconds) ? new Date(milliseconds).toLocaleString('zh-CN') : '未知时间';
}
