import { http } from './client';
import { toWholeSecondIso } from '../lib/timewheel';
export interface ActivityType {
    id: string;
    category_id: string;
    name: string;
    category_sort_order: number;
    display_order: number;
    archived_at: string | null;
    archived_with_category: boolean;
}
export interface ActivityCategory {
    id: string;
    name: string;
    color: string;
    sort_order: number;
    archived_at: string | null;
    types: ActivityType[];
}
export interface Categories {
    categories: ActivityCategory[];
    display_order: ActivityType[];
}
export interface ActivityRecord {
    id: string;
    activity_type_id: string | null;
    is_unrecorded: boolean;
    start_at: string;
    end_at: string;
    note: string;
    is_placeholder: boolean;
    deleted_at: string | null;
}
export interface Records {
    records: ActivityRecord[];
    server_now: string;
    first_record_start_at: string | null;
    latest_record_end_at: string | null;
}
export interface Selection {
    activity_type_id: string | null;
    is_unrecorded: boolean;
    note?: string;
}
export interface RecordInput extends Selection {
    start_at: string;
    end_at: string;
}
export interface Boundary {
    left_record_id?: string | null;
    right_record_id?: string | null;
    new_boundary_at: string;
    confirm_delete_record_id?: string | null;
}
const root = '/timewheel';
const idPath = (kind: string, id: string) => `${root}/${kind}/${encodeURIComponent(id)}`;
function times<T extends object>(body: T): T { const result = { ...body } as Record<string, unknown>; for (const key of ['start_at', 'end_at', 'new_boundary_at'])
    if (result[key] != null)
        result[key] = toWholeSecondIso(result[key] as string); return result as T; }
export const timewheelApi = {
    getMonthStats,
    getHeatmapStats,
    categories: (includeArchived = false) => http<Categories>(`${root}/categories?include_archived=${includeArchived}`),
    createCategory: (body: {
        name: string;
        color: string;
        sort_order?: number;
    }) => http<ActivityCategory>(root + '/categories', 'POST', body),
    patchCategory: (id: string, body: {
        name?: string;
        color?: string;
        sort_order?: number;
    }) => http<ActivityCategory>(idPath('categories', id), 'PATCH', body),
    archiveCategory: (id: string) => http<ActivityCategory>(idPath('categories', id) + '/archive', 'POST'),
    restoreCategory: (id: string) => http<ActivityCategory>(idPath('categories', id) + '/restore', 'POST'),
    createType: (body: {
        name: string;
        category_id: string;
        display_order?: number;
        category_sort_order?: number;
    }) => http<ActivityType>(root + '/types', 'POST', body),
    patchType: (id: string, body: {
        name?: string;
        category_id?: string;
        category_sort_order?: number;
    }) => http<ActivityType>(idPath('types', id), 'PATCH', body),
    archiveType: (id: string) => http<ActivityType>(idPath('types', id) + '/archive', 'POST'),
    restoreType: (id: string) => http<ActivityType>(idPath('types', id) + '/restore', 'POST'),
    displayOrder: (items: {
        id: string;
        display_order: number;
    }[]) => http<ActivityType[]>(root + '/types/display-order', 'PUT', { items }),
    records: (from: Date | number, to: Date | number) => http<Records>(root + '/records?' + new URLSearchParams({ from: toWholeSecondIso(from), to: toWholeSecondIso(to) })),
    createRecord: (body: RecordInput) => http<ActivityRecord>(root + '/records', 'POST', times(body)),
    quick: (activity_type_id: string) => http<ActivityRecord>(root + '/records/quick', 'POST', { activity_type_id }),
    backfill: (body: Selection & {
        end_at: string;
    }) => http<ActivityRecord>(root + '/records/backfill', 'POST', times(body)),
    markUnrecorded: () => http<ActivityRecord[]>(root + '/records/mark-unrecorded', 'POST'),
    patchRecord: (id: string, body: Partial<RecordInput>) => http<ActivityRecord>(idPath('records', id), 'PATCH', times(body)),
    adjustBoundary: (body: Boundary) => http<ActivityRecord[]>(root + '/records/adjust-boundary', 'POST', times(body)),
    deleteRecord: (id: string) => http<void>(idPath('records', id), 'DELETE'),
};
export interface StatsMetadata { tz: string; server_now: string; first_record_start_at: string | null }
export interface StatsSegment { start_offset_seconds: number; end_offset_seconds: number; kind: 'activity' | 'unrecorded'; category_id: string | null; activity_type_id: string | null; color: string }
export interface MonthDay { date: string; day_duration_seconds: number; recorded_seconds: number; unrecorded_seconds: number; segments: StatsSegment[] }
export interface CategoryTotal { category_id: string; name: string; color: string; archived: boolean; duration_seconds: number }
export interface MonthStatsResponse extends StatsMetadata { month: string; days: MonthDay[]; category_totals: CategoryTotal[]; unrecorded_seconds: number }
export interface HeatmapStatsResponse extends StatsMetadata {
 from_date: string; to_date: string;
 selection: { kind: 'all' | 'category' | 'type'; id: string | null; name: string; color: string };
 days: { date: string; duration_seconds: number }[];
 summary: { total_seconds: number; recorded_days: number; average_denominator_days: number; daily_average_seconds: number };
}
export const deviceTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
export function getMonthStats(month: string, tz = deviceTimeZone()) {
 return http<MonthStatsResponse>(root + '/stats/month?' + new URLSearchParams({ month, tz }));
}
export function getHeatmapStats(from: string, to: string, selection: { category_id?: string; type_id?: string } = {}, tz = deviceTimeZone()) {
 const params = new URLSearchParams({ from, to, tz });
 if (selection.type_id) params.set('type_id', selection.type_id);
 else if (selection.category_id) params.set('category_id', selection.category_id);
 return http<HeatmapStatsResponse>(root + '/stats/heatmap?' + params);
}
