"""Calendar rules inside the request's immediate transaction."""
import json
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo
from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy import select
from app.api.serialization import serialize, timestamp
from app.models import Calendar, CalendarEvent, UserSettings
from app.schemas.calendar import CalendarEventCreate, valid_timezone
from app.services.auth_service import now_seconds
from app.services.seed_service import new_id, ensure_local_calendar
from app.services.recurrence import anchor_date, schedule_dates, occurrence_times, occurrence_ordinal, matches_rule
from app.services.calendar_reminder_service import cancel_pending_reminders

RULE_FIELDS = ('freq', 'interval', 'end_type', 'until_date', 'count')
EVENT_FIELDS = ('title', 'description', 'location', 'color', 'is_all_day', 'start_at', 'end_at', 'start_date', 'end_date', 'event_timezone')
UTC = timezone.utc


def fail(code, message, status=400):
    raise HTTPException(status, {'code': code, 'message': message})


def calendar_row(db, user_id, calendar_id):
    row = db.get(Calendar, calendar_id)
    if row is None or row.user_id != user_id:
        raise HTTPException(404, 'Calendar not found')
    return row


def event_row(db, user_id, event_id):
    row = db.get(CalendarEvent, event_id)
    if row is None or row.user_id != user_id or row.deleted_at is not None:
        raise HTTPException(404, 'Event not found')
    return row


def writable(db, user_id, row):
    calendar = calendar_row(db, user_id, row.calendar_id)
    if calendar.read_only:
        fail('CALENDAR_READ_ONLY', 'Calendar is read-only', 403)
    return calendar


def primary_timezone(db, user_id):
    settings = db.get(UserSettings, user_id)
    return settings.primary_timezone if settings else 'UTC'


def touch(row):
    row.updated_at = now_seconds()
    row.version += 1


def rule_dict(row):
    if row.recurrence_freq is None:
        return None
    return {field: getattr(row, 'recurrence_' + field) for field in RULE_FIELDS}


def set_rule(row, rule):
    for field in RULE_FIELDS:
        setattr(row, 'recurrence_' + field, rule.get(field) if rule else None)


def detail(row):
    result = serialize(row, exclude=tuple('recurrence_' + f for f in RULE_FIELDS) + ('reminders_json',))
    result['recurrence'] = rule_dict(row)
    result['reminders'] = json.loads(row.reminders_json)
    return result


def list_calendars(db, user_id):
    rows = db.scalars(select(Calendar).where(Calendar.user_id == user_id).order_by(Calendar.is_primary_local.desc(), Calendar.name, Calendar.id))
    return [serialize(row) for row in rows]


def update_calendar(db, user_id, calendar_id, body):
    row = calendar_row(db, user_id, calendar_id)
    changes = body.model_dump(exclude_unset=True)
    device_timezone = changes.pop('device_timezone', None)
    selection_changed = 'is_selected' in changes and bool(row.is_selected) != changes['is_selected']
    if row.source_type == 'google' and set(changes) - {'is_selected'}:
        fail('CALENDAR_READ_ONLY', 'Only selection can be changed for Google calendars', 403)
    if row.source_type == 'google' and selection_changed:
        from app.services.google_calendar_service import apply_google_calendar_selection
        apply_google_calendar_selection(db, user_id, row, changes['is_selected'], device_timezone)
    for field, value in changes.items():
        setattr(row, field, value)
    touch(row)
    if changes.get('is_selected') is False:
        cancel_pending_reminders(db, user_id, calendar_id=calendar_id)
    db.flush()
    return serialize(row)


def get_event(db, user_id, event_id):
    return detail(event_row(db, user_id, event_id))


def defaults(is_all_day, tz):
    return [{'days_before': 1, 'time_hhmm': '18:00', 'timezone': tz}] if is_all_day else [{'minutes_before': 30}]


def apply_body(row, body, fallback_tz):
    for field in EVENT_FIELDS:
        setattr(row, field, getattr(body, field))
    row.event_timezone = body.event_timezone or fallback_tz
    set_rule(row, body.recurrence.model_dump() if body.recurrence else None)
    reminders = defaults(body.is_all_day, row.event_timezone) if body.reminders is None else [r.model_dump(exclude_none=True) for r in body.reminders]
    row.reminders_json = json.dumps(reminders, ensure_ascii=False)


def new_event(db, user_id, calendar_id):
    now = now_seconds()
    return CalendarEvent(id=new_id(), user_id=user_id, calendar_id=calendar_id,
                         is_cancelled_exception=0, created_at=now, updated_at=now, version=1)


