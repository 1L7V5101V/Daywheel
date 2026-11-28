"""Journal writes run within database's BEGIN IMMEDIATE transaction."""
from datetime import datetime, timezone
from zoneinfo import ZoneInfo
from fastapi import HTTPException
from sqlalchemy import select, func, delete
from sqlalchemy.dialects.sqlite import insert
from sqlalchemy.exc import IntegrityError
from app.models import JournalItem, JournalEntry, UserSettings
from app.api.serialization import serialize
from app.services.auth_service import now_seconds
from app.services.seed_service import new_id


def conflict(code, message):
    raise HTTPException(409, {'code': code, 'message': message})


def duplicate():
    conflict('JOURNAL_DUPLICATE_NAME', '已有同名的日志项')


class JournalService:
    def __init__(self, db, user_id):
        self.db, self.user_id = db, user_id

    def calendar(self):
        tz = self.db.get(UserSettings, self.user_id).primary_timezone
        return dict(server_today=datetime.fromtimestamp(now_seconds(), timezone.utc).astimezone(ZoneInfo(tz)).date().isoformat(), primary_timezone=tz)

    def get(self, id):
        row = self.db.get(JournalItem, id)
        if row is None or row.user_id != self.user_id:
            raise HTTPException(404, 'Resource not found')
        return row

    def check_name(self, name, exclude_id=None):
        query = select(JournalItem.id).where(JournalItem.user_id == self.user_id,
            JournalItem.normalized_name == name.strip().lower(), JournalItem.archived_at.is_(None))
        if exclude_id is not None:
            query = query.where(JournalItem.id != exclude_id)
        if self.db.scalar(query) is not None:
            duplicate()

    def flush(self):
        try:
            self.db.flush()
        except IntegrityError as exc:
            if 'UNIQUE constraint failed: journal_items.user_id, journal_items.normalized_name' in str(exc.orig):
                duplicate()
            raise

    def has_entries(self, id):
        return self.db.scalar(select(JournalEntry.id).where(JournalEntry.user_id == self.user_id, JournalEntry.item_id == id).limit(1)) is not None

    def response(self, row):
        return dict(serialize(row), has_entries=self.has_entries(row.id))

    def list(self, include_archived=False):
        query = select(JournalItem).where(JournalItem.user_id == self.user_id)
        if not include_archived:
            query = query.where(JournalItem.archived_at.is_(None))
        rows = self.db.scalars(query.order_by(JournalItem.display_order, JournalItem.created_at, JournalItem.id)).all()
        recorded = set(self.db.scalars(select(JournalEntry.item_id).where(JournalEntry.user_id == self.user_id).distinct()))
        return [dict(serialize(row), has_entries=row.id in recorded) for row in rows]

    def create(self, values):
        values = dict(values, name=values['name'].strip())
        self.check_name(values['name'])
        order = self.db.scalar(select(func.max(JournalItem.display_order)).where(JournalItem.user_id == self.user_id))
        now = now_seconds()
        row = JournalItem(id=new_id(), user_id=self.user_id, **values, normalized_name=values['name'].lower(),
            display_order=0 if order is None else order + 1, created_at=now, updated_at=now, version=1)
        self.db.add(row)
        self.flush()
        return self.response(row)

    def touch(self, row, **values):
        for key, value in values.items():
            setattr(row, key, value)
        row.updated_at = now_seconds()
        row.version += 1
        self.flush()
        return self.response(row)

    def patch(self, id, values):
        row = self.get(id)
        if 'name' in values:
            values = dict(values, name=values['name'].strip())
            if row.archived_at is None:
                self.check_name(values['name'], id)
            values['normalized_name'] = values['name'].lower()
        return self.touch(row, **values) if values else self.response(row)

    def order(self, items):
        rows = [(self.get(item['id']), item['display_order']) for item in items]
        for row, order in rows:
            self.touch(row, display_order=order)
        return self.list()

    def archive(self, id, restore=False):
        row = self.get(id)
        if restore and row.archived_at is not None:
            self.check_name(row.name, id)
            return self.touch(row, archived_at=None)
        if not restore and row.archived_at is None:
            return self.touch(row, archived_at=now_seconds())
        return self.response(row)

    def delete(self, id):
        row = self.get(id)
        if self.has_entries(id):
            conflict('JOURNAL_ITEM_HAS_ENTRIES', '已有历史记录的日志项请使用归档')
        self.db.delete(row)
        self.flush()

    def validate_date(self, entry_date):
        if entry_date > self.calendar()['server_today']:
            raise HTTPException(400, {'code': 'FUTURE_DATE_NOT_ALLOWED', 'message': '不能记录未来日期'})

    def increment(self, item_id, entry_date):
        self.validate_date(entry_date)
        row = self.get(item_id)
        if row.archived_at is not None:
            conflict('JOURNAL_ITEM_ARCHIVED', '已归档的日志项不能打卡')
        now = now_seconds()
        stmt = insert(JournalEntry).values(id=new_id(), user_id=self.user_id, item_id=item_id,
            entry_date=entry_date, count=1, created_at=now, updated_at=now, version=1)
        stmt = stmt.on_conflict_do_update(index_elements=['user_id', 'item_id', 'entry_date'], set_={
            'count': func.min(JournalEntry.count + 1, 99), 'updated_at': stmt.excluded.updated_at,
            'version': JournalEntry.version + 1}).returning(JournalEntry)
        entry = self.db.scalars(stmt, execution_options={'populate_existing': True}).one()
        return serialize(entry)

    def clear(self, item_id, entry_date):
        self.validate_date(entry_date)
        self.get(item_id)
        self.db.execute(delete(JournalEntry).where(JournalEntry.user_id == self.user_id,
            JournalEntry.item_id == item_id, JournalEntry.entry_date == entry_date))
        return dict(item_id=item_id, entry_date=entry_date, count=0)

    def entries(self, from_date, to_date):
        if from_date > to_date:
            raise HTTPException(422, 'from_date must not exceed to_date')
        rows = self.db.scalars(select(JournalEntry).where(JournalEntry.user_id == self.user_id,
            JournalEntry.entry_date >= from_date, JournalEntry.entry_date <= to_date)
            .order_by(JournalEntry.entry_date, JournalEntry.item_id)).all()
        return dict(from_date=from_date, to_date=to_date, **self.calendar(), entries=[serialize(r) for r in rows],
            recorded_dates=sorted({r.entry_date for r in rows if r.count >= 1}))
