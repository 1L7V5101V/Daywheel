import type { CalendarComparisonResponse, ComparisonTimedItem } from '../../api/calendar';
import { LoadError } from '../../components/shared/Feedback';
import { elapsedTime } from '../../lib/calendar';

const statusLabels: Record<ComparisonTimedItem['status'], string> = {
 upcoming: '即将开始', in_progress: '进行中', completed_recorded: '已记录', completed_unrecorded: '未记录',
};

export default function PlannedComparisonPanel({ data, pending, error, onRetry }: {
 data?: CalendarComparisonResponse; pending: boolean; error: Error | null; onRetry: () => void;
}) {
 const summary = data?.summary;
 const time = (value: string) => new Date(value).toLocaleTimeString('zh-CN', { timeZone: data?.tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
 return <section className="planned-comparison" aria-labelledby="comparison-title" aria-busy={pending}>
  <header className="comparison-heading"><h2 id="comparison-title">计划与实际对比</h2><p className="muted">按日程时间段对照实际记录，全天日程不计入计划时长。</p></header>
  {error && <LoadError error={error} retry={onRetry}/>}
  {pending && !data && <p role="status" className="schedule-empty">正在读取对比…</p>}
  {summary && <>
   <div className="comparison-summary">
    {[['计划时长', elapsedTime(summary.planned_seconds)], ['实际记录', elapsedTime(summary.actual_recorded_seconds)], ['计划内记录', elapsedTime(summary.overlap_recorded_seconds)], ['执行覆盖率', summary.coverage_ratio != null ? Math.round(summary.coverage_ratio * 100) + '%' : '—']].map(([label, value]) => <div key={label}><span>{label}</span><strong>{value}</strong></div>)}
   </div>
   <p className="comparison-note muted">覆盖率按已经过的计划时段计算。计划外实际记录 {elapsedTime(summary.unplanned_actual_seconds)}。重叠计划的汇总时长去重，逐项记录可能重复归属。</p>
   {data.days.map(day => <div className="comparison-day" key={day.date}>
    {data.days.length > 1 && <h3>{day.date}</h3>}
    {day.all_day_events.length > 0 && <div className="comparison-all-day" aria-label="全天日程">{day.all_day_events.map(item => <span className="comparison-pill" key={`${item.event_id}:${item.occurrence_date}`}><i className="activity-dot" style={{ background: item.color }}/><span>全天 · {item.title}</span></span>)}</div>}
    <ul className="comparison-events">{day.timed_items.map(item => {
     const percent = item.planned_seconds > 0 ? Math.max(0, Math.min(100, item.recorded_during_seconds / item.planned_seconds * 100)) : 0;
     return <li key={`${item.event_id}:${item.occurrence_date}`} className="comparison-event">
      <div className="comparison-event-heading"><h3><i className="activity-dot" style={{ background: item.color }}/>{item.title}</h3><span className={`comparison-status status-${item.status}`}>{statusLabels[item.status]}</span></div>
      <p className="muted">{time(item.clipped_start_at)}–{time(item.clipped_end_at) === '00:00' ? '24:00' : time(item.clipped_end_at)} · {item.calendar_name}{item.read_only && ' · 只读'}</p>
      <div className="comparison-coverage" role="progressbar" aria-label={`${item.title} 已记录比例`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(percent)}><span style={{ width: `${percent}%`, background: item.color }}/></div>
      <p className="comparison-durations"><span>已记录 {elapsedTime(item.recorded_during_seconds)}</span><span>未记录 {elapsedTime(item.unrecorded_during_seconds)}</span></p>
      {item.breakdown.length > 0 && <div className="comparison-breakdown">{item.breakdown.map(activity => <span className="comparison-pill" key={activity.activity_type_id} title={activity.category_name}><i className="activity-dot" style={{ background: activity.color }}/><span>{activity.activity_type_name} · {elapsedTime(activity.seconds)}</span></span>)}</div>}
     </li>;
    })}</ul>
   </div>)}
   {data.days.every(day => day.timed_items.length === 0) && <p className="schedule-empty">当天没有定时日程，实际记录仍计入汇总。</p>}
  </>}
 </section>;
}
