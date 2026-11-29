import type { CalendarOccurrence } from '../../api/calendar';
import { groupOccurrencesByDay } from '../../lib/calendarEvents';
import { occurrenceKey } from '../../lib/calendarGrid';
import { localDate } from '../../lib/timewheel';
import CalendarEventChip from './CalendarEventChip';

export default function MonthGridView({ days, month, occurrences, onSelectDay, onOpen, disabled }: {
 days: string[]; month: string; occurrences: CalendarOccurrence[]; onSelectDay: (day: string) => void;
 onOpen: (item: CalendarOccurrence) => void; disabled: boolean;
}) {
 const groups = groupOccurrencesByDay(occurrences, days), today = localDate();
 return <div className="calendar-month" aria-label={`${month} 月视图`}>
  <div className="calendar-month-weekdays">{[...'一二三四五六日'].map(day => <span key={day}>周{day}</span>)}</div>
  <div className="calendar-month-grid">{days.map(day => <section key={day} aria-label={day}
   className={`calendar-month-cell${day.slice(0, 7) !== month ? ' is-outside' : ''}${day === today ? ' is-today' : ''}`}>
   <button type="button" className="calendar-month-blank" aria-label={`查看 ${day} 所在周`} onClick={() => onSelectDay(day)}/>
   <time dateTime={day} className="calendar-date-number" aria-current={day === today ? 'date' : undefined}>{Number(day.slice(8))}</time>
   <div className="calendar-month-events">{groups[day].slice(0, 3).map(item => <CalendarEventChip key={occurrenceKey(item)} item={item} onOpen={onOpen} disabled={disabled}/>)}
    {groups[day].length > 3 && <button type="button" className="calendar-more" onClick={() => onSelectDay(day)}>+{groups[day].length - 3} 更多<span className="sr-only">，查看 {day} 所在周</span></button>}
   </div>
  </section>)}</div>
 </div>;
}
