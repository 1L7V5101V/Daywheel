from sqlalchemy import Column, Text, Integer, ForeignKey, CheckConstraint, UniqueConstraint, Index, text
from app.db.base import Base

class JournalItem(Base):
    __tablename__ = "journal_items"
    id = Column(Text, primary_key=True)
    user_id = Column(Text, ForeignKey('users.id', ondelete="CASCADE"), nullable=False)
    name = Column(Text, nullable=False)
    normalized_name = Column(Text, nullable=False)
    icon = Column(Text, nullable=False)
    color = Column(Text, nullable=False)
    display_order = Column(Integer, nullable=False, server_default=text('0'))
    archived_at = Column(Integer, nullable=True)
    created_at = Column(Integer, nullable=False)
    updated_at = Column(Integer, nullable=False)
    version = Column(Integer, nullable=False, server_default=text('1'))
    __table_args__ = (Index('uq_journal_active_name', text('user_id'), text('normalized_name'), unique=True, sqlite_where=text('archived_at IS NULL')), Index('idx_journal_items_order', text('user_id'), text('archived_at'), text('display_order')),)

class JournalEntry(Base):
    __tablename__ = "journal_entries"
    id = Column(Text, primary_key=True)
    user_id = Column(Text, ForeignKey('users.id', ondelete="CASCADE"), nullable=False)
    item_id = Column(Text, ForeignKey('journal_items.id'), nullable=False)
    entry_date = Column(Text, nullable=False)
    count = Column(Integer, CheckConstraint('count BETWEEN 1 AND 99'), nullable=False)
    created_at = Column(Integer, nullable=False)
    updated_at = Column(Integer, nullable=False)
    version = Column(Integer, nullable=False, server_default=text('1'))
    __table_args__ = (UniqueConstraint('user_id','item_id','entry_date'), Index('idx_journal_entries_date', text('user_id'), text('entry_date')), Index('idx_journal_entries_item_date', text('user_id'), text('item_id'), text('entry_date')),)

