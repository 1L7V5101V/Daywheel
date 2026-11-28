from sqlalchemy import Column, Text, Integer, ForeignKey, CheckConstraint, UniqueConstraint, Index, text
from app.db.base import Base

class UserSettings(Base):
    __tablename__ = "user_settings"
    user_id = Column(Text, ForeignKey('users.id', ondelete="CASCADE"), primary_key=True)
    primary_timezone = Column(Text, nullable=False, server_default=text("'UTC'"))
    first_record_start_at = Column(Integer, nullable=True)
    theme = Column(Text, CheckConstraint("theme IN ('light', 'dark', 'system')"), nullable=False, server_default=text("'system'"))
    timewheel_reminder_enabled = Column(Integer, nullable=False, server_default=text('0'))
    timewheel_reminder_interval_min = Column(Integer, CheckConstraint('timewheel_reminder_interval_min > 0'), nullable=False, server_default=text('120'))
    dnd_enabled = Column(Integer, nullable=False, server_default=text('0'))
    dnd_start_hhmm = Column(Text, nullable=False, server_default=text("'23:00'"))
    dnd_end_hhmm = Column(Text, nullable=False, server_default=text("'07:00'"))
    journal_reminder_enabled = Column(Integer, nullable=False, server_default=text('0'))
    journal_reminder_time_hhmm = Column(Text, nullable=False, server_default=text("'22:00'"))
    updated_at = Column(Integer, nullable=False)
    version = Column(Integer, nullable=False, server_default=text('1'))

class PushSubscription(Base):
    __tablename__ = "push_subscriptions"
    id = Column(Text, primary_key=True)
    user_id = Column(Text, ForeignKey('users.id', ondelete="CASCADE"), nullable=False)
    endpoint = Column(Text, nullable=False, unique=True)
    p256dh = Column(Text, nullable=False)
    auth = Column(Text, nullable=False)
    user_agent = Column(Text, nullable=False, server_default=text("''"))
    created_at = Column(Integer, nullable=False)
    updated_at = Column(Integer, nullable=False)
    __table_args__ = (Index('idx_push_user', text('user_id')),)

class ReminderDispatchLog(Base):
    __tablename__ = "reminder_dispatch_logs"
    id = Column(Text, primary_key=True)
    user_id = Column(Text, ForeignKey('users.id', ondelete="CASCADE"), nullable=False)
    reminder_type = Column(Text, CheckConstraint("reminder_type IN ('timewheel_inactivity', 'journal_daily')"), nullable=False)
    dedupe_key = Column(Text, nullable=False)
    dispatched_at = Column(Integer, nullable=False)
    __table_args__ = (UniqueConstraint('user_id','reminder_type','dedupe_key'),)

