"""Timewheel rules. Call within db.session.immediate_transaction (API database dependency)."""
from fastapi import HTTPException
from sqlalchemy import select
from app.models import ActivityCategory, ActivityType, ActivityRecord, UserSettings
from app.services.seed_service import new_id
from app.services.auth_service import now_seconds
from app.api.serialization import serialize, timestamp


def fail(code, message, status=409, **extra):
    raise HTTPException(status, dict(code=code, message=message, **extra))

class TimewheelService:
    def __init__(self, db, user_id, now: int | None = None):
        self.db, self.user_id = db, user_id
        self.now = now_seconds() if now is None else now

    def rows(self, model):
        self.db.flush()
        return list(self.db.scalars(select(model).where(model.user_id == self.user_id)))

    def get(self, model, id):
        row = self.db.get(model, id)
        if row is None or row.user_id != self.user_id or (isinstance(row, ActivityRecord) and row.deleted_at is not None):
            fail('NOT_FOUND', 'Resource not found', 404)
        return row

    def touch(self, row, **changes):
        for key, value in changes.items():
            setattr(row, key, value)
        row.updated_at = self.now
        row.version += 1
        return row

    def create(self, model, **values):
        row = model(id=new_id(), user_id=self.user_id, created_at=self.now, updated_at=self.now, version=1, **values)
        self.db.add(row)
        self.db.flush()
        return row

    def list_categories(self, include_archived=False):
        categories = sorted(self.rows(ActivityCategory), key=lambda x: (x.sort_order, x.id))
        types = self.rows(ActivityType)
        categories = [c for c in categories if include_archived or c.archived_at is None]
        visible = [t for t in types if include_archived or t.archived_at is None]
        return {'categories': [dict(serialize(c), types=[serialize(t) for t in sorted(visible, key=lambda x: (x.category_sort_order, x.id)) if t.category_id == c.id]) for c in categories],
                'display_order': [serialize(t) for t in sorted(types, key=lambda x: (x.display_order, x.id)) if t.archived_at is None and any(c.id == t.category_id and c.archived_at is None for c in categories)]}

    def active_category(self, id):
        row = self.get(ActivityCategory, id)
        if row.archived_at is not None:
            fail('CATEGORY_ARCHIVED', 'Target category is archived')
        return row

    def create_category(self, values):
        return self.create(ActivityCategory, **values)

    def patch_category(self, id, values):
        return self.touch(self.get(ActivityCategory, id), **values)

    def archive_category(self, id):
        category = self.get(ActivityCategory, id)
        if category.archived_at is None:
            self.touch(category, archived_at=self.now)
            for row in self.rows(ActivityType):
                if row.category_id == id and row.archived_at is None:
                    self.touch(row, archived_at=self.now, archived_with_category=1)
        return category

    def restore_category(self, id):
        category = self.get(ActivityCategory, id)
        if category.archived_at is not None:
            self.touch(category, archived_at=None)
        for row in self.rows(ActivityType):
            if row.category_id == id and row.archived_with_category:
                self.touch(row, archived_at=None, archived_with_category=0)
        return category

    def create_type(self, values):
        self.active_category(values['category_id'])
        return self.create(ActivityType, **values)

    def patch_type(self, id, values):
        row = self.get(ActivityType, id)
        if 'category_id' in values:
            self.active_category(values['category_id'])
            # A moved archived type no longer belongs to the old archive cascade.
            values['archived_with_category'] = 0
        return self.touch(row, **values)

    def archive_type(self, id):
        return self.touch(self.get(ActivityType, id), archived_at=self.now, archived_with_category=0)

    def restore_type(self, id):
        row = self.get(ActivityType, id)
        category = self.get(ActivityCategory, row.category_id)
        if category.archived_at is not None:
            self.touch(category, archived_at=None)
        return self.touch(row, archived_at=None, archived_with_category=0)

    def update_display_order(self, items):
        if len({item['id'] for item in items}) != len(items):
            fail('INVALID_DISPLAY_ORDER', 'Duplicate activity type', 400)
        rows = [self.get(ActivityType, item['id']) for item in items]
        return [self.touch(row, display_order=item['display_order']) for row, item in zip(rows, items)]

    def records(self):
        return sorted((r for r in self.rows(ActivityRecord) if r.deleted_at is None), key=lambda r: (r.start_at, r.id))

    def settings(self):
        return self.db.get(UserSettings, self.user_id)

    def latest(self):
        return max(self.records(), key=lambda r: r.end_at, default=None)

    def anchor(self, start):
        settings = self.settings()
        if settings.first_record_start_at is None or start < settings.first_record_start_at:
            self.touch(settings, first_record_start_at=start)

    def selection(self, activity_type_id, is_unrecorded):
        if bool(is_unrecorded) == (activity_type_id is not None):
            fail('INVALID_SELECTION', 'Select an activity type or unrecorded', 400)
        if activity_type_id is not None:
            self.get(ActivityType, activity_type_id)

    def validate(self, start, end, exclude=()):
        if not start < end <= self.now:
            fail('INVALID_TIME_RANGE', 'Require start_at < end_at <= now', 400)
        if any(r.id not in exclude and r.start_at < end and r.end_at > start for r in self.records()):
            fail('RECORD_OVERLAP', 'Actual records cannot overlap')

    def started(self):
        if self.settings().first_record_start_at is None:
            fail('FIRST_RECORD_NOT_STARTED', '先单击一个活动开始记录')
        latest = self.latest()
        if latest and latest.is_placeholder and self.now < latest.end_at:
            fail('PLACEHOLDER_ACTIVE', '占位期结束后可继续记录', available_at=timestamp(latest.end_at))
        return max(latest.end_at if latest else self.settings().first_record_start_at, self.settings().first_record_start_at)

    @staticmethod
    def same(row, activity_type_id, is_unrecorded):
        return row.activity_type_id == activity_type_id and bool(row.is_unrecorded) == bool(is_unrecorded)

    def insert_record(self, start_at, end_at, activity_type_id=None, is_unrecorded=False, note=''):
        self.selection(activity_type_id, is_unrecorded)
        self.validate(start_at, end_at)
        self.anchor(start_at)
        records = self.records()
        left = next((r for r in records if r.end_at == start_at and self.same(r, activity_type_id, is_unrecorded)), None)
        right = next((r for r in records if r.start_at == end_at and self.same(r, activity_type_id, is_unrecorded)), None)
        notes = '\n'.join(n for n in [left.note if left else '', note, right.note if right else ''] if n)
        if left:
            self.touch(left, end_at=right.end_at if right else end_at, note=notes, is_placeholder=0)
            if right:
                self.touch(right, deleted_at=self.now)
            return left
        if right:
            return self.touch(right, start_at=start_at, note=notes, is_placeholder=0)
        return self.create(ActivityRecord, start_at=start_at, end_at=end_at, activity_type_id=activity_type_id, is_unrecorded=int(is_unrecorded), note=note, is_placeholder=0)

    def quick(self, activity_type_id):
        self.selection(activity_type_id, False)
        if self.settings().first_record_start_at is None:
            self.anchor(self.now)
            return self.create(ActivityRecord, activity_type_id=activity_type_id, is_unrecorded=0, start_at=self.now, end_at=self.now+60, note='', is_placeholder=1)
        return self.insert_record(self.started(), self.now, activity_type_id)

    def backfill(self, end_at, **values):
        return self.insert_record(self.started(), end_at, **values)

    def replay_anchor(self, at):
        """Return a historical anchor, or None when that time is occupied.

        Keep self.now at processing time so merges never backdate updated_at on
        records created by another device after the offline action.
        """
        first = self.settings().first_record_start_at
        if first is None:
            fail('FIRST_RECORD_NOT_STARTED', '先单击一个活动开始记录')
        records = self.records()
        anchor = max(first, max((r.end_at for r in records if r.start_at < at), default=first))
        if anchor >= at or any(r.is_placeholder and at < r.end_at for r in records):
            return None
        return anchor

    def replay_first_quick(self, at, activity_type_id):
        self.selection(activity_type_id, False)
        self.anchor(at)
        return self.create(ActivityRecord, activity_type_id=activity_type_id, is_unrecorded=0,
                           start_at=at, end_at=at+60, note='', is_placeholder=1)

    def mark_unrecorded(self):
        self.started()
        return self.fill_unrecorded(self.unrecorded_gaps(self.now))

    def unrecorded_gaps(self, until):
        """Only inspect the elapsed range up to until, retaining existing records."""
        cursor = self.settings().first_record_start_at
        if cursor is None:
            fail('FIRST_RECORD_NOT_STARTED', '先单击一个活动开始记录')
        until = min(until, self.now)
        gaps = []
        for row in self.records():
            if row.start_at >= until:
                break
            if row.start_at > cursor:
                gaps.append((cursor, row.start_at))
            cursor = max(cursor, row.end_at)
        if cursor < until:
            gaps.append((cursor, until))
        return gaps

    def fill_unrecorded(self, gaps):
        changes = {}
        for start, end in gaps:
            if start < end:
                row = self.insert_record(start, end, is_unrecorded=True)
                changes[row.id] = row
        return list(changes.values())

    def patch_record(self, id, values):
        row = self.get(ActivityRecord, id)
        if values.get('is_unrecorded') is True:
            values.setdefault('activity_type_id', None)
        elif values.get('activity_type_id') is not None:
            values.setdefault('is_unrecorded', False)
        start, end = values.get('start_at', row.start_at), values.get('end_at', row.end_at)
        self.selection(values.get('activity_type_id', row.activity_type_id), values.get('is_unrecorded', row.is_unrecorded))
        self.validate(start, end, (id,))
        if start < self.settings().first_record_start_at:
            fail('INVALID_TIME_RANGE', 'Cannot edit before first record start', 400)
        return self.touch(row, **values, is_placeholder=0)

    def delete_record(self, id):
        return self.touch(self.get(ActivityRecord, id), deleted_at=self.now)

    def adjust_boundary(self, left_record_id, right_record_id, new_boundary_at, confirm_delete_record_id=None):
        left = self.get(ActivityRecord, left_record_id) if left_record_id else None
        right = self.get(ActivityRecord, right_record_id) if right_record_id else None
        if not left and not right:
            fail('INVALID_TIME_RANGE', 'At least one boundary side is required', 400)
        records = self.records()
        if left and right:
            if left.id == right.id or left.end_at != right.start_at:
                fail('INVALID_TIME_RANGE', 'Records must share a boundary', 400)
            low, high = left.start_at, min(right.end_at, self.now)
        elif left:
            neighbor = next((r for r in records if r.start_at >= left.end_at and r.id != left.id), None)
            if neighbor and neighbor.start_at == left.end_at:
                fail('INVALID_TIME_RANGE', 'Shared boundary requires both records', 400)
            low, high = left.start_at, min(neighbor.start_at if neighbor else self.now, self.now)
        else:
            neighbor = next((r for r in reversed(records) if r.end_at <= right.start_at and r.id != right.id), None)
            if neighbor and neighbor.end_at == right.start_at:
                fail('INVALID_TIME_RANGE', 'Shared boundary requires both records', 400)
            low, high = neighbor.end_at if neighbor else self.settings().first_record_start_at, min(right.end_at, self.now)
        if not low <= new_boundary_at <= high:
            fail('INVALID_TIME_RANGE', 'Boundary exceeds adjacent gap or record', 400)
        squeezed = left if left and new_boundary_at == left.start_at else right if right and new_boundary_at == right.end_at else None
        if squeezed and confirm_delete_record_id != squeezed.id:
            fail('SQUEEZE_DELETE_CONFIRM_REQUIRED', 'Confirm deletion of squeezed record', target_record_id=squeezed.id)
        # Delete first and flush, so SQLite never sees a zero-length record.
        if squeezed:
            self.touch(squeezed, deleted_at=self.now)
            self.db.flush()
        for row, key in [(left, 'end_at'), (right, 'start_at')]:
            if row is not None and row is not squeezed:
                self.touch(row, **{key: new_boundary_at}, is_placeholder=0)
        return [r for r in (left, right) if r is not None]

    def query_records(self, from_at, to_at):
        if from_at >= to_at:
            fail('INVALID_TIME_RANGE', 'Require from < to', 400)
        records = self.records()
        return dict(records=[serialize(r) for r in records if r.start_at < to_at and r.end_at > from_at], server_now=timestamp(self.now), first_record_start_at=timestamp(self.settings().first_record_start_at), latest_record_end_at=timestamp(max((r.end_at for r in records), default=None)))
