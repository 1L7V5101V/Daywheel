import YearNavigation from './YearNavigation';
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
function computeBestStreak(weeks: (string | null)[][], values: Map<string, number>, today: string): number {
 let best = 0;
 let run = 0;
 for (const week of weeks) {
  for (const date of week) {
   if (!date || date > today) continue;
   if ((values.get(date) ?? 0) > 0) {
    run++;
    if (run > best) best = run;
   } else {
    run = 0;
   }
  }
 }
 return best;
}
function formatWeekday(date: string): string {
 const d = new Date(`${date}T00:00:00`);
 if (Number.isNaN(d.getTime())) return '';
 return '周' + '日一二三四五六'[d.getDay()];
}
function updateTooltip(target: HTMLElement | null, info?: { date: string; label: string; color: string }) {
 const root = target?.closest<HTMLElement>('.heatmap');
 const tip = root?.querySelector<HTMLElement>('.heatmap-tooltip');
 if (!tip) return;
 if (!target || !info) {
  tip.classList.remove('is-open');
  tip.hidden = true;
  return;
 }
 const rect = target.getBoundingClientRect();
 const x = Math.round(rect.left + rect.width / 2);
 const y = Math.round(rect.top);
 tip.style.setProperty('--tip-x', `${x}px`);
 tip.style.setProperty('--tip-y', `${y}px`);
 const dot = tip.querySelector<HTMLElement>('.heatmap-tooltip-dot');
 const dateEl = tip.querySelector<HTMLElement>('.heatmap-tooltip-date');
 const valueEl = tip.querySelector<HTMLElement>('.heatmap-tooltip-value');
 if (dot) dot.style.background = info.color;
 if (dateEl) dateEl.textContent = `${info.date} ${formatWeekday(info.date)}`;
 if (valueEl) valueEl.textContent = info.label;
 if (tip.hidden) {
  tip.hidden = false;
  requestAnimationFrame(() => tip.classList.add('is-open'));
 } else {
  tip.classList.add('is-open');
 }
}
function setRowFilter(target: HTMLElement, level: number | null, toggle = false) {
 const rowEl = target.closest<HTMLElement>('.heatmap-row');
 if (!rowEl) return;
 const next = toggle && rowEl.dataset.filterLevel === String(level) ? null : level;
 if (next === null) delete rowEl.dataset.filterLevel;
 else rowEl.dataset.filterLevel = String(next);
 rowEl.querySelectorAll<HTMLButtonElement>('.heatmap-legend-swatch').forEach(btn => {
  const active = next !== null && btn.dataset.swatchLevel === String(next);
  btn.classList.toggle('is-active', active);
  btn.setAttribute('aria-pressed', String(active));
 });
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
 return <div className="heatmap" onPointerLeave={event => updateTooltip(event.currentTarget)}>
  {year !== undefined && onYearChange && <YearNavigation year={year} current={Number(today.slice(0, 4))} onChange={onYearChange}/>}
  <div className="scroll-frame"><div className="heatmap-scroll" tabIndex={0} role="region" aria-label="按周一排列的日期热力图" onScroll={event => updateTooltip(event.currentTarget)}>
   <div className="heatmap-months" style={{ gridTemplateColumns: `repeat(${weeks.length}, 14px)` }}>{labels.map((label, i) => <span key={i}>{label}</span>)}</div>
   {rows.map(row => {
    const values = new Map(row.days.filter(day => day.date >= from && day.date <= to).map(day => [day.date, day.value]));
    const maxValue = row.maxValue ?? Math.max(0, ...values.values());
    const bestStreak = computeBestStreak(weeks, values, today);
    return <div className="heatmap-row" key={row.id}>
     <h3 className="heatmap-row-title">
      <span className="heatmap-row-name"><i className="activity-dot" style={{ background: row.color }}/>{row.name}</span>
      {bestStreak > 1 && <span className="heatmap-streak font-mono-time" title={`最长连续 ${bestStreak} 天`}>连续 {bestStreak} 天</span>}
     </h3>
     <div className="heatmap-grid" style={{ gridTemplateColumns: `repeat(${weeks.length}, 14px)` }}>
      {weeks.flatMap((week, column) => week.map((date, day) => {
       if (!date) return null;
       const val = values.get(date) ?? 0;
       const level = heatLevel(val, maxValue);
       const label = formatValue(val, date, row);
       return <button
        key={date}
        type="button"
        className="heatmap-cell"
        data-level={level}
        style={{ gridColumn: column + 1, gridRow: day + 1, background: heatColor(level, row.color) }}
        disabled={date > today || !onSelectDate}
        title={`${date} · ${label}`}
        aria-label={`${date} · ${label}`}
        onPointerEnter={event => updateTooltip(event.currentTarget, { date, label, color: row.color })}
        onFocus={event => updateTooltip(event.currentTarget, { date, label, color: row.color })}
        onBlur={event => updateTooltip(event.currentTarget)}
        onClick={() => onSelectDate?.(date)}
       />;
      }))}
     </div>
     <div className="heatmap-legend" onPointerLeave={event => setRowFilter(event.currentTarget, null)}>
      {typeof legend === 'function' ? legend(row, maxValue) : legend ?? <>
       <span>0</span>
       {[0, 1, 2, 3, 4].map(level => (
        <button
         key={level}
         type="button"
         className="heatmap-legend-swatch"
         data-swatch-level={level}
         style={{ background: heatColor(level, row.color) }}
         aria-label={`高亮活跃等级 ${level}`}
         aria-pressed={false}
         onPointerEnter={event => setRowFilter(event.currentTarget, level)}
         onFocus={event => setRowFilter(event.currentTarget, level)}
         onBlur={event => setRowFilter(event.currentTarget, null)}
         onClick={event => setRowFilter(event.currentTarget, level, true)}
        />
       ))}
       <span>{maxValue}</span>
      </>}
     </div>
    </div>;
   })}
  </div></div>
  <div className="heatmap-tooltip" role="tooltip" hidden>
   <span className="heatmap-tooltip-dot" aria-hidden="true"/>
   <span className="heatmap-tooltip-date font-mono-time"/>
   <strong className="heatmap-tooltip-value"/>
  </div>
 </div>;
}
