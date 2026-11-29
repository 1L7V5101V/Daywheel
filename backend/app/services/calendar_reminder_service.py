"""Own reminder effects of event changes, snooze and dispatch state.

Event changes use the caller's transaction and run before changing the event or
splitting its series. Collection stays read-only; dispatch actions are rechecked
under the writer lock and delivered only after commit.
"""
import json
from datetime import date, datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo
from fastapi import HTTPException
from sqlalchemy import or_, select, update
from app.api.serialization import serialize, timestamp
from app.models import Calendar, CalendarEvent, CalendarReminder
from app.models.settings import PushSubscription
from app.services.auth_service import now_seconds
from app.services.seed_service import new_id
from app.services.recurrence import matches_rule


def compute_reminder_triggers(occurrence, fallback_tz):
    if not occurrence['is_all_day']:
        start = int(datetime.fromisoformat(occurrence['start_at'].replace('Z', '+00:00')).timestamp())
        end = int(datetime.fromisoformat(occurrence['end_at'].replace('Z', '+00:00')).timestamp())
        for spec in occurrence['reminders']:
            yield start - spec['minutes_before'] * 60, start, end
    else:
        start_d = date.fromisoformat(occurrence['start_date'])
        end_d = date.fromisoformat(occurrence['end_date'])
        for spec in occurrence['reminders']:
            zone = ZoneInfo(spec.get('timezone') or fallback_tz)
            hh, mm = map(int, spec['time_hhmm'].split(':'))
            trigger = datetime.combine(start_d - timedelta(days=spec['days_before']), time(hh, mm), zone)
            start = datetime.combine(start_d, time.min, zone)
            end = datetime.combine(end_d + timedelta(days=1), time.min, zone)
            yield int(trigger.timestamp()), int(start.timestamp()), int(end.timestamp())


def _cancel_pending(db, user_id, event_ids, *, occurrence_date=None, following=False, now=None):
    query = update(CalendarReminder).where(CalendarReminder.user_id == user_id,
        CalendarReminder.status == 'pending', CalendarReminder.event_id.in_(event_ids))
    if occurrence_date is not None:
        query = query.where(CalendarReminder.occurrence_date >= occurrence_date if following
                            else CalendarReminder.occurrence_date == occurrence_date)
    db.execute(query.values(status='cancelled', updated_at=now_seconds() if now is None else now))


def cancel_event_reminders(db, event, *, scope=None, occurrence_date=None, now=None):
    """Cancel pending reminders for an event change, including its series aliases.

    An exception identifies its original occurrence itself. A series change must
    supply its scope and occurrence date, before the series is truncated/remapped.
    Sent and previously cancelled reminders remain as dispatch history.
    """
    if not event.recurring_master_id and not event.recurrence_freq:
        _cancel_pending(db, event.user_id, [event.id], now=now)
        return
    master_id = event.recurring_master_id or event.id
    slot = occurrence_date or event.original_occurrence_date
    scope = scope or ('single' if event.recurring_master_id else None)
    if scope not in ('single', 'this_and_following') or slot is None:
        raise ValueError('A recurring event change requires scope and occurrence_date')
    following = scope == 'this_and_following'
    exception_date = (CalendarEvent.original_occurrence_date >= slot if following
                      else CalendarEvent.original_occurrence_date == slot)
    event_ids = select(CalendarEvent.id).where(CalendarEvent.user_id == event.user_id,
        or_(CalendarEvent.id == master_id,
            (CalendarEvent.recurring_master_id == master_id)
            & CalendarEvent.deleted_at.is_(None) & exception_date))
    _cancel_pending(db, event.user_id, event_ids, occurrence_date=slot, following=following, now=now)


def cancel_calendar_reminders(db, calendar, *, now=None):
    """Stop pending reminders on deselection/disconnect, including retained events."""
    event_ids = select(CalendarEvent.id).where(CalendarEvent.user_id == calendar.user_id,
                                              CalendarEvent.calendar_id == calendar.id)
    _cancel_pending(db, calendar.user_id, event_ids, now=now)


