import type { MonthDay } from '../../api/timewheel';
import { clockArcs, clockPeriods } from '../../lib/calendar';
export default function MiniTimeWheel({ day }: { day?: MonthDay }) {
 const circumference = 2 * Math.PI * 18;
 const periods = day ? clockPeriods(day.date, day.day_duration_seconds) : [];
 return <svg viewBox="0 0 48 48" aria-hidden="true" className="mini-wheel">
  <circle cx="24" cy="24" r="18" fill="none" stroke="var(--mini-wheel-track, var(--hover))" strokeWidth="7"/>
  {day?.segments.flatMap((segment, i) => clockArcs(periods, segment.start_offset_seconds, segment.end_offset_seconds).map((arc, j) => <circle key={`${i}-${j}`} cx="24" cy="24" r="18" fill="none" stroke={segment.kind === 'unrecorded' ? 'var(--gray)' : segment.color} strokeWidth="7" strokeDasharray={`${(arc.end - arc.start) / 86400 * circumference} ${circumference}`} strokeDashoffset={-arc.start / 86400 * circumference} transform="rotate(-90 24 24)"/>))}
 </svg>;
}
