from sqlalchemy import Column, Text, Integer, ForeignKey, CheckConstraint, UniqueConstraint, Index, text
from app.db.base import Base

class TodoItem(Base):
    __tablename__ = "todo_items"
    id = Column(Text, primary_key=True)
    user_id = Column(Text, ForeignKey('users.id', ondelete="CASCADE"), nullable=False)
    title = Column(Text, CheckConstraint('length(title) BETWEEN 1 AND 200'), nullable=False)
    normalized_title = Column(Text, nullable=False)
    created_at = Column(Integer, nullable=False)
    completed_at = Column(Integer, nullable=True)
    incomplete_since = Column(Integer, nullable=False)
    updated_at = Column(Integer, nullable=False)
    deleted_at = Column(Integer, nullable=True)
    version = Column(Integer, nullable=False, server_default=text('1'))
    __table_args__ = (Index('uq_todo_active_incomplete_title', text('user_id'), text('normalized_title'), unique=True, sqlite_where=text('completed_at IS NULL AND deleted_at IS NULL')), Index('idx_todo_incomplete_order', text('user_id'), text('incomplete_since DESC'), sqlite_where=text('completed_at IS NULL AND deleted_at IS NULL')), Index('idx_todo_completed_order', text('user_id'), text('completed_at DESC'), sqlite_where=text('completed_at IS NOT NULL AND deleted_at IS NULL')),)

