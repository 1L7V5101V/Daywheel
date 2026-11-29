"""RFC 5545 export of calendar masters and their single-occurrence exceptions."""
import json
from datetime import date, datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo

from fastapi import HTTPException
from sqlalchemy import select

from app.models import Calendar, CalendarEvent
from app.services.calendar_service import primary_timezone
from app.services.recurrence import occurrence_times, schedule_dates


def escape_text(value):
    return (value.replace('\\', '\\\\').replace('\r\n', '\n').replace('\r', '\n')
            .replace('\n', '\\n').replace(';', '\\;').replace(',', '\\,'))


def fold_line(line):
    """Fold at 75 UTF-8 octets, without splitting a Unicode code point."""
    result, part, size = [], '', 0
    for char in line:
        width = len(char.encode('utf-8'))
        if size + width > 75:
            result.append(part)
            part, size = ' ', 1
        part += char
        size += width
    result.append(part)
    return '\r\n'.join(result)


def utc_value(seconds):
    return datetime.fromtimestamp(seconds, timezone.utc).strftime('%Y%m%dT%H%M%SZ')


def date_value(value):
    return date.fromisoformat(value).strftime('%Y%m%d')


def date_property(name, all_day, times):
    if all_day:
        return name + ';VALUE=DATE:' + date_value(times['start_date'])
    return name + ':' + utc_value(times['start_at'])


def recurrence_rule(row):
    rule = f'FREQ={row.recurrence_freq.upper()};INTERVAL={row.recurrence_interval}'
    if row.recurrence_end_type == 'count':
        rule += f';COUNT={row.recurrence_count}'
    elif row.recurrence_end_type == 'until':
        if row.is_all_day:
            until = date_value(row.recurrence_until_date)
        else:
            end = datetime.combine(date.fromisoformat(row.recurrence_until_date), time(23, 59, 59),
                                   ZoneInfo(row.event_timezone))
            until = utc_value(int(end.timestamp()))
        rule += ';UNTIL=' + until
    return 'RRULE:' + rule


def duration_value(minutes):
    if not minutes:
        return 'PT0S'
    sign = '-' if minutes < 0 else ''
    minutes = abs(minutes)
    return sign + f'PT{minutes}M'


def alarms(row):
    lines = []
    for spec in json.loads(row.reminders_json):
        if row.is_all_day:
            hh, mm = map(int, spec['time_hhmm'].split(':'))
            minutes = -spec['days_before'] * 1440 + hh * 60 + mm
        else:
            minutes = -spec['minutes_before']
        lines.extend(['BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:Reminder',
                      'TRIGGER:' + duration_value(minutes), 'END:VALARM'])
    return lines


def event_lines(row, master=None, exceptions=()):
    uid = (master or row).id + '@daywheel'
    lines = ['BEGIN:VEVENT', 'UID:' + uid, 'DTSTAMP:' + utc_value(row.created_at),
             'LAST-MODIFIED:' + utc_value(row.updated_at), 'SEQUENCE:' + str(row.version - 1)]
    if master:
        original = occurrence_times(master, row.original_occurrence_date)
        lines.append(date_property('RECURRENCE-ID', master.is_all_day, original))
    if row.is_all_day:
        lines.extend(['DTSTART;VALUE=DATE:' + date_value(row.start_date),
            'DTEND;VALUE=DATE:' + (date.fromisoformat(row.end_date) + timedelta(days=1)).strftime('%Y%m%d')])
    else:
        lines.extend(['DTSTART:' + utc_value(row.start_at), 'DTEND:' + utc_value(row.end_at)])
    lines.append('SUMMARY:' + escape_text(row.title))
    if row.description:
        lines.append('DESCRIPTION:' + escape_text(row.description))
    if row.location:
        lines.append('LOCATION:' + escape_text(row.location))
    if row.recurrence_freq:
        lines.append(recurrence_rule(row))
        for exception in sorted(exceptions, key=lambda r: r.original_occurrence_date):
            if exception.is_cancelled_exception:
                lines.append(date_property('EXDATE', row.is_all_day,
                                           occurrence_times(row, exception.original_occurrence_date)))
    lines.extend(alarms(row))
    lines.append('END:VEVENT')
    return lines


def overlaps(row, times, first, last, zone):
    if row.is_all_day:
        start = max(times['start_date'], row.display_from_date or times['start_date'])
        end = times['end_date']
        return start <= end and (first is None or end >= first.isoformat()) and (last is None or start <= last.isoformat())
    start = max(times['start_at'], row.display_from_at or times['start_at'])
    end = times['end_at']
    lower = datetime.combine(first, time.min, zone).timestamp() if first else None
    upper = datetime.combine(last + timedelta(days=1), time.min, zone).timestamp() if last and last < date.max else None
    return start < end and (lower is None or end > lower) and (upper is None or start < upper)


def export_calendar_ics(db, user_id, from_date=None, to_date=None, calendar_id=None, include_unselected=False) -> str:
    first = date.fromisoformat(from_date) if isinstance(from_date, str) else from_date
    last = date.fromisoformat(to_date) if isinstance(to_date, str) else to_date
    if first is not None and last is not None and first > last:
        raise HTTPException(422, 'from must not be after to')
    query = select(CalendarEvent).join(Calendar, Calendar.id == CalendarEvent.calendar_id).where(
        CalendarEvent.user_id == user_id, Calendar.user_id == user_id, CalendarEvent.deleted_at.is_(None))
    if not include_unselected:
        query = query.where(Calendar.is_selected == 1)
    if calendar_id is not None:
        query = query.where(Calendar.id == calendar_id)
    rows = list(db.scalars(query.order_by(CalendarEvent.created_at, CalendarEvent.id)))
    exceptions = {}
    for row in rows:
        if row.recurring_master_id:
            exceptions.setdefault(row.recurring_master_id, []).append(row)
    lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Daywheel//Calendar//EN', 'CALSCALE:GREGORIAN']
    zone = ZoneInfo(primary_timezone(db, user_id))
    for row in rows:
        if row.recurring_master_id:
            continue
        overrides = exceptions.get(row.id, [])
        if first is not None or last is not None:
            if row.recurrence_freq:
                overridden = {r.original_occurrence_date for r in overrides}
                visible = any(not r.is_cancelled_exception and overlaps(r, dict(
                    start_at=r.start_at, end_at=r.end_at, start_date=r.start_date, end_date=r.end_date),
                    first, last, zone) for r in overrides)
                # Query dates use the primary timezone; allow the adjacent event-local day.
                stop = last + timedelta(days=1) if last and last < date.max else last
                if not visible:
                    visible = any(slot.isoformat() not in overridden and overlaps(
                        row, occurrence_times(row, slot), first, last, zone) for slot in schedule_dates(row, stop))
            else:
                visible = overlaps(row, dict(start_at=row.start_at, end_at=row.end_at,
                    start_date=row.start_date, end_date=row.end_date), first, last, zone)
            if not visible:
                continue
        lines.extend(event_lines(row, exceptions=overrides))
        lines.extend(line for override in overrides if not override.is_cancelled_exception
                     for line in event_lines(override, master=row))
    lines.append('END:VCALENDAR')
    return '\r\n'.join(fold_line(line) for line in lines) + '\r\n'
