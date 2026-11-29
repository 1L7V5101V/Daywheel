"""RFC 5545 export of calendar masters and their single-occurrence exceptions."""
import calendar as month_calendar
import json
from datetime import date, datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo

from fastapi import HTTPException
from sqlalchemy import or_, select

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


def date_property(name, all_day, times, tz=None):
    if all_day:
        return name + ';VALUE=DATE:' + date_value(times['start_date'])
    return timed_property(name, times['start_at'], tz)


def timed_property(name, seconds, tz=None):
    if tz and tz != 'UTC':
        value = datetime.fromtimestamp(seconds, ZoneInfo(tz)).strftime('%Y%m%dT%H%M%S')
        return f'{name};TZID={tz}:{value}'
    return name + ':' + utc_value(seconds)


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
    series = master or row
    tz = series.event_timezone if series.recurrence_freq and not series.is_all_day else None
    uid = series.id + '@daywheel'
    lines = ['BEGIN:VEVENT', 'UID:' + uid, 'DTSTAMP:' + utc_value(row.created_at),
             'LAST-MODIFIED:' + utc_value(row.updated_at), 'SEQUENCE:' + str(row.version - 1)]
    if master:
        original = occurrence_times(master, row.original_occurrence_date)
        lines.append(date_property('RECURRENCE-ID', master.is_all_day, original, tz))
    if row.is_all_day:
        lines.extend(['DTSTART;VALUE=DATE:' + date_value(row.start_date),
            'DTEND;VALUE=DATE:' + (date.fromisoformat(row.end_date) + timedelta(days=1)).strftime('%Y%m%d')])
    else:
        lines.extend([timed_property('DTSTART', row.start_at, tz), timed_property('DTEND', row.end_at, tz)])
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
                                           occurrence_times(row, exception.original_occurrence_date), tz))
    lines.extend(alarms(row))
    lines.append('END:VEVENT')
    return lines



def offset_value(offset):
    seconds = int(offset.total_seconds())
    sign = '+' if seconds >= 0 else '-'
    hours, remainder = divmod(abs(seconds), 3600)
    minutes, seconds = divmod(remainder, 60)
    return f'{sign}{hours:02d}{minutes:02d}' + (f'{seconds:02d}' if seconds else '')


