import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { journalApi, type JournalSummary } from '../../api/journal';
import { LoadError } from '../../components/shared/Feedback';
import HeatmapGrid from '../../components/shared/HeatmapGrid';
import { heatColor, monthRange, shiftMonth, weekGrid } from '../../lib/calendar';
import { canRecord, commonOccurrence, journalHref, percent, toggleJournalItem } from '../../lib/journal';
import JournalHeader from './JournalHeader';
import DateNavigation from '../../components/shared/DateNavigation';
function Summary({ title, summary, count }: { title: string; summary: JournalSummary; count: number }) {
 const common = commonOccurrence(summary, count);
 return <section className="journal-summary"><h3>{title}</h3><div className="scroll-frame journal-table-frame"><div className="journal-table-scroll"><table><thead><tr><th>日志项</th><th>累计天数</th><th>占比</th><th>最长连续天数</th></tr></thead><tbody>{summary.items.map(item => <tr key={item.item_id}><th><i className="activity-dot" style={{ background: item.color }}/>{item.name}</th><td className="font-mono-time">{item.recorded_days}</td><td className="font-mono-time">{percent(item.ratio)}</td><td className="font-mono-time">{item.longest_streak}</td></tr>)}{common && <tr><th>{common.label}</th><td className="font-mono-time">{common.days}</td><td className="font-mono-time">{common.percentage}</td><td aria-label="不适用">—</td></tr>}</tbody></table></div></div><p className="muted">范围内已过去 <span className="font-mono-time">{summary.elapsed_days}</span> 天</p></section>;
}
export default function JournalStatsPage() {
 const navigate = useNavigate();
 const items = useQuery({ queryKey: ['journal', 'items'], queryFn: () => journalApi.items(true) });
 // Undefined ranges use the server's primary-timezone calendar, including at midnight.
 const [month, setMonth] = useState<string>();
 const [year, setYear] = useState<string>();
 const [selection, setSelection] = useState<string[]>();
 const [archived, setArchived] = useState(false);
 const [notice, setNotice] = useState('');
 const ids = (selection ?? (items.data ?? []).filter(item => !item.archived_at).slice(0, 1).map(item => item.id)).filter(id => items.data?.some(item => item.id === id));
 const stats = useQuery({ queryKey: ['journal', 'stats', month, year, ids], queryFn: () => journalApi.stats(month ?? '', year ?? '', ids), enabled: !!items.data, placeholderData: keepPreviousData });
 const data = stats.data;
 function toggle(id: string) { const next = toggleJournalItem(ids, id); setNotice(next === ids ? '最多选择 5 项' : ''); setSelection(next); }
 const drill = (date: string) => { if (canRecord(date, data?.server_today)) navigate(journalHref(date)); };
 return <section className="module-page journal-page" aria-busy={stats.isFetching}><JournalHeader/>
  <nav className="journal-filters" aria-label="筛选日志项">{(items.data ?? []).filter(item => !item.archived_at).map(item => <button key={item.id} aria-pressed={ids.includes(item.id)} onClick={() => toggle(item.id)}><i className="activity-dot" style={{ background: item.color }}/>{item.name}</button>)}<button aria-expanded={archived} onClick={() => setArchived(!archived)}>已归档</button>{archived && <div className="journal-archived"><span className="muted">已归档</span>{(items.data ?? []).filter(item => item.archived_at).map(item => <button key={item.id} aria-pressed={ids.includes(item.id)} onClick={() => toggle(item.id)}><i className="activity-dot" style={{ background: item.color }}/>{item.name}</button>)}</div>}</nav>
  {notice && <p role="status" className="feedback">{notice}</p>}{items.error && <LoadError error={items.error} retry={() => void items.refetch()}/>}{stats.error && <LoadError error={stats.error} retry={() => void stats.refetch()}/>}{((items.isPending && !items.data) || (stats.isPending && !stats.data)) && <p role="status">正在读取统计…</p>}
  {!ids.length && items.data && <p className="feedback">请选择日志项查看统计，可叠加对比最多 5 项。</p>}
  {data && ids.length > 0 && <>
   <section className="journal-stats-section"><div className="journal-toolbar journal-month-toolbar"><h2>月度日历</h2><DateNavigation type="month" value={month ?? data.month} label="统计月份" current={data.server_today.slice(0, 7)} onChange={setMonth} onPrevious={() => setMonth(previous => shiftMonth(previous ?? data.month, -1))} onNext={() => setMonth(previous => shiftMonth(previous ?? data.month, 1))} previousLabel="上月" nextLabel="下月" previousDisabled={(month ?? data.month) === '0001-01'} nextDisabled={(month ?? data.month) === '9999-12'} min="0001-01" max="9999-12"/></div>
    <div className="journal-month">{'一二三四五六日'.split('').map(day => <span className="journal-weekday" key={day}>周{day}</span>)}{weekGrid(...monthRange(data.month)).flat().map((date, index) => {
     if (!date) return <span key={'blank' + index}/>;
     const counts = data.month_days.find(day => day.date === date)?.counts ?? {};
     const hits = data.items.filter(item => (counts[item.id] ?? 0) >= 1);
     const single = data.items.length === 1 ? data.items[0] : undefined;
     const title = date + ' · ' + (single ? `${single.name} ${counts[single.id] ?? 0} 次` : hits.map(item => `${item.name} ${counts[item.id]} 次`).join('，') || '无记录');
     return <button key={date} className={'journal-month-day' + (hits.length ? ' has-records' : '')} disabled={!canRecord(date, data.server_today)} title={title} aria-label={title} onClick={() => drill(date)}>{hits.length > 0 && <span className="journal-day-fill" aria-hidden="true">{hits.map(item => <span key={item.id} style={{ background: item.color }}/>)}</span>}<span className="journal-day-number font-mono-time">{Number(date.slice(8))}</span></button>;
    })}</div>
   </section>
   <section className="journal-stats-section"><h2>年度热力图</h2><HeatmapGrid from={data.year + '-01-01'} to={data.year + '-12-31'} today={data.server_today} year={Number(year ?? data.year)} onYearChange={value => { if (value >= 1 && value <= 9999) setYear(String(value).padStart(4, '0')); }} rows={data.year_series.map(series => ({ id: series.item_id, name: series.name, color: series.color, maxValue: series.max_count, days: series.days.map(day => ({ date: day.date, value: day.count })) }))} formatValue={(value, _date, row) => `${row.name} ${value} 次`} onSelectDate={drill} legend={(row, max) => <><span>0 次</span>{(max <= 1 ? [0, 4] : [0, 1, 2, 3, 4]).map(level => <i key={level} style={{ background: heatColor(level, row.color) }}/>)}<span>{max} 次</span></>}/></section>
   <section className="journal-stats-section"><h2>汇总指标</h2><Summary title={data.month + ' 月度'} summary={data.month_summary} count={data.items.length}/><Summary title={data.year + ' 年度'} summary={data.year_summary} count={data.items.length}/></section>
  </>}
 </section>;
}
