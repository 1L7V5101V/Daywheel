import { heatColor, heatLevel, shiftDate, validDate } from './calendar';
import type { JournalEntries, JournalEntry, JournalSummary } from '../api/journal';
export const journalColors = ['#A3B8D1', '#9CB7A0', '#B9A6CE', '#D8A5AC', '#D9B58B', '#B6B7BA', '#A6BDB8', '#C3B6A5'];
export const journalEmojis = ['☕', '💧', '🍷', '🩺', '🥛', '📱', '📖', '🍽️', '🌿', '💊', '🏃', '😴'];
export function journalWeek(date: string): string[] {
 const offset = (new Date(date + 'T12:00:00Z').getUTCDay() + 6) % 7;
 return Array.from({ length: 7 }, (_, index) => shiftDate(date, index - offset));
}
export const canRecord = (date: string, today?: string) => validDate(date) && !!today && date <= today;
export const journalHref = (date: string) => '/journal?' + new URLSearchParams({ date });
export const countColor = (count: number, maxCount: number, color: string) => heatColor(heatLevel(count, maxCount), color);
export const percent = (ratio: number) => `${(ratio * 100).toFixed(1)}%`;
export const commonOccurrence = (summary: JournalSummary, selectedCount: number) => selectedCount >= 2 && summary.co_occurrence ? { label: '共同发生天数', days: summary.co_occurrence.days, percentage: percent(summary.co_occurrence.ratio) } : null;
export function toggleJournalItem(ids: string[], id: string): string[] {
 return ids.includes(id) ? ids.filter(value => value !== id) : ids.length < 5 ? [...ids, id] : ids;
}
// Apply only an acknowledged response, preserving other days in the loaded week.
export function applyJournalEntry(data: JournalEntries, result: JournalEntry | { item_id: string; entry_date: string; count: 0 }): JournalEntries {
 const entries = data.entries.filter(entry => entry.item_id !== result.item_id || entry.entry_date !== result.entry_date);
 if (result.count > 0) entries.push(result as JournalEntry);
 return { ...data, entries, recorded_dates: [...new Set(entries.filter(entry => entry.count >= 1).map(entry => entry.entry_date))].sort() };
}
