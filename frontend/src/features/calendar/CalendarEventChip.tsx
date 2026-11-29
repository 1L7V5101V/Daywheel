import { Repeat } from 'lucide-react';
import type { CalendarOccurrence } from '../../api/calendar';
import type { CSSProperties } from 'react';

export function eventTime(item: CalendarOccurrence): string {
 if (item.is_all_day) return '全天';
 const format = (value: string | null) => value ? new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(value)) : '';
 return `${format(item.start_at)}–${format(item.end_at)}`;
}

export function eventStyle(color: string): CSSProperties {
 return { '--event-color': color } as CSSProperties;
}

export default function CalendarEventChip({ item, onOpen, disabled = false }: { item: CalendarOccurrence; onOpen: (item: CalendarOccurrence) => void; disabled?: boolean }) {
 return <button type="button" className="calendar-chip" style={eventStyle(item.color)} disabled={disabled}
  aria-label={`${item.title}，${eventTime(item)}${item.is_recurring ? '，重复日程' : ''}${item.read_only ? '，只读' : ''}`}
  onClick={event => { event.stopPropagation(); onOpen(item); }}>
  {!item.is_all_day && <time className="font-mono-time">{eventTime(item).split('–')[0]}</time>}
  <span>{item.title}</span>{item.is_recurring && <Repeat size={12} aria-label="重复日程"/>}{item.read_only && <small>只读</small>}
 </button>;
}
