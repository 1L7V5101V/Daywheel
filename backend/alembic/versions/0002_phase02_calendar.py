"""Phase 02 calendar schema, frozen from technical plan section 2."""
from uuid import uuid4
from time import time
from alembic import op
import sqlalchemy as sa

revision = "0002"
down_revision = "0001"
branch_labels = None
depends_on = None

SQL = r"""
CREATE TABLE calendars (
    id                 TEXT PRIMARY KEY,
    user_id            TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    source_type        TEXT NOT NULL CHECK (source_type IN ('local', 'google')),
    name               TEXT NOT NULL,
    color              TEXT NOT NULL,
    is_primary_local   INTEGER NOT NULL DEFAULT 0 CHECK (is_primary_local IN (0, 1)),
    is_selected        INTEGER NOT NULL DEFAULT 1 CHECK (is_selected IN (0, 1)),
    read_only          INTEGER NOT NULL DEFAULT 0 CHECK (read_only IN (0, 1)),
    external_id        TEXT,
    external_summary   TEXT,
    is_google_primary  INTEGER NOT NULL DEFAULT 0 CHECK (is_google_primary IN (0, 1)),
    created_at         INTEGER NOT NULL,
    updated_at         INTEGER NOT NULL,
    version            INTEGER NOT NULL DEFAULT 1,
    CHECK ((source_type = 'local' AND external_id IS NULL AND read_only = 0)
        OR (source_type = 'google' AND external_id IS NOT NULL))
);

CREATE UNIQUE INDEX uq_calendars_user_primary_local
    ON calendars(user_id)
    WHERE is_primary_local = 1;

CREATE UNIQUE INDEX uq_calendars_user_google_ext
    ON calendars(user_id, external_id)
    WHERE source_type = 'google';

CREATE INDEX idx_calendars_user
    ON calendars(user_id, source_type, is_selected);


CREATE TABLE calendar_events (
    id                       TEXT PRIMARY KEY,
    user_id                  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    calendar_id              TEXT NOT NULL REFERENCES calendars(id) ON DELETE CASCADE,
    title                    TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 200),
    description              TEXT NOT NULL DEFAULT '',
    location                 TEXT NOT NULL DEFAULT '',
    color                    TEXT,
    is_all_day               INTEGER NOT NULL DEFAULT 0 CHECK (is_all_day IN (0, 1)),
    start_at                 INTEGER,
    end_at                   INTEGER,
    event_timezone           TEXT NOT NULL DEFAULT 'UTC',
    start_date               TEXT,
    end_date                 TEXT,
    recurrence_freq          TEXT CHECK (recurrence_freq IN ('daily', 'weekly', 'monthly', 'yearly')),
    recurrence_interval      INTEGER CHECK (recurrence_interval IS NULL OR recurrence_interval >= 1),
    recurrence_end_type      TEXT CHECK (recurrence_end_type IN ('never', 'until', 'count')),
    recurrence_until_date    TEXT,
    recurrence_count         INTEGER CHECK (recurrence_count IS NULL OR recurrence_count >= 1),
    recurring_master_id      TEXT REFERENCES calendar_events(id) ON DELETE CASCADE,
    original_occurrence_date TEXT,
    is_cancelled_exception   INTEGER NOT NULL DEFAULT 0 CHECK (is_cancelled_exception IN (0, 1)),
    reminders_json           TEXT NOT NULL DEFAULT '[]',
    external_event_id        TEXT,
    external_etag            TEXT,
    external_updated_at      INTEGER,
    external_html_link       TEXT,
    display_from_at          INTEGER,
    display_from_date        TEXT,
    created_at               INTEGER NOT NULL,
    updated_at               INTEGER NOT NULL,
    deleted_at               INTEGER,
    version                  INTEGER NOT NULL DEFAULT 1,
    CHECK ((is_all_day = 0 AND start_at IS NOT NULL AND end_at IS NOT NULL AND end_at > start_at
            AND start_date IS NULL AND end_date IS NULL)
        OR (is_all_day = 1 AND start_date IS NOT NULL AND end_date IS NOT NULL AND end_date >= start_date
            AND start_at IS NULL AND end_at IS NULL)),
    CHECK ((recurrence_freq IS NULL AND recurrence_interval IS NULL AND recurrence_end_type IS NULL
            AND recurrence_until_date IS NULL AND recurrence_count IS NULL)
        OR (recurrence_freq IS NOT NULL AND recurrence_interval IS NOT NULL AND recurrence_end_type IS NOT NULL
            AND ((recurrence_end_type = 'never' AND recurrence_until_date IS NULL AND recurrence_count IS NULL)
              OR (recurrence_end_type = 'until' AND recurrence_until_date IS NOT NULL AND recurrence_count IS NULL)
              OR (recurrence_end_type = 'count' AND recurrence_count IS NOT NULL AND recurrence_until_date IS NULL)))),
    CHECK ((recurring_master_id IS NULL AND original_occurrence_date IS NULL AND is_cancelled_exception = 0)
        OR (recurring_master_id IS NOT NULL AND original_occurrence_date IS NOT NULL AND recurrence_freq IS NULL))
);

CREATE INDEX idx_calendar_events_user_timed
    ON calendar_events(user_id, start_at, end_at)
    WHERE deleted_at IS NULL AND is_all_day = 0;

CREATE INDEX idx_calendar_events_user_allday
    ON calendar_events(user_id, start_date, end_date)
    WHERE deleted_at IS NULL AND is_all_day = 1;

CREATE INDEX idx_calendar_events_master
    ON calendar_events(recurring_master_id, original_occurrence_date)
    WHERE deleted_at IS NULL;

CREATE UNIQUE INDEX uq_calendar_events_master_occ
    ON calendar_events(recurring_master_id, original_occurrence_date)
    WHERE deleted_at IS NULL AND recurring_master_id IS NOT NULL;

CREATE UNIQUE INDEX uq_calendar_events_external
    ON calendar_events(calendar_id, external_event_id)
    WHERE deleted_at IS NULL AND external_event_id IS NOT NULL;


CREATE TABLE calendar_reminders (
    id                  TEXT PRIMARY KEY,
    user_id             TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    event_id            TEXT NOT NULL REFERENCES calendar_events(id) ON DELETE CASCADE,
    occurrence_date     TEXT NOT NULL,
    occurrence_start_at INTEGER NOT NULL,
    occurrence_end_at   INTEGER NOT NULL,
    trigger_at          INTEGER NOT NULL,
    snoozed_from_id     TEXT REFERENCES calendar_reminders(id) ON DELETE SET NULL,
    status              TEXT NOT NULL DEFAULT 'pending'
                        CHECK (status IN ('pending', 'sent', 'snoozed', 'skipped', 'cancelled')),
    sent_at             INTEGER,
    created_at          INTEGER NOT NULL,
    updated_at          INTEGER NOT NULL
);

CREATE INDEX idx_calendar_reminders_due
    ON calendar_reminders(status, trigger_at);

CREATE INDEX idx_calendar_reminders_event
    ON calendar_reminders(event_id, occurrence_date);


CREATE TABLE google_accounts (
    id               TEXT PRIMARY KEY,
    user_id          TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    account_email    TEXT NOT NULL,
    access_token     TEXT NOT NULL,
    refresh_token    TEXT NOT NULL DEFAULT '',
    token_expires_at INTEGER,
    connected_at     INTEGER NOT NULL,
    disconnected_at  INTEGER,
    sync_timezone    TEXT NOT NULL,
    sync_start_at    INTEGER,
    sync_start_date  TEXT,
    created_at       INTEGER NOT NULL,
    updated_at       INTEGER NOT NULL
);

CREATE TABLE google_sync_states (
    calendar_id     TEXT PRIMARY KEY REFERENCES calendars(id) ON DELETE CASCADE,
    user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    sync_token      TEXT,
    sync_timezone   TEXT NOT NULL,
    sync_start_at   INTEGER,
    sync_start_date TEXT,
    sync_status     TEXT NOT NULL DEFAULT 'idle' CHECK (sync_status IN ('idle', 'syncing', 'error')),
    last_synced_at  INTEGER,
    last_success_at INTEGER,
    last_error      TEXT,
    updated_at      INTEGER NOT NULL
);

CREATE INDEX idx_google_sync_user
    ON google_sync_states(user_id);
"""


def upgrade():
    for statement in SQL.split(';'):
        if statement.strip():
            op.execute(statement)
    connection = op.get_bind()
    users = connection.execute(sa.text("SELECT id FROM users WHERE NOT EXISTS (SELECT 1 FROM calendars WHERE calendars.user_id = users.id AND is_primary_local = 1)")).scalars().all()
    now = int(time())
    for user_id in users:
        connection.execute(sa.text("""INSERT INTO calendars
            (id, user_id, source_type, name, color, is_primary_local, is_selected, read_only, version, created_at, updated_at)
            VALUES (:id, :user_id, 'local', '个人日程', '#A3B8D1', 1, 1, 0, 1, :now, :now)"""),
            dict(id=str(uuid4()), user_id=user_id, now=now))


def downgrade():
    for name in ['google_sync_states', 'google_accounts', 'calendar_reminders', 'calendar_events', 'calendars']:
        op.drop_table(name)