def reconcile_imported_event_reminders(db, event, schedule, reminders_json, *, now):
    """Apply an imported event's normalized schedule before updating its stored values.

    Metadata alone preserves snoozes. Start/reminder changes cancel pending work;
    end changes update its expiry using the event timezone for all-day dates.
    """
    if (event.start_at != schedule['start_at'] or event.start_date != schedule['start_date']
            or event.reminders_json != reminders_json):
        cancel_event_reminders(db, event, now=now)
    if event.end_at != schedule['end_at'] or event.end_date != schedule['end_date']:
        end = (int(datetime.combine(date.fromisoformat(schedule['end_date']) + timedelta(days=1),
            time.min, ZoneInfo(schedule['event_timezone'])).timestamp())
            if schedule['is_all_day'] else schedule['end_at'])
        db.execute(update(CalendarReminder).where(CalendarReminder.user_id == event.user_id,
            CalendarReminder.event_id == event.id, CalendarReminder.status == 'pending').values(
                occurrence_end_at=end, updated_at=now))


def list_reminders(db, user_id, status=None):
    query = select(CalendarReminder).where(CalendarReminder.user_id == user_id)
    if status is not None:
        query = query.where(CalendarReminder.status == status)
    return [serialize(row) for row in db.scalars(query.order_by(
        CalendarReminder.trigger_at.desc(), CalendarReminder.created_at.desc()).limit(200))]


def active_event(db, user_id, event_id, occurrence_date):
    event = db.get(CalendarEvent, event_id)
    if event is None or event.user_id != user_id or event.deleted_at is not None or event.is_cancelled_exception:
        return None
    calendar = db.get(Calendar, event.calendar_id)
    if calendar is None or calendar.user_id != user_id or not calendar.is_selected:
        return None
    master = db.get(CalendarEvent, event.recurring_master_id) if event.recurring_master_id else event
    if master is None or master.deleted_at is not None:
        return None
    if master.recurrence_freq and not matches_rule(master, occurrence_date):
        return None
    cancelled = db.scalar(select(CalendarEvent.id).where(
        CalendarEvent.user_id == user_id, CalendarEvent.recurring_master_id == master.id,
        CalendarEvent.original_occurrence_date == occurrence_date,
        CalendarEvent.deleted_at.is_(None), CalendarEvent.is_cancelled_exception == 1))
    return None if cancelled else event


def snooze_reminder(db, user_id, reminder_id, body, now_utc=None):
    src = db.get(CalendarReminder, reminder_id)
    if src is None or src.user_id != user_id:
        raise HTTPException(404, 'Reminder not found')
    if src.status in ('cancelled', 'skipped'):
        raise HTTPException(409, {'code': 'REMINDER_NOT_SNOOZABLE', 'message': 'Reminder cannot be snoozed'})
    if active_event(db, user_id, src.event_id, src.occurrence_date) is None:
        raise HTTPException(409, {'code': 'EVENT_UNAVAILABLE', 'message': 'Event is unavailable'})
    now = now_seconds() if now_utc is None else now_utc
    trigger = now + body.minutes * 60 if body.minutes is not None else body.snooze_until
    if trigger <= now:
        raise HTTPException(422, 'Snooze target must be in the future')
    if src.status == 'pending':
        src.status, src.updated_at = 'snoozed', now
    row = CalendarReminder(id=new_id(), user_id=user_id, event_id=src.event_id,
        occurrence_date=src.occurrence_date, occurrence_start_at=src.occurrence_start_at,
        occurrence_end_at=src.occurrence_end_at, trigger_at=trigger, snoozed_from_id=src.id,
        status='pending', sent_at=None, created_at=now, updated_at=now)
    db.add(row)
    db.flush()
    return serialize(row)


