import type { ActivityRecord, Categories } from '../../api/timewheel';
import { splitDay } from '../../components/shared/timewheelGeometry';
import { dayRange, localDate } from '../../lib/timewheel';

export interface DailyStatItem {
    id: string;
    name: string;
    categoryName?: string;
    color: string;
    archived: boolean;
    ms: number;
    ratio: number;
}

export interface DailyStatsSummary {
    day: string;
    dayDurationMs: number;
    dayHours: number;
    isToday: boolean;
    recordedMs: number;
    recordedRatio: number;
    unrecordedMs: number;
    unrecordedRatio: number;
    preAnchorMs: number;
    preAnchorRatio: number;
    remainingMs: number;
    remainingRatio: number;
    activities: DailyStatItem[];
    categories: DailyStatItem[];
}

interface TypeMeta {
    typeId: string;
    typeName: string;
    categoryId: string;
    categoryName: string;
    color: string;
    archived: boolean;
    categoryArchived: boolean;
}

export function formatStatDuration(ms: number): string {
    if (ms <= 0) return '0 分';
    if (ms < 60_000) return '< 1 分';
    const minutes = Math.floor(ms / 60_000);
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    if (h > 0 && m > 0) return `${h} 小时 ${m} 分`;
    if (h > 0) return `${h} 小时`;
    return `${m} 分`;
}

export function formatStatPercent(ratio: number): string {
    const pct = Math.max(0, Math.min(100, ratio * 100));
    if (pct === 0) return '0%';
    if (pct < 0.1) return '<0.1%';
    if (pct >= 99.95) return '100%';
    return `${pct.toFixed(1)}%`;
}

export function computeDailyStats({
    day,
    now,
    records,
    categories,
    anchor,
}: {
    day: string;
    now: number;
    records: ActivityRecord[];
    categories: Categories;
    anchor: string | null;
}): DailyStatsSummary {
    const [dayStart, dayEnd] = dayRange(day);
    const dayDurationMs = Math.max(1, dayEnd - dayStart);
    const dayHours = Math.round(dayDurationMs / 3_600_000);
    const isToday = day === localDate(new Date(now));
    const cutoff = Math.max(dayStart, Math.min(dayEnd, now));
    const elapsedMs = cutoff - dayStart;
    const remainingMs = Math.max(0, dayEnd - cutoff);

    const lookup = new Map<string, TypeMeta>();
    for (const category of categories.categories) {
        const categoryArchived = !!category.archived_at;
        for (const type of category.types) {
            lookup.set(type.id, {
                typeId: type.id,
                typeName: type.name,
                categoryId: category.id,
                categoryName: category.name,
                color: category.color,
                archived: categoryArchived || !!type.archived_at,
                categoryArchived,
            });
        }
    }

    const segments = splitDay(records, day, anchor, now);
    let recordedMs = 0;
    let unrecordedMs = 0;

    const activityMap = new Map<string, Omit<DailyStatItem, 'ratio'>>();
    const categoryMap = new Map<string, Omit<DailyStatItem, 'ratio'>>();

    for (const s of segments) {
        const ms = Math.max(0, s.end - s.start);
        if (!ms) continue;
        if (s.record && !s.record.is_unrecorded) {
            recordedMs += ms;
            const meta: TypeMeta = (s.record.activity_type_id ? lookup.get(s.record.activity_type_id) : undefined) ?? {
                typeId: s.record.activity_type_id ?? 'archived-unknown',
                typeName: '已归档活动',
                categoryId: 'archived-category',
                categoryName: '已归档',
                color: '#A79B8E',
                archived: true,
                categoryArchived: true,
            };

            const existingAct = activityMap.get(meta.typeId);
            if (existingAct) {
                existingAct.ms += ms;
            } else {
                activityMap.set(meta.typeId, {
                    id: meta.typeId,
                    name: meta.typeName,
                    categoryName: meta.categoryName,
                    color: meta.color,
                    archived: meta.archived,
                    ms,
                });
            }

            const existingCat = categoryMap.get(meta.categoryId);
            if (existingCat) {
                existingCat.ms += ms;
            } else {
                categoryMap.set(meta.categoryId, {
                    id: meta.categoryId,
                    name: meta.categoryName,
                    color: meta.color,
                    archived: meta.categoryArchived,
                    ms,
                });
            }
        } else {
            unrecordedMs += ms;
        }
    }

    const preAnchorMs = Math.max(0, elapsedMs - recordedMs - unrecordedMs);
    const toList = (map: Map<string, Omit<DailyStatItem, 'ratio'>>): DailyStatItem[] =>
        [...map.values()]
            .map(item => ({ ...item, ratio: item.ms / dayDurationMs }))
            .sort((a, b) => b.ms - a.ms || a.name.localeCompare(b.name, 'zh-CN'));

    return {
        day,
        dayDurationMs,
        dayHours,
        isToday,
        recordedMs,
        recordedRatio: recordedMs / dayDurationMs,
        unrecordedMs,
        unrecordedRatio: unrecordedMs / dayDurationMs,
        preAnchorMs,
        preAnchorRatio: preAnchorMs / dayDurationMs,
        remainingMs,
        remainingRatio: remainingMs / dayDurationMs,
        activities: toList(activityMap),
        categories: toList(categoryMap),
    };
}
