"""Calendar storage. Types, defaults, checks and indexes mirror migration 0002."""
from sqlalchemy import Column, Text, Integer, ForeignKey, CheckConstraint, Index, text
from app.db.base import Base


class Calendar(Base):
    __tablename__ = "calendars"
    id = Column(Text, primary_key=True)
    user_id = Column(Text, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    source_type = Column(Text, CheckConstraint("source_type IN ('local', 'google')"), nullable=False)
    name = Column(Text, nullable=False)
    color = Column(Text, nullable=False)
    is_primary_local = Column(Integer, CheckConstraint('is_primary_local IN (0, 1)'), nullable=False, server_default=text('0'))
    is_selected = Column(Integer, CheckConstraint('is_selected IN (0, 1)'), nullable=False, server_default=text('1'))
    read_only = Column(Integer, CheckConstraint('read_only IN (0, 1)'), nullable=False, server_default=text('0'))
    external_id = Column(Text, nullable=True)
    external_summary = Column(Text, nullable=True)
    is_google_primary = Column(Integer, CheckConstraint('is_google_primary IN (0, 1)'), nullable=False, server_default=text('0'))
    created_at = Column(Integer, nullable=False)
    updated_at = Column(Integer, nullable=False)
    version = Column(Integer, nullable=False, server_default=text('1'))
    __table_args__ = (
        CheckConstraint("(source_type = 'local' AND external_id IS NULL AND read_only = 0) OR (source_type = 'google' AND external_id IS NOT NULL)"),
        Index('uq_calendars_user_primary_local', 'user_id', unique=True, sqlite_where=text('is_primary_local = 1')),
        Index('uq_calendars_user_google_ext', 'user_id', 'external_id', unique=True, sqlite_where=text("source_type = 'google'")),
        Index('idx_calendars_user', 'user_id', 'source_type', 'is_selected'),
    )

class CalendarEvent(Base):
    __tablename__ = "calendar_events"
    id = Column(Text, primary_key=True)
    user_id = Column(Text, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    calendar_id = Column(Text, ForeignKey("calendars.id", ondelete="CASCADE"), nullable=False)
    title = Column(Text, CheckConstraint('length(trim(title)) BETWEEN 1 AND 200'), nullable=False)
    description = Column(Text, nullable=False, server_default=text("''"))
    location = Column(Text, nullable=False, server_default=text("''"))
    color = Column(Text, nullable=True)
    is_all_day = Column(Integer, CheckConstraint('is_all_day IN (0, 1)'), nullable=False, server_default=text('0'))
    start_at = Column(Integer, nullable=True)
    end_at = Column(Integer, nullable=True)
    event_timezone = Column(Text, nullable=False, server_default=text("'UTC'"))
    start_date = Column(Text, nullable=True)
    end_date = Column(Text, nullable=True)
    recurrence_freq = Column(Text, CheckConstraint("recurrence_freq IN ('daily', 'weekly', 'monthly', 'yearly')"), nullable=True)
    recurrence_interval = Column(Integer, CheckConstraint('recurrence_interval IS NULL OR recurrence_interval >= 1'), nullable=True)
    recurrence_end_type = Column(Text, CheckConstraint("recurrence_end_type IN ('never', 'until', 'count')"), nullable=True)
    recurrence_until_date = Column(Text, nullable=True)
    recurrence_count = Column(Integer, CheckConstraint('recurrence_count IS NULL OR recurrence_count >= 1'), nullable=True)
    recurring_master_id = Column(Text, ForeignKey("calendar_events.id", ondelete="CASCADE"), nullable=True)
    original_occurrence_date = Column(Text, nullable=True)
    is_cancelled_exception = Column(Integer, CheckConstraint('is_cancelled_exception IN (0, 1)'), nullable=False, server_default=text('0'))
    reminders_json = Column(Text, nullable=False, server_default=text("'[]'"))
    external_event_id = Column(Text, nullable=True)
    external_etag = Column(Text, nullable=True)
    external_updated_at = Column(Integer, nullable=True)
    external_html_link = Column(Text, nullable=True)
    display_from_at = Column(Integer, nullable=True)
    display_from_date = Column(Text, nullable=True)
    created_at = Column(Integer, nullable=False)
    updated_at = Column(Integer, nullable=False)
    deleted_at = Column(Integer, nullable=True)
    version = Column(Integer, nullable=False, server_default=text('1'))
    __table_args__ = (
        CheckConstraint('(is_all_day = 0 AND start_at IS NOT NULL AND end_at IS NOT NULL AND end_at > start_at AND start_date IS NULL AND end_date IS NULL) OR (is_all_day = 1 AND start_date IS NOT NULL AND end_date IS NOT NULL AND end_date >= start_date AND start_at IS NULL AND end_at IS NULL)'),
        CheckConstraint("(recurrence_freq IS NULL AND recurrence_interval IS NULL AND recurrence_end_type IS NULL AND recurrence_until_date IS NULL AND recurrence_count IS NULL) OR (recurrence_freq IS NOT NULL AND recurrence_interval IS NOT NULL AND recurrence_end_type IS NOT NULL AND ((recurrence_end_type = 'never' AND recurrence_until_date IS NULL AND recurrence_count IS NULL) OR (recurrence_end_type = 'until' AND recurrence_until_date IS NOT NULL AND recurrence_count IS NULL) OR (recurrence_end_type = 'count' AND recurrence_count IS NOT NULL AND recurrence_until_date IS NULL)))"),
        CheckConstraint('(recurring_master_id IS NULL AND original_occurrence_date IS NULL AND is_cancelled_exception = 0) OR (recurring_master_id IS NOT NULL AND original_occurrence_date IS NOT NULL AND recurrence_freq IS NULL)'),
        Index('idx_calendar_events_user_timed', 'user_id', 'start_at', 'end_at', sqlite_where=text('deleted_at IS NULL AND is_all_day = 0')),
        Index('idx_calendar_events_user_allday', 'user_id', 'start_date', 'end_date', sqlite_where=text('deleted_at IS NULL AND is_all_day = 1')),
        Index('idx_calendar_events_master', 'recurring_master_id', 'original_occurrence_date', sqlite_where=text('deleted_at IS NULL')),
        Index('uq_calendar_events_master_occ', 'recurring_master_id', 'original_occurrence_date', unique=True, sqlite_where=text('deleted_at IS NULL AND recurring_master_id IS NOT NULL')),
        Index('uq_calendar_events_external', 'calendar_id', 'external_event_id', unique=True, sqlite_where=text('deleted_at IS NULL AND external_event_id IS NOT NULL')),
    )

class CalendarReminder(Base):
    __tablename__ = "calendar_reminders"
    id = Column(Text, primary_key=True)
    user_id = Column(Text, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    event_id = Column(Text, ForeignKey("calendar_events.id", ondelete="CASCADE"), nullable=False)
    occurrence_date = Column(Text, nullable=False)
    occurrence_start_at = Column(Integer, nullable=False)
    occurrence_end_at = Column(Integer, nullable=False)
    trigger_at = Column(Integer, nullable=False)
    snoozed_from_id = Column(Text, ForeignKey("calendar_reminders.id", ondelete="SET NULL"), nullable=True)
    status = Column(Text, CheckConstraint("status IN ('pending', 'sent', 'snoozed', 'skipped', 'cancelled')"), nullable=False, server_default=text("'pending'"))
    sent_at = Column(Integer, nullable=True)
    created_at = Column(Integer, nullable=False)
    updated_at = Column(Integer, nullable=False)
    __table_args__ = (
        Index('idx_calendar_reminders_due', 'status', 'trigger_at'),
        Index('idx_calendar_reminders_event', 'event_id', 'occurrence_date'),
    )

class GoogleAccount(Base):
    __tablename__ = "google_accounts"
    id = Column(Text, primary_key=True)
    user_id = Column(Text, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, unique=True)
    account_email = Column(Text, nullable=False)
    access_token = Column(Text, nullable=False)
    refresh_token = Column(Text, nullable=False, server_default=text("''"))
    token_expires_at = Column(Integer, nullable=True)
    connected_at = Column(Integer, nullable=False)
    disconnected_at = Column(Integer, nullable=True)
    sync_timezone = Column(Text, nullable=False)
    sync_start_at = Column(Integer, nullable=True)
    sync_start_date = Column(Text, nullable=True)
    created_at = Column(Integer, nullable=False)
    updated_at = Column(Integer, nullable=False)

class GoogleSyncState(Base):
    __tablename__ = "google_sync_states"
    calendar_id = Column(Text, ForeignKey("calendars.id", ondelete="CASCADE"), primary_key=True)
    user_id = Column(Text, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    sync_token = Column(Text, nullable=True)
    sync_timezone = Column(Text, nullable=False)
    sync_start_at = Column(Integer, nullable=True)
    sync_start_date = Column(Text, nullable=True)
    sync_status = Column(Text, CheckConstraint("sync_status IN ('idle', 'syncing', 'error')"), nullable=False, server_default=text("'idle'"))
    last_synced_at = Column(Integer, nullable=True)
    last_success_at = Column(Integer, nullable=True)
    last_error = Column(Text, nullable=True)
    updated_at = Column(Integer, nullable=False)
    __table_args__ = (
        Index('idx_google_sync_user', 'user_id'),
    )
