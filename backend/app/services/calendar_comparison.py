"""Read-only comparison of calendar occurrences and concrete activity intervals."""
from datetime import date, datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import HTTPException
from sqlalchemy import select

from app.api.serialization import timestamp
from app.models import ActivityCategory, ActivityRecord, ActivityType
from app.schemas.calendar import local_date
from app.services import calendar_service
from app.services.auth_service import now_seconds

UTC = timezone.utc
ITEM_FIELDS = ('event_id', 'occurrence_date', 'title', 'calendar_id',
               'calendar_name', 'color', 'read_only', 'is_recurring')
SECOND_FIELDS = ('planned_seconds', 'actual_recorded_seconds', 'overlap_recorded_seconds',
                 'unplanned_actual_seconds', 'elapsed_planned_seconds')


def merge_intervals(intervals):
    """Return the sorted union of half-open UTC-second intervals."""
    merged = []
    for start, end in sorted((a, b) for a, b in intervals if a < b):
        if merged and start <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(end, merged[-1][1]))
        else:
            merged.append((start, end))
    return merged


def intersect_intervals(left, right):
    """Intersect two unions without counting overlaps more than once."""
    left, right = merge_intervals(left), merge_intervals(right)
    result = []
    i = j = 0
    while i < len(left) and j < len(right):
        start, end = max(left[i][0], right[j][0]), min(left[i][1], right[j][1])
        if start < end:
            result.append((start, end))
        if left[i][1] <= right[j][1]:
            i += 1
        else:
            j += 1
    return result


def interval_duration(intervals):
    """Measure a union of intervals in seconds."""
    return sum(end - start for start, end in merge_intervals(intervals))


def parse_date(value):
    try:
        result = date.fromisoformat(local_date(value)) if isinstance(value, str) else value
        if type(result) is not date or result == date.max:
            raise ValueError
        return result
    except (TypeError, ValueError):
        raise HTTPException(422, 'Expected a valid YYYY-MM-DD date') from None


def coverage(overlap, elapsed):
    return round(overlap / elapsed, 4) if elapsed > 0 else None


def day_metrics(planned, actual, now):
    planned_union = merge_intervals(planned)
    recorded = sum(end - start for start, end, _, _ in actual)
    overlap = interval_duration(intersect_intervals(planned_union, [(a, b) for a, b, _, _ in actual]))
    elapsed = interval_duration((a, min(b, now)) for a, b in planned_union)
    return dict(planned_seconds=interval_duration(planned_union), actual_recorded_seconds=recorded,
                overlap_recorded_seconds=overlap, unplanned_actual_seconds=recorded-overlap,
                elapsed_planned_seconds=elapsed, coverage_ratio=coverage(overlap, elapsed))


def timed_item(occurrence, start, end, actual, now):
    grouped = {}
    for a, b, activity, category in actual:
        a, b = max(start, a), min(end, b)
        if a >= b:
            continue
        if activity.id not in grouped:
            grouped[activity.id] = (activity, category, [])
        grouped[activity.id][2].append((a, b))
    breakdown = [dict(activity_type_id=activity.id, activity_type_name=activity.name,
                      category_id=category.id, category_name=category.name, color=category.color,
                      seconds=interval_duration(intervals))
                 for activity, category, intervals in grouped.values()]
    breakdown.sort(key=lambda item: (-item['seconds'], item['activity_type_name']))
    recorded = interval_duration(intersect_intervals([(start, end)], [(a, b) for a, b, _, _ in actual]))
    elapsed = max(0, min(end, now) - start)
    if now < start:
        status = 'upcoming'
    elif now < end:
        status = 'in_progress'
    else:
        status = 'completed_recorded' if recorded > 0 else 'completed_unrecorded'
    return dict(**{key: occurrence[key] for key in ITEM_FIELDS},
                start_at=occurrence['start_at'], end_at=occurrence['end_at'],
                clipped_start_at=timestamp(start), clipped_end_at=timestamp(end),
                planned_seconds=end-start, elapsed_seconds=elapsed,
                recorded_during_seconds=recorded, unrecorded_during_seconds=max(0, elapsed-recorded),
                status=status, breakdown=breakdown)


