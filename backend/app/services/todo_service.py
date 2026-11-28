"""Todo rules, executed inside the database dependency's immediate transaction."""
from fastapi import HTTPException
from sqlalchemy import select, func
from sqlalchemy.exc import IntegrityError
from app.models import TodoItem
from app.services.auth_service import now_seconds
from app.services.seed_service import new_id
from app.api.serialization import serialize


def duplicate():
    raise HTTPException(409, {'code': 'TODO_DUPLICATE_TITLE', 'message': '已有同名的未完成待办'})


class TodoService:
    def __init__(self, db, user_id):
        self.db = db
        self.user_id = user_id

    def get(self, id, allow_deleted=False):
        row = self.db.get(TodoItem, id)
        if row is None or row.user_id != self.user_id:
            raise HTTPException(404, 'Resource not found')
        if row.deleted_at is not None and not allow_deleted:
            raise HTTPException(410, {'code': 'TODO_DELETED', 'message': '该待办已删除'})
        return row

    def check_title(self, title, exclude_id=None):
        query = select(TodoItem.id).where(
            TodoItem.user_id == self.user_id,
            TodoItem.normalized_title == title.strip().lower(),
            TodoItem.completed_at.is_(None), TodoItem.deleted_at.is_(None))
        if exclude_id is not None:
            query = query.where(TodoItem.id != exclude_id)
        if self.db.scalar(query) is not None:
            duplicate()

    def flush(self):
        try:
            self.db.flush()
        except IntegrityError as exc:
            # Only translate the partial unique index violation, not other constraints.
            if 'UNIQUE constraint failed: todo_items.user_id, todo_items.normalized_title' in str(exc.orig):
                duplicate()
            raise

    def list(self, q='', completed_limit=50, completed_offset=0):
        base = select(TodoItem).where(TodoItem.user_id == self.user_id, TodoItem.deleted_at.is_(None))
        incomplete = base.where(TodoItem.completed_at.is_(None))
        q = q.strip().lower()
        if q:
            incomplete = incomplete.where(func.instr(TodoItem.normalized_title, q) > 0)
        incomplete = incomplete.order_by(TodoItem.incomplete_since.desc(), TodoItem.created_at.desc(), TodoItem.id.desc())
        completed = base.where(TodoItem.completed_at.is_not(None))
        total = self.db.scalar(select(func.count()).select_from(completed.subquery()))
        completed = completed.order_by(TodoItem.completed_at.desc(), TodoItem.id.desc()).limit(completed_limit).offset(completed_offset)
        return dict(incomplete=[serialize(r) for r in self.db.scalars(incomplete)],
                    completed=[serialize(r) for r in self.db.scalars(completed)],
                    completed_total=total, has_more_completed=completed_offset + completed_limit < total)

    def create(self, title):
        title = title.strip()
        if not 1 <= len(title) <= 200:
            raise HTTPException(422, 'Title must contain 1..200 characters')
        self.check_title(title)
        now = now_seconds()
        row = TodoItem(id=new_id(), user_id=self.user_id, title=title, normalized_title=title.lower(),
                       created_at=now, incomplete_since=now, updated_at=now, version=1)
        self.db.add(row)
        self.flush()
        return row

    def touch(self, row, *, now=None, **values):
        for key, value in values.items():
            setattr(row, key, value)
        row.updated_at = now_seconds() if now is None else now
        row.version += 1
        self.flush()
        return row

    def rename(self, id, title):
        row = self.get(id)
        title = title.strip()
        if not 1 <= len(title) <= 200:
            raise HTTPException(422, 'Title must contain 1..200 characters')
        if row.completed_at is None:
            self.check_title(title, row.id)
        return self.touch(row, title=title, normalized_title=title.lower())

    def complete(self, id):
        row = self.get(id)
        if row.completed_at is None:
            now = now_seconds()
            return self.touch(row, now=now, completed_at=now)
        return row

    def uncomplete(self, id):
        row = self.get(id)
        if row.completed_at is not None:
            self.check_title(row.title, row.id)
            now = now_seconds()
            return self.touch(row, now=now, completed_at=None, incomplete_since=now)
        return row

    def delete(self, id):
        row = self.get(id, allow_deleted=True)
        if row.deleted_at is None:
            now = now_seconds()
            self.touch(row, now=now, deleted_at=now)

    def restore(self, id):
        row = self.get(id, allow_deleted=True)
        if row.deleted_at is not None:
            if row.completed_at is None:
                self.check_title(row.title, row.id)
            return self.touch(row, deleted_at=None)
        return row
