import { useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import { deviceTimeZone, getHeatmapStats, getMonthStats, timewheelApi } from '../../api/timewheel';
import MiniTimeWheel from '../../components/shared/MiniTimeWheel';
import HeatmapGrid from '../../components/shared/HeatmapGrid';
import { LoadError } from '../../components/shared/Feedback';
import { dayHref, elapsedTime, heatColor, hours, monthRange, shiftMonth, validDate, weekGrid } from '../../lib/calendar';
import { localDate } from '../../lib/timewheel';
import TimeWheelHeader from './TimeWheelHeader';
export default function TimeWheelHistoryPage() {
 const today = localDate();
 const tz = deviceTimeZone();
 const navigate = useNavigate();
 const [month, setMonth] = useState(today.slice(0, 7));
 const [year, setYear] = useState(Number(today.slice(0, 4)));
 const [mode, setMode] = useState('year');
 const [customFrom, setCustomFrom] = useState(today.slice(0, 4) + '-01-01');
 const [customTo, setCustomTo] = useState(today);
 const [filter, setFilter] = useState('all');
 const [from, to] = mode === 'year' ? [`${year}-01-01`, `${year}-12-31`] : mode === 'month' ? monthRange(month) : [customFrom, customTo];
 const rangeValid = validDate(from) && validDate(to) && from <= to;
 const categories = useQuery({ queryKey: ['timewheel', 'categories'], queryFn: () => timewheelApi.categories(true), staleTime: 30_000 });
 const monthly = useQuery({ queryKey: ['timewheel', 'stats', 'month', month, tz], queryFn: () => getMonthStats(month, tz), staleTime: 30_000, placeholderData: keepPreviousData });
 const selection = filter.startsWith('category:') ? { category_id: filter.slice(9) } : filter.startsWith('type:') ? { type_id: filter.slice(5) } : {};
 const heatmap = useQuery({ queryKey: ['timewheel', 'stats', 'heatmap', from, to, tz, filter], queryFn: async () => ({ ...await getHeatmapStats(from, to, selection, tz), rangeFrom: from, rangeTo: to }), enabled: rangeValid, staleTime: 30_000, placeholderData: keepPreviousData });
 const days = new Map(monthly.data?.days.map(day => [day.date, day]));
 const displayMonth = monthly.data?.month ?? month;
 const [monthFrom, monthTo] = monthRange(displayMonth);
 const totals = monthly.data ? [...monthly.data.category_totals, { category_id: 'unrecorded', name: '未记录', color: 'var(--gray)', archived: false, duration_seconds: monthly.data.unrecorded_seconds }] : [];
 const total = totals.reduce((sum, item) => sum + item.duration_seconds, 0);
 const summary = heatmap.data?.summary;
 return <section className="timewheel-page history-page"><TimeWheelHeader description="回看时间的去向" controls={<div className="date-navigation"><button aria-label="上一月" onClick={() => setMonth(shiftMonth(month, -1))}><ChevronLeft size={18}/></button><label className="date-label"><span className="sr-only">查看月份</span><input type="month" className="font-mono-time" value={month} onChange={e => { if (e.target.value) setMonth(e.target.value); }}/></label><button aria-label="下一月" onClick={() => setMonth(shiftMonth(month, 1))}><ChevronRight size={18}/></button><button onClick={() => setMonth(today.slice(0, 7))}>本月</button></div>}/>
  <section className="history-section" aria-labelledby="calendar-title"><h2 id="calendar-title">月历</h2>
   {monthly.error && <LoadError error={monthly.error} retry={() => void monthly.refetch()}/>}
   {monthly.isPending ? <p className="timewheel-loading" role="status">正在读取月历…</p> : monthly.data && <div className="month-calendar">{['一', '二', '三', '四', '五', '六', '日'].map(day => <span className="weekday" key={day}>周{day}</span>)}{weekGrid(monthFrom, monthTo).flatMap((week, i) => week.map((date, j) => date ? <Link key={date} to={dayHref(date)} className={'calendar-day' + (date === today ? ' is-today' : '')} aria-label={`查看 ${date} 的圆盘`}><span className="font-mono-time">{Number(date.slice(8))}</span><MiniTimeWheel day={days.get(date)}/></Link> : <span key={`${i}-${j}`}/>))}</div>}
  </section>
  <section className="history-section" aria-labelledby="totals-title"><h2 id="totals-title">本月大类统计 <span className="muted">{displayMonth}</span></h2>{monthly.isPending && <p className="timewheel-loading" role="status">正在读取统计…</p>}{monthly.data && <><ul className="category-totals">{totals.map(item => <li key={item.category_id}><div className="total-label"><i className="activity-dot" style={{ background: item.color }}/><span>{item.name}</span>{item.archived && <span className="badge">已归档</span>}<span className="font-mono-time">{elapsedTime(item.duration_seconds)}</span></div><div className="total-track"><div style={{ width: `${total ? item.duration_seconds / total * 100 : 0}%`, background: item.color }}/></div></li>)}</ul>{total === 0 && <p className="muted">本月尚无记录。</p>}</>}</section>
  <section className="history-section" aria-labelledby="heatmap-title"><h2 id="heatmap-title">热力图</h2><div className="history-filters"><label>时间范围<select value={mode} onChange={e => setMode(e.target.value)}><option value="year">全年</option><option value="month">本月</option><option value="custom">自定义</option></select></label><label>活动分类<select value={filter} onChange={e => setFilter(e.target.value)}><option value="all">全部活动</option>{[false, true].map(archived => <optgroup key={String(archived)} label={archived ? '已归档' : '当前分类'}>{categories.data?.categories.flatMap(category => [!!category.archived_at === archived && <option key={category.id} value={`category:${category.id}`}>{category.name} · 大类</option>, ...category.types.filter(type => !!(category.archived_at || type.archived_at) === archived).map(type => <option key={type.id} value={`type:${type.id}`}>{category.name} / {type.name}</option>)])}</optgroup>)}</select></label></div>
   {categories.error && <LoadError error={categories.error} retry={() => void categories.refetch()}/>}
   {mode === 'custom' && <div className="history-filters"><label>开始日期<input type="date" value={customFrom} onChange={e => setCustomFrom(e.target.value)}/></label><label>结束日期<input type="date" value={customTo} onChange={e => setCustomTo(e.target.value)}/></label></div>}
   {!rangeValid && <p role="alert">请选择有效的起止日期，结束日期不能早于开始日期。</p>}
   {rangeValid && heatmap.error && <LoadError error={heatmap.error} retry={() => void heatmap.refetch()}/>}
   {rangeValid && heatmap.isPending && <p className="timewheel-loading" role="status">正在读取热力图…</p>}
   {rangeValid && heatmap.data && <><HeatmapGrid from={heatmap.data.rangeFrom} to={heatmap.data.rangeTo} year={mode === 'year' ? year : undefined} onYearChange={setYear} today={localDate(new Date(heatmap.data.server_now))} rows={[{ id: filter, name: heatmap.data.selection.name, color: heatmap.data.selection.color, days: heatmap.data.days.map(day => ({ date: day.date, value: day.duration_seconds })) }]} formatValue={elapsedTime} onSelectDate={date => navigate(dayHref(date))} legend={(row, max) => <><span>0h</span>{[0, 1, 2, 3, 4].map(level => <i key={level} style={{ background: heatColor(level, row.color) }}/>)}<span>{hours(max)}</span></>}/>{heatmap.data.days.every(day => day.duration_seconds === 0) && <p className="muted">此范围内没有所选活动的记录。</p>}{summary && <><div className="stats-summary"><div><span>累计时长</span><strong className="font-mono-time">{elapsedTime(summary.total_seconds)}</strong></div><div><span>日均时长</span><strong className="font-mono-time">{hours(summary.daily_average_seconds)}</strong></div><div><span>记录天数</span><strong className="font-mono-time">{summary.recorded_days} 天</strong></div></div><p className="muted">日均按范围内已有具体活动的 {summary.average_denominator_days} 天计算，整天未记录的日期不计入。</p></>}</>}
   {mode === 'year' && !heatmap.data && <div className="actions"><button onClick={() => setYear(year - 1)}>上一年</button><span>{year}</span><button onClick={() => setYear(year + 1)}>下一年</button></div>}
  </section>
 </section>;
}
