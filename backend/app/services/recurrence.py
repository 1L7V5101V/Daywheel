"""Pure recurrence math. Missing dates do not consume ordinals.

Ambiguous wall times use the master's fold. Nonexistent wall times move forward
by the DST gap, using ZoneInfo's round trip through UTC. Duration stays in seconds.
"""
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo

UTC = timezone.utc
DAY = timedelta(days=1)


def anchor_date(master):
    if master.is_all_day:
        return date.fromisoformat(master.start_date)
    return datetime.fromtimestamp(master.start_at, ZoneInfo(master.event_timezone)).date()


def schedule_dates(master, stop=None):
    """Yield valid raw slots including cancelled slots, bounded by rule and stop."""
    anchor = anchor_date(master)
    freq = master.recurrence_freq
    interval = master.recurrence_interval or 1
    limit = master.recurrence_count if master.recurrence_end_type == 'count' else None
    until = date.fromisoformat(master.recurrence_until_date) if master.recurrence_end_type == 'until' else date.max
    boundary = min(until, stop or date.max)
    n = ordinal = 0
    while True:
        try:
            if freq in ('daily', 'weekly'):
                candidate = anchor + timedelta(days=n * interval * (7 if freq == 'weekly' else 1))
            elif freq == 'monthly':
                month_index = anchor.year * 12 + anchor.month - 1 + n * interval
                year, month = divmod(month_index, 12)
                if year > boundary.year or (year == boundary.year and month + 1 > boundary.month):
                    return
                n += 1
                try:
                    candidate = date(year, month + 1, anchor.day)
                except ValueError:
                    continue
            elif freq == 'yearly':
                year = anchor.year + n * interval
                if year > boundary.year:
                    return
                n += 1
                try:
                    candidate = date(year, anchor.month, anchor.day)
                except ValueError:
                    continue
            else:
                candidate = anchor
            if candidate > boundary:
                return
            ordinal += 1
            if limit is not None and ordinal > limit:
                return
            yield candidate
            if not freq or (limit is not None and ordinal == limit):
                return
            if freq in ('daily', 'weekly'):
                n += 1
        except (OverflowError, ValueError):
            return


def as_date(value):
    return date.fromisoformat(value) if isinstance(value, str) else value


def occurrence_ordinal(master, target_date):
    target = as_date(target_date)
    for ordinal, slot in enumerate(schedule_dates(master, target), 1):
        if slot == target:
            return ordinal
    return None


def matches_rule(master_like, target_date):
    return occurrence_ordinal(master_like, target_date) is not None


def previous_occurrence_before(master, target_date):
    target = as_date(target_date)
    previous = None
    for slot in schedule_dates(master, target):
        if slot >= target:
            break
        previous = slot
    return previous


def next_occurrence_on_or_after(master, target_date):
    target = as_date(target_date)
    return next((slot for slot in schedule_dates(master) if slot >= target), None)


def resolve_wall_time(naive, zone, fold=0):
    local = naive.replace(tzinfo=zone, fold=fold)
    roundtrip = local.astimezone(UTC).astimezone(zone)
    if roundtrip.replace(tzinfo=None) != naive:
        # fold=0 round trips forward across a spring gap.
        return naive.replace(tzinfo=zone, fold=0).astimezone(UTC).astimezone(zone)
    return local


def occurrence_times(master, slot):
    slot = as_date(slot)
    if master.is_all_day:
        duration = date.fromisoformat(master.end_date) - date.fromisoformat(master.start_date)
        return dict(start_at=None, end_at=None, start_date=slot.isoformat(), end_date=(slot + duration).isoformat())
    zone = ZoneInfo(master.event_timezone)
    anchor = datetime.fromtimestamp(master.start_at, zone)
    naive = datetime.combine(slot, anchor.time().replace(tzinfo=None))
    start = int(resolve_wall_time(naive, zone, anchor.fold).timestamp())
    return dict(start_at=start, end_at=start + master.end_at - master.start_at, start_date=None, end_date=None)
