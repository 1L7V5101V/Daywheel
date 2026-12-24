import MotionNav from '../../components/shared/MotionNav';
import NumberPop from '../../components/shared/NumberPop';
import { useState, type CSSProperties } from 'react';
import type { ActivityRecord, Categories } from '../../api/timewheel';
import { computeDailyStats, formatStatDuration, formatStatPercent } from './dailyStats';

interface Props {
    day: string;
    now: number;
    records: ActivityRecord[];
    categories: Categories;
    anchor: string | null;
}

export default function DailyStatsCard({ day, now, records, categories, anchor }: Props) {
    const [groupBy, setGroupBy] = useState<'activity' | 'category'>('activity');
    const [hoveredId, setHoveredId] = useState<string | null>(null);
    const stats = computeDailyStats({ day, now, records, categories, anchor });
    const items = groupBy === 'activity' ? stats.activities : stats.categories;
    const remainingLabel = stats.isToday ? '今日剩余' : '当日剩余';

    const barLabel = `全天 ${stats.dayHours} 小时分布：已记录活动 ${formatStatPercent(stats.recordedRatio)}，未记录 ${formatStatPercent(stats.unrecordedRatio)}，${remainingLabel} ${formatStatPercent(stats.remainingRatio)}`;

    // Build ordered segment metadata for the gliding storage-meter breakdown pill (D3 Motion Recipe #10 & #26).
    const segments: { id: string; name: string; color: string; ms: number; ratio: number; centerPct: number }[] = [];
    let cursorPct = 0;
    for (const item of items) {
        const pct = item.ratio * 100;
        segments.push({ id: item.id, name: item.name, color: item.color, ms: item.ms, ratio: item.ratio, centerPct: cursorPct + pct / 2 });
        cursorPct += pct;
    }
    if (stats.unrecordedMs > 0) {
        const pct = stats.unrecordedRatio * 100;
        segments.push({ id: '__unrecorded', name: '未记录', color: 'var(--unrecorded, var(--gray))', ms: stats.unrecordedMs, ratio: stats.unrecordedRatio, centerPct: cursorPct + pct / 2 });
        cursorPct += pct;
    }
    if (stats.preAnchorMs > 0) {
        const pct = stats.preAnchorRatio * 100;
        segments.push({ id: '__pre_anchor', name: '首次记录前', color: 'var(--line)', ms: stats.preAnchorMs, ratio: stats.preAnchorRatio, centerPct: cursorPct + pct / 2 });
        cursorPct += pct;
    }
    const activeSegment = hoveredId ? segments.find(seg => seg.id === hoveredId) ?? null : null;

    return (
        <section className="daily-stats-card" aria-labelledby="daily-stats-title">
            <header className="daily-stats-header">
                <div>
                    <h2 id="daily-stats-title">单日统计</h2>
                    <p className="muted">{day} · 按全天 {stats.dayHours} 小时计算</p>
                </div>
                <MotionNav segmented as="div" selected={groupBy} className="daily-stats-tabs" role="group" aria-label="统计维度">
                    <button type="button" aria-pressed={groupBy === 'activity'} onClick={() => setGroupBy('activity')}>
                        按活动
                    </button>
                    <button type="button" aria-pressed={groupBy === 'category'} onClick={() => setGroupBy('category')}>
                        按大类
                    </button>
                </MotionNav>
            </header>

            <div className="daily-stats-summary">
                <div>
                    <span>已记录活动</span>
                    <strong className="font-mono-time"><NumberPop text={formatStatPercent(stats.recordedRatio)} /></strong>
                    <small className="font-mono-time"><NumberPop text={formatStatDuration(stats.recordedMs)} /></small>
                </div>
                <div>
                    <span>未记录</span>
                    <strong className="font-mono-time"><NumberPop text={formatStatPercent(stats.unrecordedRatio)} /></strong>
                    <small className="font-mono-time"><NumberPop text={formatStatDuration(stats.unrecordedMs)} /></small>
                </div>
                <div>
                    <span>{remainingLabel}</span>
                    <strong className="font-mono-time"><NumberPop text={formatStatPercent(stats.remainingRatio)} /></strong>
                    <small className="font-mono-time"><NumberPop text={formatStatDuration(stats.remainingMs)} /></small>
                </div>
            </div>

            <div className="daily-stats-bar-wrap" onPointerLeave={() => setHoveredId(null)}>
                <div
                    className={'daily-stats-pill' + (activeSegment ? ' is-visible' : '')}
                    aria-hidden="true"
                    style={{ '--pill-x': `${Math.min(88, Math.max(12, activeSegment?.centerPct ?? 50))}%` } as CSSProperties}
                >
                    {activeSegment && (
                        <>
                            <i className="activity-dot" style={{ background: activeSegment.color }} />
                            <span className="daily-stats-pill-name">{activeSegment.name}</span>
                            <strong className="font-mono-time">{formatStatDuration(activeSegment.ms)}</strong>
                            <span className="daily-stats-pill-pct font-mono-time">{formatStatPercent(activeSegment.ratio)}</span>
                        </>
                    )}
                </div>
                <div className={'daily-stats-bar' + (hoveredId ? ' has-hover' : '')} role="img" aria-label={barLabel}>
                {items.map(item => (
                    <span
                        key={item.id}
                        className={'daily-stats-segment' + (hoveredId === item.id ? ' is-highlighted' : '')}
                        style={{ width: `${item.ratio * 100}%`, background: item.color }}
                        title={`${item.name} · ${formatStatDuration(item.ms)} (${formatStatPercent(item.ratio)})`}
                        onPointerEnter={() => setHoveredId(item.id)}
                    />
                ))}
                {stats.unrecordedMs > 0 && (
                    <span
                        className={'daily-stats-segment is-unrecorded' + (hoveredId === '__unrecorded' ? ' is-highlighted' : '')}
                        style={{ width: `${stats.unrecordedRatio * 100}%` }}
                        title={`未记录 · ${formatStatDuration(stats.unrecordedMs)} (${formatStatPercent(stats.unrecordedRatio)})`}
                        onPointerEnter={() => setHoveredId('__unrecorded')}
                    />
                )}
                {stats.preAnchorMs > 0 && (
                    <span
                        className={'daily-stats-segment is-pre-anchor' + (hoveredId === '__pre_anchor' ? ' is-highlighted' : '')}
                        style={{ width: `${stats.preAnchorRatio * 100}%` }}
                        title={`首次记录前 · ${formatStatDuration(stats.preAnchorMs)} (${formatStatPercent(stats.preAnchorRatio)})`}
                        onPointerEnter={() => setHoveredId('__pre_anchor')}
                    />
                )}
                {stats.remainingMs > 0 && (
                    <span
                        className="daily-stats-segment is-remaining"
                        style={{ width: `${stats.remainingRatio * 100}%` }}
                        title={`${remainingLabel} · ${formatStatDuration(stats.remainingMs)} (${formatStatPercent(stats.remainingRatio)})`}
                    />
                )}
                </div>
            </div>

            {items.length > 0 ? (
                <ul className="daily-stats-list" onPointerLeave={() => setHoveredId(null)}>
                    {items.map(item => (
                        <li
                            key={item.id}
                            className={'daily-stats-row' + (hoveredId === item.id ? ' is-highlighted' : '')}
                            onPointerEnter={() => setHoveredId(item.id)}
                        >
                            <div className="daily-stats-row-head">
                                <i className="activity-dot" style={{ background: item.color }} />
                                <span
                                    className="daily-stats-name"
                                    title={groupBy === 'activity' && item.categoryName ? `${item.categoryName} / ${item.name}` : item.name}
                                >
                                    {item.name}
                                </span>
                                {groupBy === 'activity' && item.categoryName && (
                                    <span className="daily-stats-category muted">{item.categoryName}</span>
                                )}
                                {item.archived && <span className="badge">已归档</span>}
                                <span className="daily-stats-value font-mono-time">
                                    {formatStatDuration(item.ms)}
                                    <strong>{formatStatPercent(item.ratio)}</strong>
                                </span>
                            </div>
                            <div className="daily-stats-track">
                                <div style={{ width: `${item.ratio * 100}%`, background: item.color }} />
                            </div>
                        </li>
                    ))}
                </ul>
            ) : (
                <p className="daily-stats-empty muted">当天暂无具体活动记录。</p>
            )}

            <ul className="daily-stats-list daily-stats-meta">
                {stats.unrecordedMs > 0 && (
                    <li className="daily-stats-row">
                        <div className="daily-stats-row-head">
                            <i className="activity-dot" style={{ background: 'var(--unrecorded, var(--gray))' }} />
                            <span className="daily-stats-name">未记录</span>
                            <span className="daily-stats-value font-mono-time">
                                {formatStatDuration(stats.unrecordedMs)}
                                <strong>{formatStatPercent(stats.unrecordedRatio)}</strong>
                            </span>
                        </div>
                        <div className="daily-stats-track">
                            <div style={{ width: `${stats.unrecordedRatio * 100}%`, background: 'var(--unrecorded, var(--gray))' }} />
                        </div>
                    </li>
                )}
                {stats.preAnchorMs > 0 && (
                    <li className="daily-stats-row">
                        <div className="daily-stats-row-head">
                            <i className="activity-dot" style={{ background: 'var(--line)' }} />
                            <span className="daily-stats-name">首次记录前</span>
                            <span className="daily-stats-value font-mono-time">
                                {formatStatDuration(stats.preAnchorMs)}
                                <strong>{formatStatPercent(stats.preAnchorRatio)}</strong>
                            </span>
                        </div>
                        <div className="daily-stats-track">
                            <div style={{ width: `${stats.preAnchorRatio * 100}%`, background: 'var(--line)' }} />
                        </div>
                    </li>
                )}
                <li className="daily-stats-row">
                    <div className="daily-stats-row-head">
                        <i className="activity-dot is-remaining" />
                        <span className="daily-stats-name">{remainingLabel}</span>
                        <span className="daily-stats-value font-mono-time">
                            {formatStatDuration(stats.remainingMs)}
                            <strong>{formatStatPercent(stats.remainingRatio)}</strong>
                        </span>
                    </div>
                    <div className="daily-stats-track">
                        <div style={{ width: `${stats.remainingRatio * 100}%`, background: 'var(--muted)', opacity: 0.35 }} />
                    </div>
                </li>
            </ul>
        </section>
    );
}