def zone_transitions(zone, first_year, last_year):
    """Locate UTC transition seconds, then express DTSTART using the pre-change offset."""
    cursor = datetime(first_year, 1, 1, tzinfo=timezone.utc)
    stop = datetime(last_year + 1, 1, 1, tzinfo=timezone.utc)

    def state(instant):
        local = instant.astimezone(zone)
        return local.utcoffset(), local.dst(), local.tzname()

    previous = state(cursor)
    while cursor < stop:
        following = min(cursor + timedelta(days=1), stop)
        current = state(following)
        if current != previous:
            low, high = cursor, following
            while (high - low).total_seconds() > 1:
                middle = low + timedelta(seconds=int((high - low).total_seconds()) // 2)
                if state(middle) == previous:
                    low = middle
                else:
                    high = middle
            after = state(high)
            wall = (high + previous[0]).replace(tzinfo=None)
            yield wall, previous[0], after
            previous = after
        cursor = following


def future_rule(walls):
    """Derive the future rule from several years, including leap years.

    A POSIX transition at 24:00 can fall in a different weekday week each year,
    so a single year's ordinal weekday is insufficient (for example, Santiago).
    """
    wall = walls[0]
    prefix = f'RRULE:FREQ=YEARLY;BYMONTH={wall.month};'
    if all((w.month, w.day) == (wall.month, wall.day) for w in walls):
        return prefix + f'BYMONTHDAY={wall.day}'
    weekday = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'][wall.weekday()]
    if all(w.month == wall.month and w.weekday() == wall.weekday() for w in walls):
        if all(w.day + 7 > month_calendar.monthrange(w.year, w.month)[1] for w in walls):
            return prefix + f'BYDAY=-1{weekday}'
        ordinal = (wall.day - 1) // 7 + 1
        if all((w.day - 1) // 7 + 1 == ordinal for w in walls):
            return prefix + f'BYDAY={ordinal}{weekday}'
        first, last = min(w.day for w in walls), max(w.day for w in walls)
        if last - first == 6:
            return prefix + f'BYDAY={weekday};BYMONTHDAY=' + ','.join(str(d) for d in range(first, last + 1))
    day = wall.timetuple().tm_yday
    if all(w.timetuple().tm_yday == day for w in walls):
        return f'RRULE:FREQ=YEARLY;BYYEARDAY={day}'
    return None


def timezone_lines(tz, first_year, last_year, perpetual=False):
    """Export exact ZoneInfo observances over the series and recurring future DST rules."""
    zone = ZoneInfo(tz)
    first_year = max(1, first_year - 1)
    last_year = min(9998, max(last_year + 1, first_year + 1, 2100 if perpetual else last_year))
    initial = datetime(first_year, 1, 1, tzinfo=timezone.utc).astimezone(zone)
    kind = 'DAYLIGHT' if initial.dst() else 'STANDARD'
    lines = ['BEGIN:VTIMEZONE', 'TZID:' + tz, 'BEGIN:' + kind,
        'DTSTART:' + initial.replace(tzinfo=None).strftime('%Y%m%dT%H%M%S'),
        'TZOFFSETFROM:' + offset_value(initial.utcoffset()),
        'TZOFFSETTO:' + offset_value(initial.utcoffset()), 'TZNAME:' + escape_text(initial.tzname()),
        'END:' + kind]
    future = {}
    if perpetual:
        # The Gregorian calendar repeats every 400 years. Explicit 400-year rules
        # also cover unusual POSIX rules that cannot use one ordinal weekday.
        for wall, before, after in zone_transitions(zone, last_year, min(9998, last_year + 400)):
            offset, dst, name = after
            key = ('DAYLIGHT' if dst else 'STANDARD', before, offset, name)
            future.setdefault(key, []).append(wall)
    groups = {}
    for wall, before, after in zone_transitions(zone, first_year, last_year):
        offset, dst, name = after
        key = ('DAYLIGHT' if dst else 'STANDARD', before, offset, name)
        # The final year's observances extend indefinitely for an unbounded series.
        if perpetual and wall.year == last_year:
            samples = future[key]
            rule = future_rule(samples)
            if rule:
                groups.setdefault((*key, rule), []).append(wall)
            else:
                # Keep the exact Gregorian cycle for rare rules crossing month boundaries.
                for sample in samples:
                    if sample.year < last_year + 400:
                        repeat = f'RRULE:FREQ=YEARLY;INTERVAL=400;BYMONTH={sample.month};BYMONTHDAY={sample.day}'
                        groups.setdefault((*key, repeat, sample.year), []).append(sample)
        else:
            groups.setdefault((*key, None), []).append(wall)
    for key, walls in groups.items():
        kind, before, offset, name, rule = key[:5]
        lines.extend(['BEGIN:' + kind, 'DTSTART:' + walls[0].strftime('%Y%m%dT%H%M%S'),
            'TZOFFSETFROM:' + offset_value(before), 'TZOFFSETTO:' + offset_value(offset),
            'TZNAME:' + escape_text(name)])
        if len(walls) > 1:
            lines.append('RDATE:' + ','.join(w.strftime('%Y%m%dT%H%M%S') for w in walls[1:]))
        if rule:
            lines.append(rule)
        lines.append('END:' + kind)
    lines.append('END:VTIMEZONE')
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
        query = query.where(or_(Calendar.is_selected == 1, Calendar.source_type == 'google'))
    if calendar_id is not None:
        query = query.where(Calendar.id == calendar_id)
    rows = list(db.scalars(query.order_by(CalendarEvent.created_at, CalendarEvent.id)))
    exceptions = {}
    for row in rows:
        if row.recurring_master_id:
            exceptions.setdefault(row.recurring_master_id, []).append(row)
    lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Daywheel//Calendar//EN', 'CALSCALE:GREGORIAN']
    zone = ZoneInfo(primary_timezone(db, user_id))
    timezones = {}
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
        if row.recurrence_freq and not row.is_all_day and row.event_timezone != 'UTC':
            event_zone = ZoneInfo(row.event_timezone)
            first_year = datetime.fromtimestamp(row.start_at, event_zone).year
            final_year = datetime.fromtimestamp(row.end_at, event_zone).year
            perpetual = row.recurrence_end_type == 'never'
            if not perpetual:
                last_slot = max(schedule_dates(row), default=None)
                if last_slot is not None:
                    final_end = occurrence_times(row, last_slot)['end_at']
                    final_year = max(final_year, datetime.fromtimestamp(final_end, event_zone).year)
            for override in overrides:
                if not override.is_all_day:
                    first_year = min(first_year, datetime.fromtimestamp(override.start_at, event_zone).year)
                    final_year = max(final_year, datetime.fromtimestamp(override.end_at, event_zone).year)
            old = timezones.get(row.event_timezone, (first_year, final_year, False))
            timezones[row.event_timezone] = (min(first_year, old[0]), max(final_year, old[1]), perpetual or old[2])
        lines.extend(event_lines(row, exceptions=overrides))
        lines.extend(line for override in overrides if not override.is_cancelled_exception
                     for line in event_lines(override, master=row))
    definitions = [line for tz, span in sorted(timezones.items()) for line in timezone_lines(tz, *span)]
    lines[4:4] = definitions
    lines.append('END:VCALENDAR')
    return '\r\n'.join(fold_line(line) for line in lines) + '\r\n'
