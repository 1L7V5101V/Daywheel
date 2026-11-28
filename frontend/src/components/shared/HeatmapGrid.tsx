import type { ReactNode } from 'react';
import { localDate } from '../../lib/timewheel';
import { heatColor, heatLevel, weekGrid } from '../../lib/calendar';
export interface HeatmapRow { id: string; name: string; color: string; maxValue?: number; days: { date: string; value: number }[] }
export interface HeatmapGridProps {
 from: string; to: string; rows: HeatmapRow[]; today?: string;
 formatValue?: (value: number, date: string, row: HeatmapRow) => string;
 legend?: ReactNode | ((row: HeatmapRow, maxValue: number) => ReactNode);
 onSelectDate?: (date: string) => void;
 year?: number; onYearChange?: (year: number) => void;
}
export default function HeatmapGrid({ from, to, rows, today = localDate(), formatValue = value => String(value), legend, onSelectDate, year, onYearChange }: HeatmapGridProps) {
 const weeks = weekGrid(from, to);
 let previousMonth = '';
 const labels = weeks.map(week => {
  const first = week.find(date => date && date.slice(8) === '01') ?? week.find(Boolean);
  const month = first?.slice(0, 7) ?? '';
  const label = month !== previousMonth ? `${Number(month.slice(5))}月` : '';
  previousMonth = month; return label;
 });
 return <div className="heatmap">
  {year !== undefined && onYearChange && <div className="actions"><button aria-label="上一年" onClick={() => onYearChange(year - 1)}>上一年</button><span className="font-mono-time">{year}</span><button aria-label="下一年" onClick={() => onYearChange(year + 1)}>下一年</button></div>}
  <div className="heatmap-scroll" tabIndex={0} role="region" aria-label="按周一排列的日期热力图">
   <div className="heatmap-months" style={{ gridTemplateColumns: `repeat(${weeks.length}, 14px)` }}>{labels.map((label, i) => <span key={i}>{label}</span>)}</div>
   {rows.map(row => {
    const values = new Map(row.days.filter(day => day.date >= from && day.date <= to).map(day => [day.date, day.value]));
    const maxValue = row.maxValue ?? Math.max(0, ...values.values());
    return <div className="heatmap-row" key={row.id}><h3><i className="activity-dot" style={{ background: row.color }}/>{row.name}</h3>
     <div className="heatmap-grid" style={{ gridTemplateColumns: `repeat(${weeks.length}, 14px)` }}>
      {weeks.flatMap((week, column) => week.map((date, day) => date ? <button key={date} type="button" className="heatmap-cell" style={{ gridColumn: column + 1, gridRow: day + 1, background: heatColor(heatLevel(values.get(date) ?? 0, maxValue), row.color) }} disabled={date > today || !onSelectDate} title={`${date} · ${formatValue(values.get(date) ?? 0, date, row)}`} aria-label={`${date} · ${formatValue(values.get(date) ?? 0, date, row)}`} onClick={() => onSelectDate?.(date)}/> : null))}
     </div>
     <div className="heatmap-legend">{typeof legend === 'function' ? legend(row, maxValue) : legend ?? <><span>0</span>{[0, 1, 2, 3, 4].map(level => <i key={level} style={{ background: heatColor(level, row.color) }}/>)}<span>{maxValue}</span></>}</div>
    </div>;
   })}
  </div>
 </div>;
}
