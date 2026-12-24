import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { sourceModule } from './desktop-test-modules.mjs';

const load = async path => readFile(new URL(path, import.meta.url), 'utf8');
const moduleUrl = source => 'data:text/javascript;base64,' + Buffer.from(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText.replaceAll('"react/jsx-runtime"', JSON.stringify(import.meta.resolve('react/jsx-runtime')))).toString('base64');

const timeUrl = moduleUrl(await load('../src/lib/timewheel.ts'));
const geometryUrl = moduleUrl((await load('../src/components/shared/timewheelGeometry.ts')).replace("'../../lib/timewheel'", JSON.stringify(timeUrl)));
const statsUrl = moduleUrl(
    (await load('../src/features/timewheel/dailyStats.ts'))
        .replace("'../../components/shared/timewheelGeometry'", JSON.stringify(geometryUrl))
        .replace("'../../lib/timewheel'", JSON.stringify(timeUrl))
);
const cardUrl = moduleUrl(
    (await load('../src/features/timewheel/DailyStatsCard.tsx'))
        .replace("'react'", JSON.stringify(import.meta.resolve('react')))
        .replace("'../../components/shared/MotionNav'", JSON.stringify(await sourceModule('../src/components/shared/MotionNav.tsx')))
        .replace("'../../components/shared/NumberPop'", JSON.stringify(await sourceModule('../src/components/shared/NumberPop.tsx')))
        .replace("'./dailyStats'", JSON.stringify(statsUrl))
);

const { computeDailyStats, formatStatDuration, formatStatPercent } = await import(statsUrl);
const { default: DailyStatsCard } = await import(cardUrl);
const { toWholeSecondIso, dayRange } = await import(timeUrl);

assert.equal(formatStatDuration(0), '0 分');
assert.equal(formatStatDuration(30_000), '< 1 分');
assert.equal(formatStatDuration(60_000), '1 分');
assert.equal(formatStatDuration(3_600_000), '1 小时');
assert.equal(formatStatDuration(5_400_000), '1 小时 30 分');

assert.equal(formatStatPercent(0), '0%');
assert.equal(formatStatPercent(0.0005), '<0.1%');
assert.equal(formatStatPercent(0.25), '25.0%');
assert.equal(formatStatPercent(1), '100%');

const categories = {
    categories: [
        {
            id: 'work',
            name: '学习与工作',
            color: '#9CB7A0',
            sort_order: 0,
            archived_at: null,
            types: [
                { id: 'research', category_id: 'work', name: '科研', category_sort_order: 0, display_order: 0, archived_at: null, archived_with_category: false },
                { id: 'coding', category_id: 'work', name: '编程', category_sort_order: 1, display_order: 1, archived_at: null, archived_with_category: false },
            ],
        },
        {
            id: 'life',
            name: '生存必需',
            color: '#A3B8D1',
            sort_order: 1,
            archived_at: null,
            types: [
                { id: 'sleep', category_id: 'life', name: '睡觉', category_sort_order: 0, display_order: 0, archived_at: null, archived_with_category: false },
            ],
        },
        {
            id: 'old-cat',
            name: '旧大类',
            color: '#D8A5AC',
            sort_order: 2,
            archived_at: '2026-11-01T00:00:00Z',
            types: [
                { id: 'old-type', category_id: 'old-cat', name: '旧活动', category_sort_order: 0, display_order: 0, archived_at: '2026-11-01T00:00:00Z', archived_with_category: true },
            ],
        },
    ],
    display_order: [],
};

const day = '2026-11-29';
const H = 3_600_000;
const [dayStart, dayEnd] = dayRange(day);
const rec = (id, activity_type_id, startMs, endMs, extra = {}) => ({
    id,
    activity_type_id,
    is_unrecorded: false,
    start_at: toWholeSecondIso(startMs),
    end_at: toWholeSecondIso(endMs),
    note: '',
    is_placeholder: false,
    deleted_at: null,
    ...extra,
});

// 1. Today with activities, explicit unrecorded, unrecorded gap, pre-anchor, and remaining time
{
    const anchor = toWholeSecondIso(dayStart + 2 * H);
    const now = dayStart + 12 * H;
    const records = [
        rec('r1', 'sleep', dayStart - H, dayStart + 4 * H), // cross-midnight: 4h inside day? Wait: anchor is +2h, r1 starts before dayStart so clipped to dayStart..+4h
        rec('r2', 'research', dayStart + 4 * H, dayStart + 7 * H), // 3h
        rec('r3', 'coding', dayStart + 7 * H, dayStart + 8 * H), // 1h
        rec('r4', null, dayStart + 8 * H, dayStart + 9 * H, { is_unrecorded: true }), // 1h explicit unrecorded
        // 9h..11h is unrecorded gap (2h)
        rec('r5', 'old-type', dayStart + 11 * H, dayStart + 12 * H + 1800_000), // placeholder clipped at now -> 1h
    ];
    const stats = computeDailyStats({ day, now, records, categories, anchor });
    assert.equal(stats.isToday, true);
    assert.equal(stats.dayDurationMs, 24 * H);
    assert.equal(stats.dayHours, 24);
    assert.equal(stats.recordedMs, 9 * H);
    assert.equal(stats.unrecordedMs, 3 * H);
    assert.equal(stats.preAnchorMs, 0);
    assert.equal(stats.remainingMs, 12 * H);
    assert.ok(Math.abs((stats.recordedRatio + stats.unrecordedRatio + stats.preAnchorRatio + stats.remainingRatio) - 1) < 1e-12);
    assert.deepEqual(stats.activities.map(a => [a.id, a.ms, a.archived]), [
        ['sleep', 4 * H, false],
        ['research', 3 * H, false],
        ['coding', 1 * H, false],
        ['old-type', 1 * H, true],
    ]);
    assert.deepEqual(stats.categories.map(c => [c.id, c.ms, c.archived]), [
        ['life', 4 * H, false],
        ['work', 4 * H, false],
        ['old-cat', 1 * H, true],
    ]);
}