def notification(db, user_id, event, occurrence_date, start, end, trigger, now, reminder_id=None, snoozed=False):
    from app.services.calendar_service import primary_timezone
    zone = ZoneInfo(primary_timezone(db, user_id))
    label = datetime.fromtimestamp(start, zone).strftime('%Y-%m-%d %H:%M')
    label += '–' + datetime.fromtimestamp(end, zone).strftime('%Y-%m-%d %H:%M') + f' ({zone.key})'
    if event.is_all_day and now >= start:
        body = f'全天日程（{occurrence_date}）'
    elif now < start:
        body = f'{max(1, (start - now + 59) // 60)} 分钟后开始 · {label}'
    elif trigger == start and not snoozed:
        body = f'现在开始 · {label}'
    else:
        body = f'已开始 {max(1, (now - start) // 60)} 分钟 · {label}'
    return dict(type='notification.reminder', reminder_type='calendar_event', reminder_id=reminder_id,
        event_id=event.id, occurrence_date=occurrence_date, title=f'日程提醒：{event.title}', body=body,
        target_path=f'/calendar?view=week&date={occurrence_date}', snooze_options=[5, 10, 15, 30],
        timestamp=timestamp(now))


def base_reminder(db, user_id, event_id, occurrence_date, start, trigger):
    return db.scalar(select(CalendarReminder.id).where(CalendarReminder.user_id == user_id,
        CalendarReminder.event_id == event_id, CalendarReminder.occurrence_date == occurrence_date,
        CalendarReminder.occurrence_start_at == start, CalendarReminder.trigger_at == trigger,
        CalendarReminder.snoozed_from_id.is_(None)).limit(1))


def eligible(trigger, start, end, now, is_all_day=False):
    if is_all_day:
        return trigger <= now and trigger < end and now < (start if trigger < start else end)
    return trigger <= now and ((trigger < start and now < start)
        or (trigger == start and now < min(end, start + 120)))


