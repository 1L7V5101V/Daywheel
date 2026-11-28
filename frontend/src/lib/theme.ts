import type { Theme } from '../api/types';
export function applyTheme(theme: Theme) { document.documentElement.classList.toggle('dark', theme === 'dark' || (theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches)); document.documentElement.style.colorScheme = document.documentElement.classList.contains('dark') ? 'dark' : 'light'; }
export function deviceTimezone() { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; }
export function dateTime(seconds: number | null) { return seconds === null ? '从未使用' : new Date(seconds * 1000).toLocaleString('zh-CN'); }