// 2. Mid-day anchor (first day of recording) and brand-new user (anchor === null)
{
    const now = dayStart + 10 * H;
    const brandNew = computeDailyStats({ day, now, records: [], categories, anchor: null });
    assert.equal(brandNew.recordedMs, 0);
    assert.equal(brandNew.unrecordedMs, 0);
    assert.equal(brandNew.preAnchorMs, 10 * H);
    assert.equal(brandNew.remainingMs, 14 * H);

    const midAnchor = computeDailyStats({
        day,
        now,
        records: [rec('first', 'research', dayStart + 6 * H, dayStart + 8 * H)],
        categories,
        anchor: toWholeSecondIso(dayStart + 6 * H),
    });
    assert.equal(midAnchor.recordedMs, 2 * H);
    assert.equal(midAnchor.unrecordedMs, 2 * H);
    assert.equal(midAnchor.preAnchorMs, 6 * H);
    assert.equal(midAnchor.remainingMs, 14 * H);
}

// 3. Past day has 0 remaining time
{
    const pastStats = computeDailyStats({
        day,
        now: dayEnd + 5 * H,
        records: [rec('r', 'coding', dayStart, dayStart + 6 * H)],
        categories,
        anchor: toWholeSecondIso(dayStart),
    });
    assert.equal(pastStats.isToday, false);
    assert.equal(pastStats.recordedMs, 6 * H);
    assert.equal(pastStats.unrecordedMs, 18 * H);
    assert.equal(pastStats.remainingMs, 0);
    assert.equal(pastStats.remainingRatio, 0);
}

// 4. Archived unknown activity fallback
{
    const unknownStats = computeDailyStats({
        day,
        now: dayStart + 4 * H,
        records: [rec('u', 'missing-id', dayStart, dayStart + 2 * H)],
        categories,
        anchor: toWholeSecondIso(dayStart),
    });
    assert.equal(unknownStats.activities[0].name, '已归档活动');
    assert.equal(unknownStats.activities[0].archived, true);
}

// 5. DST 23-hour and 25-hour days
{
    const prevTz = process.env.TZ;
    process.env.TZ = 'America/New_York';
    try {
        const [s23, e23] = dayRange('2026-03-08');
        const dst23 = computeDailyStats({
            day: '2026-03-08',
            now: e23 + H,
            records: [rec('dst', 'research', s23, e23)],
            categories,
            anchor: toWholeSecondIso(s23),
        });
        assert.equal(dst23.dayHours, 23);
        assert.equal(dst23.recordedRatio, 1);

        const [s25, e25] = dayRange('2026-11-01');
        const dst25 = computeDailyStats({
            day: '2026-11-01',
            now: e25 + H,
            records: [rec('dst25', 'research', s25, s25 + 5 * H)],
            categories,
            anchor: toWholeSecondIso(s25),
        });
        assert.equal(dst25.dayHours, 25);
        assert.equal(dst25.recordedRatio, 0.2);
    } finally {
        if (prevTz === undefined) delete process.env.TZ;
        else process.env.TZ = prevTz;
    }
}

// 6. Component rendering checks
{
    const [s6] = dayRange(day);
    const now = s6 + 12 * H;
    const html = renderToStaticMarkup(createElement(DailyStatsCard, {
        day,
        now,
        records: [rec('r1', 'research', s6, s6 + 6 * H)],
        categories,
        anchor: toWholeSecondIso(s6),
    }));
    for (const expected of ['单日统计', '按全天 24 小时计算', '按活动', '按大类', '已记录活动', '25.0%', '科研', '学习与工作', '未记录', '今日剩余', '50.0%']) {
        assert.ok(html.includes(expected), `missing ${expected}`);
    }

    const emptyHtml = renderToStaticMarkup(createElement(DailyStatsCard, {
        day,
        now,
        records: [],
        categories,
        anchor: null,
    }));
    assert.ok(emptyHtml.includes('当天暂无具体活动记录'));
    assert.ok(emptyHtml.includes('首次记录前'));
}

console.log('PASS: daily stats durations, percentages, ratios, anchor edge cases, DST days and DailyStatsCard markup.');