def create_event(db, user_id, body):
    calendar = (calendar_row(db, user_id, body.calendar_id) if body.calendar_id is not None
                else ensure_local_calendar(db, user_id, now_seconds()))
    if calendar.read_only:
        fail('CALENDAR_READ_ONLY', 'Calendar is read-only', 403)
    row = new_event(db, user_id, calendar.id)
    apply_body(row, body, primary_timezone(db, user_id))
    db.add(row)
    db.flush()
    return detail(row)


def merged_body(row, changes, slot=None):
    values = {field: getattr(row, field) for field in EVENT_FIELDS}
    if slot is not None:
        values.update(occurrence_times(row, slot))
    values['recurrence'] = rule_dict(row)
    values['reminders'] = json.loads(row.reminders_json)
    if 'is_all_day' in changes and changes['is_all_day'] != bool(row.is_all_day):
        for field in (('start_at', 'end_at') if changes['is_all_day'] else ('start_date', 'end_date')):
            values[field] = None
        if 'reminders' not in changes:
            values['reminders'] = None
    values.update(changes)
    for field in ('start_at', 'end_at'):
        if values[field] is not None:
            values[field] = datetime.fromtimestamp(values[field], UTC)
    try:
        return CalendarEventCreate.model_validate(values)
    except ValidationError as exc:
        raise HTTPException(422, json.loads(exc.json(include_url=False))) from None


def active_exceptions(db, master):
    return list(db.scalars(select(CalendarEvent).where(CalendarEvent.user_id == master.user_id,
        CalendarEvent.recurring_master_id == master.id, CalendarEvent.deleted_at.is_(None))))


def require_slot(master, scope, occurrence_date):
    if scope is None or occurrence_date is None:
        fail('RECURRENCE_SCOPE_REQUIRED', 'scope and occurrence_date are required')
    if scope not in ('single', 'this_and_following'):
        fail('INVALID_RECURRENCE_SCOPE', 'Invalid recurrence scope')
    try:
        slot = date.fromisoformat(occurrence_date)
        if slot.isoformat() != occurrence_date:
            raise ValueError()
    except (ValueError, TypeError):
        fail('INVALID_OCCURRENCE', 'Expected YYYY-MM-DD')
    ordinal = occurrence_ordinal(master, slot)
    if ordinal is None:
        fail('INVALID_OCCURRENCE', 'Date is not an occurrence of this series')
    return slot, ordinal


def truncate(master, slot, ordinal):
    if ordinal == 1:
        master.deleted_at = now_seconds()
    elif master.recurrence_end_type == 'count':
        master.recurrence_count = ordinal - 1
    else:
        master.recurrence_end_type = 'until'
        master.recurrence_until_date = (slot - timedelta(days=1)).isoformat()
        master.recurrence_count = None
    touch(master)


def exception_row(db, master, slot):
    slot_text = slot.isoformat()
    existing = db.scalar(select(CalendarEvent).where(CalendarEvent.recurring_master_id == master.id,
        CalendarEvent.original_occurrence_date == slot_text, CalendarEvent.deleted_at.is_(None)))
    if existing is not None:
        return existing
    row = new_event(db, master.user_id, master.calendar_id)
    body = merged_body(master, {'recurrence': None}, slot)
    apply_body(row, body, master.event_timezone)
    row.recurring_master_id = master.id
    row.original_occurrence_date = slot_text
    row.display_from_at = master.display_from_at
    row.display_from_date = master.display_from_date
    db.add(row)
    return row


def reconcile_exceptions(exceptions, new_master):
    for row in exceptions:
        if new_master.recurrence_freq and matches_rule(new_master, row.original_occurrence_date):
            row.recurring_master_id = new_master.id
        elif row.is_cancelled_exception:
            row.deleted_at = now_seconds()
        else:
            row.recurring_master_id = None
            row.original_occurrence_date = None
        touch(row)