def collect_due_calendar_reminders(db, now):
    """Collect plain action tuples without flushing or acquiring a writer lock."""
    from app.services.calendar_service import list_events, primary_timezone
    actions = []
    for row in db.scalars(select(CalendarReminder).where(
            CalendarReminder.status == 'pending', CalendarReminder.trigger_at <= now)):
        event = active_event(db, row.user_id, row.event_id, row.occurrence_date)
        if event is None:
            actions.append(('cancel', row.id))
        elif now >= row.occurrence_end_at:
            actions.append(('skip', row.id))
        else:
            actions.append(('send_existing', row.id, row.user_id, notification(db, row.user_id,
                event, row.occurrence_date, row.occurrence_start_at, row.occurrence_end_at,
                row.trigger_at, now, row.id, snoozed=row.snoozed_from_id is not None)))
    users = db.scalars(select(Calendar.user_id).where(Calendar.is_selected == 1).distinct())
    for user_id in users:
        tz = primary_timezone(db, user_id)
        lookahead = 35
        specs = db.scalars(select(CalendarEvent.reminders_json).join(Calendar).where(
            CalendarEvent.user_id == user_id, CalendarEvent.deleted_at.is_(None),
            CalendarEvent.is_cancelled_exception == 0, Calendar.is_selected == 1))
        for value in specs:
            for spec in json.loads(value):
                days = spec.get('days_before', (spec.get('minutes_before', 0) + 1439) // 1440)
                lookahead = max(lookahead, min(days, 365))
        current = datetime.fromtimestamp(now, timezone.utc)
        # Windows' timestamp serializer cannot format a negative Unix timestamp.
        range_start = max(datetime(1970, 1, 1, tzinfo=timezone.utc), current - timedelta(days=2))
        occurrences = list_events(db, user_id, range_start,
            current + timedelta(days=lookahead + 2), tz, include_unselected=False)['occurrences']
        seen = set()
        groups = {}
        for occurrence in occurrences:
            if not db.get(Calendar, occurrence['calendar_id']).is_selected:
                continue
            for trigger, start, end in compute_reminder_triggers(occurrence, tz):
                key = (occurrence['event_id'], occurrence['occurrence_date'], start, trigger)
                if not eligible(trigger, start, end, now, occurrence['is_all_day']) or key in seen:
                    continue
                seen.add(key)
                if base_reminder(db, user_id, *key) is not None:
                    continue
                # Keep one group per occurrence, including every due base trigger.
                groups.setdefault(key[:3], []).append((trigger, end))
        for (event_id, slot, start), triggers in groups.items():
            latest = max(trigger for trigger, _ in triggers)
            for trigger, end in sorted(triggers):
                kind = 'create_and_send' if trigger == latest else 'create_skipped'
                actions.append((kind, user_id, event_id, slot, start, end, trigger, None))
    return actions


def commit_calendar_reminder_actions(db, actions, now):
    from app.services.calendar_service import list_events, primary_timezone
    pending = []
    winners = {}
    for action in actions:
        kind = action[0]
        if kind not in ('create_and_send', 'create_skipped'):
            row = db.get(CalendarReminder, action[1])
            if row is None or row.status != 'pending':
                continue
            event = active_event(db, row.user_id, row.event_id, row.occurrence_date)
            # Recheck transitions as well as status after acquiring the writer lock.
            if event is None:
                row.status = 'cancelled'
            elif now >= row.occurrence_end_at:
                row.status = 'skipped'
            else:
                row.status, row.sent_at = 'sent', now
            row.updated_at = now
            if row.status != 'sent':
                continue
            payload = notification(db, row.user_id, event, row.occurrence_date,
                row.occurrence_start_at, row.occurrence_end_at, row.trigger_at, now, row.id,
                snoozed=row.snoozed_from_id is not None)
        else:
            _, user_id, event_id, slot, start, end, trigger, _ = action
            if base_reminder(db, user_id, event_id, slot, start, trigger) is not None:
                continue
            event = active_event(db, user_id, event_id, slot)
            if event is None or not eligible(trigger, start, end, now, event.is_all_day):
                continue
            # An edit may have committed between collection and this transaction.
            tz = primary_timezone(db, user_id)
            current = datetime.fromtimestamp(start, timezone.utc)
            occurrences = list_events(db, user_id, current - timedelta(days=2),
                current + timedelta(days=2), tz, calendar_id=event.calendar_id)['occurrences']
            due = {(t, s, e) for o in occurrences
                if o['event_id'] == event_id and o['occurrence_date'] == slot
                for t, s, e in compute_reminder_triggers(o, tz)
                if s == start and eligible(t, s, e, now, o['is_all_day'])}
            if (trigger, start, end) not in due:
                continue
            # Recompute the winner under the lock, even if collection raced an edit.
            key = (user_id, event_id, slot, start)
            if key not in winners:
                winners[key] = max(t for t, _, _ in due
                    if base_reminder(db, user_id, event_id, slot, start, t) is None)
            send = trigger == winners[key]
            row = CalendarReminder(id=new_id(), user_id=user_id, event_id=event_id,
                occurrence_date=slot, occurrence_start_at=start, occurrence_end_at=end,
                trigger_at=trigger, snoozed_from_id=None, status='sent' if send else 'skipped',
                sent_at=now if send else None,
                created_at=now, updated_at=now)
            db.add(row)
            db.flush()
            if not send:
                continue
            payload = notification(db, user_id, event, slot, start, end, trigger, now, row.id)
        subscriptions = [(r.id, {'endpoint': r.endpoint, 'keys': {'p256dh': r.p256dh, 'auth': r.auth}})
            for r in db.scalars(select(PushSubscription).where(PushSubscription.user_id == row.user_id))]
        pending.append((row.user_id, payload, subscriptions))
    db.flush()
    return pending