def compare_planned_and_actual(db, user_id, target_date=None, from_date=None, to_date=None,
                               tz=None, calendar_id=None, now_utc=None):
    tz = tz if tz is not None else calendar_service.primary_timezone(db, user_id)
    try:
        zone = ZoneInfo(tz)
    except (ZoneInfoNotFoundError, ValueError, TypeError):
        raise HTTPException(422, 'Invalid IANA timezone') from None
    now = now_seconds() if now_utc is None else (
        int(now_utc.timestamp()) if isinstance(now_utc, datetime) else int(now_utc))
    if target_date is not None and (from_date is not None or to_date is not None):
        raise HTTPException(422, 'Cannot combine date with from_date/to_date')
    if (from_date is None) != (to_date is None):
        raise HTTPException(422, 'Both from_date and to_date are required')
    if target_date is not None:
        start_d = end_d = parse_date(target_date)
    elif from_date is not None:
        start_d, end_d = parse_date(from_date), parse_date(to_date)
    else:
        start_d = end_d = datetime.fromtimestamp(now, zone).date()
    if start_d > end_d:
        raise HTTPException(422, 'from_date must be <= to_date')
    if (end_d-start_d).days >= 90:
        raise HTTPException(422, 'Maximum range is 90 days')

    boundaries = []
    for offset in range((end_d-start_d).days + 1):
        day = start_d + timedelta(days=offset)
        following = day + timedelta(days=1)
        a = int(datetime.combine(day, time.min, zone).timestamp())
        b = int(datetime.combine(following, time.min, zone).timestamp())
        boundaries.append((day.isoformat(), a, b))
    range_start, range_end = boundaries[0][1], boundaries[-1][2]
    occurrences = calendar_service.list_events(
        db, user_id, datetime.fromtimestamp(range_start, UTC), datetime.fromtimestamp(range_end, UTC),
        tz, calendar_id=calendar_id, include_unselected=False)['occurrences']
    rows = db.execute(
        select(ActivityRecord, ActivityType, ActivityCategory)
        .join(ActivityType, ActivityRecord.activity_type_id == ActivityType.id)
        .join(ActivityCategory, ActivityType.category_id == ActivityCategory.id)
        .where(ActivityRecord.user_id == user_id, ActivityType.user_id == user_id,
               ActivityCategory.user_id == user_id, ActivityRecord.deleted_at.is_(None),
               ActivityRecord.is_unrecorded == 0, ActivityRecord.start_at < range_end,
               ActivityRecord.end_at > range_start)
        .order_by(ActivityRecord.start_at, ActivityRecord.id)
    ).all()
    actual = []
    for record, activity, category in rows:
        stop = min(record.end_at, now) if record.is_placeholder else record.end_at
        if stop > record.start_at:
            actual.append((record.start_at, stop, activity, category))

    days = []
    for label, day_start, day_end in boundaries:
        day_actual = [(max(a, day_start), min(b, day_end), activity, category)
                      for a, b, activity, category in actual if a < day_end and b > day_start]
        all_day_events, timed_items, planned = [], [], []
        for occurrence in occurrences:
            if occurrence['is_all_day']:
                visible_start = max(occurrence['start_date'], occurrence['display_from_date'] or occurrence['start_date'])
                if visible_start <= label <= occurrence['end_date']:
                    all_day_events.append(dict(**{key: occurrence[key] for key in ITEM_FIELDS},
                                               start_date=occurrence['start_date'], end_date=occurrence['end_date']))
                continue
            if occurrence['display_from_date'] is not None and label < occurrence['display_from_date']:
                continue
            start = int(datetime.fromisoformat(occurrence['start_at'].replace('Z', '+00:00')).timestamp())
            end = int(datetime.fromisoformat(occurrence['end_at'].replace('Z', '+00:00')).timestamp())
            if occurrence['display_from_at'] is not None:
                start = max(start, int(datetime.fromisoformat(occurrence['display_from_at'].replace('Z', '+00:00')).timestamp()))
            start, end = max(start, day_start), min(end, day_end)
            if start < end:
                planned.append((start, end))
                timed_items.append(timed_item(occurrence, start, end, day_actual, now))
        days.append(dict(date=label, **day_metrics(planned, day_actual, now),
                         all_day_events=all_day_events, timed_items=timed_items))

    totals = {field: sum(day[field] for day in days) for field in SECOND_FIELDS}
    summary = dict(**totals, planned_event_count=sum(len(day['timed_items']) for day in days),
                   all_day_event_count=sum(len(day['all_day_events']) for day in days),
                   coverage_ratio=coverage(totals['overlap_recorded_seconds'], totals['elapsed_planned_seconds']))
    return dict(from_date=start_d.isoformat(), to_date=end_d.isoformat(), tz=tz,
                server_now=timestamp(now), summary=summary, days=days)
