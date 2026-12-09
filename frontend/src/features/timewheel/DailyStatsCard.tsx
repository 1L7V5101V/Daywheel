import { useState } from 'react';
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
    const stats = computeDailyStats({ day, now, records, categories, anchor });
    const items = groupBy === 'activity' ? stats.activities : stats.categories;
    const remainingLabel = stats.isToday ? '今日剩余' : '当日剩余';

    const barLabel = `全天 ${stats.dayHours} 小时分布：已记录活动 ${formatStatPercent(stats.recordedRatio)}，未记录 ${formatStatPercent(stats.unrecordedRatio)}，${remainingLabel} ${formatStatPercent(stats.remainingRatio)}`;

    return (
        <section className="daily-stats-card" aria-labelledby="daily-stats-title">
            <header className="daily-stats-header">
                <div>
                    <h2 id="daily-stats-title">单日统计</h2>
                    <p className="muted">{day} · 按全天 {stats.dayHours} 小时计算</p>
                </div>
                <div className="daily-stats-tabs" role="group" aria-label="统计维度">
                    <button type="button" aria-pressed={groupBy === 'activity'} onClick={() => setGroupBy('activity')}>
                        按活动
                    </button>
                    <button type="button" aria-pressed={groupBy === 'category'} onClick={() => setGroupBy('category')}>
                        按大类
                    </button>
                </div>
            </header>

            <div className="daily-stats-summary">
                <div>
                    <span>已记录活动</span>
                    <strong className="font-mono-time">{formatStatPercent(stats.recordedRatio)}</strong>
                    <small className="font-mono-time">{formatStatDuration(stats.recordedMs)}</small>
                </div>
                <div>
                    <span>未记录</span>
                    <strong className="font-mono-time">{formatStatPercent(stats.unrecordedRatio)}</strong>
                    <small className="font-mono-time">{formatStatDuration(stats.unrecordedMs)}</small>
                </div>
                <div>
                    <span>{remainingLabel}</span>
                    <strong className="font-mono-time">{formatStatPercent(stats.remainingRatio)}</strong>
                    <small className="font-mono-time">{formatStatDuration(stats.remainingMs)}</small>
                </div>
            </div>

            <div className="daily-stats-bar" role="img" aria-label={barLabel}>
                {items.map(item => (
                    <span
                        key={item.id}
                        className="daily-stats-segment"
                        style={{ width: `${item.ratio * 100}%`, background: item.color }}
                        title={`${item.name} · ${formatStatDuration(item.ms)} (${formatStatPercent(item.ratio)})`}
                    />
                ))}
                {stats.unrecordedMs > 0 && (
                    <span
                        className="daily-stats-segment is-unrecorded"
                        style={{ width: `${stats.unrecordedRatio * 100}%` }}
                        title={`未记录 · ${formatStatDuration(stats.unrecordedMs)} (${formatStatPercent(stats.unrecordedRatio)})`}
                    />
                )}
                {stats.preAnchorMs > 0 && (
                    <span
                        className="daily-stats-segment is-pre-anchor"
                        style={{ width: `${stats.preAnchorRatio * 100}%` }}
                        title={`首次记录前 · ${formatStatDuration(stats.preAnchorMs)} (${formatStatPercent(stats.preAnchorRatio)})`}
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

            {items.length > 0 ? (
                <ul className="daily-stats-list">
                    {items.map(item => (
                        <li key={item.id} className="daily-stats-row">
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
                            <i className="activity-dot" style={{ background: 'var(--gray)' }} />
                            <span className="daily-stats-name">未记录</span>
                            <span className="daily-stats-value font-mono-time">
                                {formatStatDuration(stats.unrecordedMs)}
                                <strong>{formatStatPercent(stats.unrecordedRatio)}</strong>
                            </span>
                        </div>
                        <div className="daily-stats-track">
                            <div style={{ width: `${stats.unrecordedRatio * 100}%`, background: 'var(--gray)' }} />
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