def update_event(db, user_id, event_id, body):
    row = event_row(db, user_id, event_id)
    writable(db, user_id, row)
    changes = body.model_dump(exclude_unset=True, exclude={'scope', 'occurrence_date'})
    # Recurrence end-condition omission preserves the remaining original count.
    explicit_end = (body.recurrence is not None and bool(body.recurrence.model_fields_set & {'end_type', 'until_date', 'count'}))
    if row.recurring_master_id:
        if body.scope in (None, 'single'):
            if body.occurrence_date is not None and body.occurrence_date != row.original_occurrence_date:
                fail('INVALID_OCCURRENCE', 'Date does not identify this exception')
            if changes.get('recurrence') is not None:
                fail('INVALID_RECURRENCE', 'An exception cannot have a recurrence rule', 422)
            validated = merged_body(row, changes)
            cancel_pending_reminders(db, user_id, event_ids=[row.id, row.recurring_master_id],
                                     occurrence_date=row.original_occurrence_date)
            apply_body(row, validated, row.event_timezone)
            row.is_cancelled_exception = 0
            touch(row)
            db.flush()
            return detail(row)
        master = event_row(db, user_id, row.recurring_master_id)
        slot, ordinal = require_slot(master, body.scope, body.occurrence_date or row.original_occurrence_date)
    elif row.recurrence_freq:
        master = row
        slot, ordinal = require_slot(master, body.scope, body.occurrence_date)
    else:
        validated = merged_body(row, changes)
        cancel_pending_reminders(db, user_id, event_id=row.id)
        apply_body(row, validated, row.event_timezone)
        touch(row)
        db.flush()
        return detail(row)
    if body.scope == 'single':
        if changes.get('recurrence') is not None:
            fail('INVALID_RECURRENCE', 'A single occurrence cannot have a recurrence rule', 422)
        override = exception_row(db, master, slot)
        validated = merged_body(override, changes)
        cancel_pending_reminders(db, user_id, event_ids=[master.id, override.id],
                                 occurrence_date=slot.isoformat())
        apply_body(override, validated, master.event_timezone)
        override.is_cancelled_exception = 0
        touch(override)
        db.flush()
        return detail(override)
    exceptions = [r for r in active_exceptions(db, master) if r.original_occurrence_date >= slot.isoformat()]
    cancel_pending_reminders(db, user_id, event_ids=[master.id] + [r.id for r in exceptions],
                             from_occurrence_date=slot.isoformat())
    # Capture the original rule before truncating it.
    old_end_type = master.recurrence_end_type
    old_until = master.recurrence_until_date
    old_count = master.recurrence_count if old_end_type == 'count' else None
    validated = merged_body(master, changes, slot)
    if old_count is not None and not explicit_end and validated.recurrence is not None:
        validated.recurrence.end_type = 'count'
        validated.recurrence.count = old_count - ordinal + 1
        validated.recurrence.until_date = None
    elif old_end_type == 'until' and not explicit_end and validated.recurrence is not None:
        validated.recurrence.end_type = 'until'
        validated.recurrence.until_date = old_until
        validated.recurrence.count = None
    for override in exceptions:
        if override.original_occurrence_date == slot.isoformat():
            override.deleted_at = now_seconds()
            touch(override)
    exceptions = [r for r in exceptions if r.original_occurrence_date > slot.isoformat()]
    if ordinal == 1:
        new_master = master
    else:
        new_master = new_event(db, user_id, master.calendar_id)
        new_master.display_from_at = master.display_from_at
        new_master.display_from_date = master.display_from_date
        truncate(master, slot, ordinal)
        db.add(new_master)
    apply_body(new_master, validated, master.event_timezone)
    if ordinal == 1:
        touch(new_master)
    # Flush the new parent before SQLAlchemy updates foreign keys on exceptions.
    db.flush()
    reconcile_exceptions(exceptions, new_master)
    db.flush()
    return detail(new_master)


def delete_event(db, user_id, event_id, scope=None, occurrence_date=None):
    row = event_row(db, user_id, event_id)
    writable(db, user_id, row)
    if row.recurring_master_id:
        master = event_row(db, user_id, row.recurring_master_id)
        occurrence_date = occurrence_date or row.original_occurrence_date
    elif row.recurrence_freq:
        master = row
    else:
        cancel_pending_reminders(db, user_id, event_id=row.id)
        row.deleted_at = now_seconds()
        touch(row)
        db.flush()
        return
    slot, ordinal = require_slot(master, scope, occurrence_date)
    if scope == 'single':
        override = exception_row(db, master, slot)
        cancel_pending_reminders(db, user_id, event_ids=[master.id, override.id],
                                 occurrence_date=slot.isoformat())
        override.is_cancelled_exception = 1
        touch(override)
    else:
        exceptions = active_exceptions(db, master)
        cancel_pending_reminders(db, user_id,
            event_ids=[master.id] + [r.id for r in exceptions if r.original_occurrence_date >= slot.isoformat()],
            from_occurrence_date=slot.isoformat())
        for override in exceptions:
            if override.original_occurrence_date >= slot.isoformat():
                override.deleted_at = now_seconds()
                touch(override)
        truncate(master, slot, ordinal)
    db.flush()


