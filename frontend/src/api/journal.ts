import { http } from './client';
export interface JournalItem { id: string; user_id: string; name: string; normalized_name: string; icon: string; color: string; display_order: number; archived_at: string | null; created_at: string; updated_at: string; version: number; has_entries: boolean }
export type JournalItemInput = Pick<JournalItem, 'name' | 'icon' | 'color'>;
export interface JournalEntry { id: string; user_id: string; item_id: string; entry_date: string; count: number; created_at: string; updated_at: string; version: number }
export interface JournalEntries { from_date: string; to_date: string; server_today: string; primary_timezone: string; entries: JournalEntry[]; recorded_dates: string[] }
export interface ItemMetadata { id: string; name: string; icon: string; color: string; archived: boolean }
export interface JournalSummary { elapsed_days: number; items: (Omit<ItemMetadata, 'id'> & { item_id: string; recorded_days: number; ratio: number; longest_streak: number })[]; co_occurrence: { days: number; ratio: number } | null }
export interface JournalStats { month: string; year: string; server_today: string; primary_timezone: string; items: ItemMetadata[]; month_days: { date: string; counts: Record<string, number> }[]; month_max_counts: Record<string, number>; year_series: (Omit<ItemMetadata, 'id'> & { item_id: string; max_count: number; days: { date: string; count: number }[] })[]; month_summary: JournalSummary; year_summary: JournalSummary }
const itemPath = (id: string) => '/journal/items/' + encodeURIComponent(id);
export const journalApi = {
 items: (includeArchived = false) => http<JournalItem[]>('/journal/items?' + new URLSearchParams({ include_archived: String(includeArchived) })),
 create: (body: JournalItemInput) => http<JournalItem>('/journal/items', 'POST', body),
 patch: (id: string, body: Partial<JournalItemInput>) => http<JournalItem>(itemPath(id), 'PATCH', body),
 order: (ids: string[]) => http<JournalItem[]>('/journal/items/display-order', 'PUT', { items: ids.map((id, display_order) => ({ id, display_order })) }),
 archive: (id: string) => http<JournalItem>(itemPath(id) + '/archive', 'POST'),
 restore: (id: string) => http<JournalItem>(itemPath(id) + '/restore', 'POST'),
 delete: (id: string) => http<void>(itemPath(id), 'DELETE'),
 entries: (from: string, to: string) => http<JournalEntries>('/journal/entries?' + new URLSearchParams({ from_date: from, to_date: to })),
 increment: (item_id: string, entry_date: string) => http<JournalEntry>('/journal/entries/increment', 'POST', { item_id, entry_date }),
 clear: (item_id: string, entry_date: string) => http<{ item_id: string; entry_date: string; count: 0 }>('/journal/entries?' + new URLSearchParams({ item_id, entry_date }), 'DELETE'),
 stats: (month: string, year: string, ids: string[]) => {
  const params = new URLSearchParams();
  if (month) params.set('month', month);
  if (year) params.set('year', year);
  ids.forEach(id => params.append('item_ids', id));
  return http<JournalStats>('/journal/stats?' + params);
 },
};
