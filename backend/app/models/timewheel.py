from sqlalchemy import Column, Text, Integer, ForeignKey, CheckConstraint, UniqueConstraint, Index, text
from app.db.base import Base

class ActivityCategory(Base):
    __tablename__ = "activity_categories"
    id = Column(Text, primary_key=True)
    user_id = Column(Text, ForeignKey('users.id', ondelete="CASCADE"), nullable=False)
    name = Column(Text, nullable=False)
    color = Column(Text, nullable=False)
    sort_order = Column(Integer, nullable=False, server_default=text('0'))
    archived_at = Column(Integer, nullable=True)
    created_at = Column(Integer, nullable=False)
    updated_at = Column(Integer, nullable=False)
    version = Column(Integer, nullable=False, server_default=text('1'))
    __table_args__ = (Index('idx_categories_user', text('user_id'), text('archived_at'), text('sort_order')),)

class ActivityType(Base):
    __tablename__ = "activity_types"
    id = Column(Text, primary_key=True)
    user_id = Column(Text, ForeignKey('users.id', ondelete="CASCADE"), nullable=False)
    category_id = Column(Text, ForeignKey('activity_categories.id'), nullable=False)
    name = Column(Text, nullable=False)
    category_sort_order = Column(Integer, nullable=False, server_default=text('0'))
    display_order = Column(Integer, nullable=False, server_default=text('0'))
    archived_at = Column(Integer, nullable=True)
    archived_with_category = Column(Integer, nullable=False, server_default=text('0'))
    created_at = Column(Integer, nullable=False)
    updated_at = Column(Integer, nullable=False)
    version = Column(Integer, nullable=False, server_default=text('1'))
    __table_args__ = (Index('idx_types_user_display', text('user_id'), text('archived_at'), text('display_order')), Index('idx_types_category', text('category_id'), text('category_sort_order')),)

class ActivityRecord(Base):
    __tablename__ = "activity_records"
    id = Column(Text, primary_key=True)
    user_id = Column(Text, ForeignKey('users.id', ondelete="CASCADE"), nullable=False)
    activity_type_id = Column(Text, ForeignKey('activity_types.id'), nullable=True)
    is_unrecorded = Column(Integer, CheckConstraint('is_unrecorded IN (0, 1)'), nullable=False, server_default=text('0'))
    start_at = Column(Integer, nullable=False)
    end_at = Column(Integer, nullable=False)
    note = Column(Text, nullable=False, server_default=text("''"))
    is_placeholder = Column(Integer, CheckConstraint('is_placeholder IN (0, 1)'), nullable=False, server_default=text('0'))
    created_at = Column(Integer, nullable=False)
    updated_at = Column(Integer, nullable=False)
    deleted_at = Column(Integer, nullable=True)
    version = Column(Integer, nullable=False, server_default=text('1'))
    __table_args__ = (CheckConstraint('end_at > start_at'), CheckConstraint('(is_unrecorded = 1 AND activity_type_id IS NULL)\n        OR (is_unrecorded = 0 AND activity_type_id IS NOT NULL)'), Index('idx_records_active_range', text('user_id'), text('start_at'), text('end_at'), sqlite_where=text('deleted_at IS NULL')), Index('idx_records_active_end', text('user_id'), text('end_at DESC'), sqlite_where=text('deleted_at IS NULL')),)