def occurrence_output(row, calendar, slot, times, master=None):
    result = {field: getattr(row, field) for field in EVENT_FIELDS}
    result.update(times)
    result.update(id=row.id, master_id=master.id if master else None, event_id=row.id,
        occurrence_date=slot.isoformat(), is_recurring=master is not None,
        is_exception=row.recurring_master_id is not None, read_only=bool(calendar.read_only),
        calendar_id=calendar.id, calendar_name=calendar.name, calendar_source_type=calendar.source_type,
        color=row.color or calendar.color, is_all_day=bool(row.is_all_day),
        recurrence=rule_dict(master or row), reminders=json.loads(row.reminders_json),
        display_from_at=row.display_from_at, display_from_date=row.display_from_date,
        external_html_link=row.external_html_link, version=row.version)
    return result


def list_events(db, user_id, from_dt, to_dt, tz, calendar_id=None, include_unselected=False):
    try:
        valid_timezone(tz)
    except ValueError:
        raise HTTPException(422, 'Invalid IANA timezone') from None
    if from_dt.tzinfo is None or to_dt.tzinfo is None or to_dt <= from_dt:
        raise HTTPException(422, 'Expected aware from < to')
    start, end = from_dt.timestamp(), to_dt.timestamp()
    zone = ZoneInfo(tz)
    calendars = {r.id: r for r in db.scalars(select(Calendar).where(Calendar.user_id == user_id))
                 if (include_unselected or r.is_selected or r.source_type == 'google') and (calendar_id is None or r.id == calendar_id)}
    rows = list(db.scalars(select(CalendarEvent).where(CalendarEvent.user_id == user_id,
        CalendarEvent.deleted_at.is_(None), CalendarEvent.calendar_id.in_(calendars))))
    masters = {r.id: r for r in rows if r.recurring_master_id is None}
    exceptions = {(r.recurring_master_id, r.original_occurrence_date): r for r in rows if r.recurring_master_id}
    outputs = []

    def append(row, slot, times, master=None):
        output = occurrence_output(row, calendars[row.calendar_id], slot, times, master)
        if row.is_all_day:
            first = max(times['start_date'], row.display_from_date or times['start_date'])
            last = times['end_date']
            if first > last:
                return
            effective = datetime.combine(date.fromisoformat(first), datetime.min.time(), zone).timestamp()
            # End dates are inclusive. Compare following midnight to the half-open query.
            last_date = date.fromisoformat(last)
            finish = (datetime.combine(last_date + timedelta(days=1), datetime.min.time(), zone).timestamp()
                      if last_date < date.max else float('inf'))
        else:
            effective = max(times['start_at'], row.display_from_at or times['start_at'])
            finish = times['end_at']
        if effective >= finish or finish <= start or effective >= end:
            return
        for field in ('start_at', 'end_at', 'display_from_at'):
            output[field] = timestamp(output[field])
        outputs.append((not row.is_all_day, effective, row.title, row.id, slot.isoformat(), output))

    for row in masters.values():
        if row.recurrence_freq:
            # UTC/local dates differ by at most a day; include the final local slot.
            query_zone = zone if row.is_all_day else ZoneInfo(row.event_timezone)
            stop = to_dt.astimezone(query_zone).date()
            for slot in schedule_dates(row, stop):
                if (row.id, slot.isoformat()) not in exceptions:
                    append(row, slot, occurrence_times(row, slot), row)
        else:
            append(row, anchor_date(row), {f: getattr(row, f) for f in ('start_at', 'end_at', 'start_date', 'end_date')})
    # Moved exceptions must be tested independently of their original slot's query range.
    for (master_id, original_date), row in exceptions.items():
        master = masters.get(master_id)
        if master and not row.is_cancelled_exception and matches_rule(master, original_date):
            append(row, date.fromisoformat(original_date), {f: getattr(row, f) for f in ('start_at', 'end_at', 'start_date', 'end_date')}, master)
    outputs.sort(key=lambda item: item[:-1])
    return dict(occurrences=[item[-1] for item in outputs], range_start=timestamp(int(start)),
                range_end=timestamp(int(end)), timezone=tz)
