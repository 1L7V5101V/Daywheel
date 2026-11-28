"""Read-only statistics, split at device-local midnight using UTC-second arithmetic."""
import re
from calendar import monthrange
from datetime import date, datetime, time, timedelta
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import HTTPException
from sqlalchemy import select

from app.api.serialization import timestamp
from app.models import ActivityCategory, ActivityRecord, ActivityType, UserSettings
from app.services.auth_service import now_seconds

UNRECORDED_COLOR = '#B6B7BA'
ALL_COLOR = '#292929'
MAX_RANGE_DAYS = 3660


def parse_date(value):
    try:
        if not re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}', value):
            raise ValueError
        result = date.fromisoformat(value)
        # A following midnight must be representable as well.
        if result == date.max:
            raise ValueError
        return result
    except ValueError as exc:
        raise HTTPException(400, 'Expected a valid YYYY-MM-DD date') from exc


class TimewheelStats:
    def __init__(self, db, user_id):
        self.db, self.user_id = db, user_id
        self.now = now_seconds()
        settings = db.get(UserSettings, user_id)
        self.first = settings.first_record_start_at if settings else None

    def metadata(self, tz):
        return dict(tz=tz, server_now=timestamp(self.now),
                    first_record_start_at=timestamp(self.first))

    def days(self, start, end, tz):
        try:
            zone = ZoneInfo(tz)
        except (ZoneInfoNotFoundError, ValueError) as exc:
            raise HTTPException(400, 'Invalid IANA timezone') from exc

        boundaries = []
        current = start
        while current <= end:
            following = current + timedelta(days=1)
            a = int(datetime.combine(current, time.min, zone).timestamp())
            b = int(datetime.combine(following, time.min, zone).timestamp())
            boundaries.append((current.isoformat(), a, b))
            current = following

        # Keep all three ownership predicates even though IDs are globally unique.
        rows = self.db.execute(
            select(ActivityRecord, ActivityType, ActivityCategory)
            .join(ActivityType, ActivityRecord.activity_type_id == ActivityType.id)
            .join(ActivityCategory, ActivityType.category_id == ActivityCategory.id)
            .where(ActivityRecord.user_id == self.user_id,
                   ActivityType.user_id == self.user_id,
                   ActivityCategory.user_id == self.user_id,
                   ActivityRecord.deleted_at.is_(None),
                   ActivityRecord.is_unrecorded == 0,
                   ActivityRecord.start_at < boundaries[-1][2],
                   ActivityRecord.end_at > boundaries[0][1])
            .order_by(ActivityRecord.start_at, ActivityRecord.id)
        ).all()
        result, categories = [], {}
        for label, day_start, day_end in boundaries:
            segments = []
            for record, activity, category in rows:
                stop = min(record.end_at, self.now) if record.is_placeholder else record.end_at
                a, b = max(day_start, record.start_at), min(day_end, stop)
                if a >= b:
                    continue
                categories[category.id] = category
                segments.append(dict(start_offset_seconds=a-day_start, end_offset_seconds=b-day_start,
                                     kind='activity', category_id=category.id,
                                     activity_type_id=activity.id, color=category.color))

            # Explicit unrecorded rows and gaps have identical visual/statistical
            # meaning: the complement of concrete activities within [first, now].
            if self.first is not None:
                cursor, limit = max(day_start, self.first), min(day_end, self.now)
                for segment in list(segments):
                    a = day_start + segment['start_offset_seconds']
                    b = day_start + segment['end_offset_seconds']
                    if cursor < min(a, limit):
                        segments.append(self.grey(cursor-day_start, min(a, limit)-day_start))
                    cursor = max(cursor, b)
                if cursor < limit:
                    segments.append(self.grey(cursor-day_start, limit-day_start))
            segments.sort(key=lambda s: s['start_offset_seconds'])
            recorded = sum(s['end_offset_seconds']-s['start_offset_seconds'] for s in segments if s['kind'] == 'activity')
            unrecorded = sum(s['end_offset_seconds']-s['start_offset_seconds'] for s in segments if s['kind'] == 'unrecorded')
            result.append(dict(date=label, day_duration_seconds=day_end-day_start,
                               recorded_seconds=recorded, unrecorded_seconds=unrecorded, segments=segments))
        return result, categories

    @staticmethod
    def grey(start, end):
        return dict(start_offset_seconds=start, end_offset_seconds=end, kind='unrecorded',
                    category_id=None, activity_type_id=None, color=UNRECORDED_COLOR)

    def month(self, month, tz='UTC'):
        if not re.fullmatch(r'[0-9]{4}-[0-9]{2}', month):
            raise HTTPException(400, 'Expected a valid YYYY-MM month')
        start = parse_date(month + '-01')
        end = parse_date(f'{month}-{monthrange(start.year, start.month)[1]:02d}')
        days, categories = self.days(start, end, tz)
        totals = {}
        for day in days:
            for segment in day['segments']:
                if segment['kind'] == 'activity':
                    key = segment['category_id']
                    totals[key] = totals.get(key, 0) + segment['end_offset_seconds']-segment['start_offset_seconds']
        ordered = sorted(totals, key=lambda key: (-totals[key], categories[key].sort_order, key))
        return dict(month=month, **self.metadata(tz), days=days,
                    category_totals=[dict(category_id=key, name=categories[key].name,
                                          color=categories[key].color,
                                          archived=categories[key].archived_at is not None,
                                          duration_seconds=totals[key]) for key in ordered],
                    unrecorded_seconds=sum(d['unrecorded_seconds'] for d in days))

    def get(self, model, id):
        row = self.db.get(model, id)
        if row is None or row.user_id != self.user_id:
            raise HTTPException(404, 'Resource not found')
        return row

    def heatmap(self, from_date, to_date, tz='UTC', category_id=None, type_id=None):
        start, end = parse_date(from_date), parse_date(to_date)
        if start > end or (end-start).days + 1 > MAX_RANGE_DAYS:
            raise HTTPException(400, f'Expected an inclusive range of 1 to {MAX_RANGE_DAYS} days')
        if category_id is not None and type_id is not None:
            raise HTTPException(400, 'Select one category or type')
        selection = dict(kind='all', id=None, name='全部活动', color=ALL_COLOR)
        if category_id is not None:
            category = self.get(ActivityCategory, category_id)
            selection = dict(kind='category', id=category.id, name=category.name, color=category.color)
        elif type_id is not None:
            activity = self.get(ActivityType, type_id)
            category = self.get(ActivityCategory, activity.category_id)
            selection = dict(kind='type', id=activity.id, name=activity.name, color=category.color)
        days, _ = self.days(start, end, tz)
        output, denominator = [], 0
        for day in days:
            duration = sum(s['end_offset_seconds']-s['start_offset_seconds'] for s in day['segments']
                           if s['kind'] == 'activity'
                           and (category_id is None or s['category_id'] == category_id)
                           and (type_id is None or s['activity_type_id'] == type_id))
            output.append(dict(date=day['date'], duration_seconds=duration))
            # Clip to the elapsed recording window independently of the filter.
            if self.first is not None:
                zone = ZoneInfo(tz)
                midnight = int(datetime.combine(date.fromisoformat(day['date']), time.min, zone).timestamp())
                if any(s['kind'] == 'activity'
                       and max(midnight+s['start_offset_seconds'], self.first)
                       < min(midnight+s['end_offset_seconds'], self.now) for s in day['segments']):
                    denominator += 1
        total = sum(d['duration_seconds'] for d in output)
        return dict(from_date=from_date, to_date=to_date, **self.metadata(tz), selection=selection,
                    days=output, summary=dict(total_seconds=total,
                                             recorded_days=sum(d['duration_seconds'] > 0 for d in output),
                                             average_denominator_days=denominator,
                                             daily_average_seconds=total/denominator if denominator else 0.0))
