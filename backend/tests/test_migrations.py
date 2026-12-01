from pathlib import Path
from contextlib import closing
import sqlite3
import pytest
from alembic import command
from alembic.config import Config


@pytest.fixture
def migrated(tmp_path, monkeypatch):
    path = tmp_path / "migration.db"
    monkeypatch.setenv("DAYWHEEL_DB_PATH", str(path))
    config = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
    command.upgrade(config, "head")
    with closing(sqlite3.connect(path)) as connection:
        connection.execute("PRAGMA foreign_keys=ON")
        assert connection.execute("SELECT version_num FROM alembic_version").fetchone() == ("0004",)
        connection.execute("INSERT INTO users (id, username, password_hash, created_at, updated_at) VALUES ('u', 'admin', 'hash', 1, 1)")
        yield connection


def test_todo_partial_unique_index(migrated):
    sql = "INSERT INTO todo_items (id, user_id, title, normalized_title, created_at, incomplete_since, updated_at, completed_at, deleted_at) VALUES (?, 'u', 'Task', 'task', 1, 1, 1, ?, ?)"
    migrated.execute(sql, ("a", None, None))
    with pytest.raises(sqlite3.IntegrityError):
        migrated.execute(sql, ("b", None, None))
    migrated.execute(sql, ("completed", 2, None))
    migrated.execute(sql, ("deleted", None, 2))
    migrated.execute("UPDATE todo_items SET completed_at=2 WHERE id='a'")
    migrated.execute(sql, ("new", None, None))
    with pytest.raises(sqlite3.IntegrityError):
        migrated.execute("UPDATE todo_items SET completed_at=NULL WHERE id='a'")


def test_journal_unique_and_count(migrated):
    migrated.execute("INSERT INTO journal_items (id, user_id, name, normalized_name, icon, color, created_at, updated_at) VALUES ('item', 'u', 'Water', 'water', 'x', '#000000', 1, 1)")
    sql = "INSERT INTO journal_entries (id, user_id, item_id, entry_date, count, created_at, updated_at) VALUES (?, 'u', 'item', ?, ?, 1, 1)"
    migrated.execute(sql, ("one", "2026-01-01", 1))
    migrated.execute(sql, ("max", "2026-01-02", 99))
    for args in [("duplicate", "2026-01-01", 2), ("zero", "2026-01-03", 0), ("negative", "2026-01-03", -1), ("over", "2026-01-03", 100)]:
        with pytest.raises(sqlite3.IntegrityError):
            migrated.execute(sql, args)


def test_activity_record_constraints(migrated):
    migrated.execute("INSERT INTO activity_categories (id,user_id,name,color,created_at,updated_at) VALUES ('c','u','Category','#000000',1,1)")
    migrated.execute("INSERT INTO activity_types (id,user_id,category_id,name,created_at,updated_at) VALUES ('t','u','c','Type',1,1)")
    sql = "INSERT INTO activity_records (id,user_id,activity_type_id,is_unrecorded,start_at,end_at,is_placeholder,created_at,updated_at) VALUES (?,'u',?,?,?,?,?,1,1)"
    migrated.execute(sql, ("recorded", "t", 0, 1, 2, 0))
    migrated.execute(sql, ("unrecorded", None, 1, 1, 2, 1))
    for i, args in enumerate([
        ("t", 0, 1, 1, 0), ("t", 0, 2, 1, 0), (None, 0, 1, 2, 0),
        ("t", 1, 1, 2, 0), (None, 2, 1, 2, 0), ("t", 0, 1, 2, 2),
        ("missing", 0, 1, 2, 0),
    ]):
        with pytest.raises(sqlite3.IntegrityError):
            migrated.execute(sql, (str(i), *args))


def test_calendar_backfill_from_0001(tmp_path, monkeypatch):
    path = tmp_path / 'backfill.db'
    monkeypatch.setenv('DAYWHEEL_DB_PATH', str(path))
    config = Config(str(Path(__file__).resolve().parents[1] / 'alembic.ini'))
    command.upgrade(config, '0001')
    with closing(sqlite3.connect(path)) as db:
        db.executemany('INSERT INTO users (id,username,password_hash,created_at,updated_at) VALUES (?,?,?,1,1)',
                       [('a','alice','hash'), ('b','bob','hash')])
        db.commit()
    command.upgrade(config, '0002')
    with closing(sqlite3.connect(path)) as db:
        assert db.execute('SELECT DISTINCT color, version FROM calendars').fetchall() == [('#A3B8D1', 1)]
    command.upgrade(config, 'head')
    with closing(sqlite3.connect(path)) as db:
        rows = db.execute('SELECT user_id,source_type,name,color,is_primary_local,is_selected,read_only,version FROM calendars ORDER BY user_id').fetchall()
        assert rows == [(u,'local','个人日程','#4285F4',1,1,0,2) for u in ['a','b']]
        assert db.execute('SELECT count(DISTINCT id) FROM calendars').fetchone() == (2,)


def calendar_insert(db, table, **values):
    from uuid import uuid4
    values.setdefault('id', str(uuid4()))
    db.execute(f"INSERT INTO {table} ({','.join(values)}) VALUES ({','.join('?' for _ in values)})", list(values.values()))
    return values['id']


@pytest.fixture
def calendar_database(migrated):
    common = dict(user_id='u',created_at=1,updated_at=1)
    calendar_insert(migrated,'calendars',id='local',source_type='local',name='Local',color='#000000',is_primary_local=1,**common)
    calendar_insert(migrated,'calendar_events',id='master',calendar_id='local',title='Master',start_at=1,end_at=2,
                    recurrence_freq='daily',recurrence_interval=1,recurrence_end_type='count',recurrence_count=3,**common)
    return migrated, common


@pytest.mark.parametrize('patch', [
    dict(source_type='invalid'), dict(source_type='google'),dict(external_id='not-local'),dict(read_only=1),
    dict(is_primary_local=2),dict(is_selected=2),dict(read_only=2),dict(is_google_primary=2),
    dict(is_primary_local=1),dict(user_id='missing'),
])
def test_calendar_checks(calendar_database, patch):
    db,common = calendar_database
    values = dict(**common,source_type='local',name='Other',color='#000000')
    with pytest.raises(sqlite3.IntegrityError):
        calendar_insert(db,'calendars',**{**values,**patch})


@pytest.mark.parametrize('patch', [
    dict(title=' '),dict(title='x'*201),dict(is_all_day=2),dict(end_at=1),dict(start_at=None),
    dict(start_date='2026-01-01'),dict(is_all_day=1),
    dict(is_all_day=1,start_at=None,end_at=None,start_date='2026-02-02',end_date='2026-02-01'),
    dict(recurrence_freq='hourly'),dict(recurrence_freq='daily'),dict(recurrence_interval=1),
    dict(recurrence_freq='daily',recurrence_interval=0,recurrence_end_type='never'),
    dict(recurrence_freq='daily',recurrence_interval=1,recurrence_end_type='bad'),
    dict(recurrence_freq='daily',recurrence_interval=1,recurrence_end_type='count'),
    dict(recurrence_freq='daily',recurrence_interval=1,recurrence_end_type='count',recurrence_count=0),
    dict(recurrence_freq='daily',recurrence_interval=1,recurrence_end_type='until'),
    dict(recurrence_freq='daily',recurrence_interval=1,recurrence_end_type='never',recurrence_count=2),
    dict(recurrence_freq='daily',recurrence_interval=1,recurrence_end_type='count',recurrence_count=2,recurrence_until_date='2026-01-01'),
    dict(recurring_master_id='master'),dict(original_occurrence_date='2026-01-01'),dict(is_cancelled_exception=1),
    dict(is_cancelled_exception=2),dict(recurring_master_id='missing',original_occurrence_date='2026-01-01'),
    dict(recurring_master_id='master',original_occurrence_date='2026-01-01',recurrence_freq='daily',recurrence_interval=1,recurrence_end_type='never'),
])
def test_event_checks(calendar_database, patch):
    db,common = calendar_database
    values = dict(**common,calendar_id='local',title='Event',start_at=1,end_at=2)
    with pytest.raises(sqlite3.IntegrityError):
        calendar_insert(db,'calendar_events',**{**values,**patch})


def test_calendar_partial_uniques_and_statuses(calendar_database):
    db,common = calendar_database
    google = dict(**common,source_type='google',external_id='g',read_only=1,name='Google',color='#000000')
    calendar_insert(db,'calendars',**google)
    with pytest.raises(sqlite3.IntegrityError):
        calendar_insert(db,'calendars',**google)
    event = dict(**common,calendar_id='local',title='Exception',start_at=1,end_at=2,
                 recurring_master_id='master',original_occurrence_date='2026-01-01')
    calendar_insert(db,'calendar_events',**event)
    with pytest.raises(sqlite3.IntegrityError):
        calendar_insert(db,'calendar_events',**event)
    calendar_insert(db,'calendar_events',**event,deleted_at=1)
    external = dict(**common,calendar_id='local',title='External',start_at=1,end_at=2,external_event_id='external')
    calendar_insert(db,'calendar_events',**external)
    with pytest.raises(sqlite3.IntegrityError):
        calendar_insert(db,'calendar_events',**external)
    calendar_insert(db,'calendar_events',**external,deleted_at=1)
    reminder = dict(**common,event_id='master',occurrence_date='2026-01-01',occurrence_start_at=1,occurrence_end_at=2,trigger_at=1)
    for status in ['pending','sent','snoozed','skipped','cancelled']:
        calendar_insert(db,'calendar_reminders',**reminder,status=status)
    with pytest.raises(sqlite3.IntegrityError):
        calendar_insert(db,'calendar_reminders',**reminder,status='bad')
    account = dict(**common,account_email='a@example.com',access_token='x',connected_at=1,sync_timezone='UTC')
    calendar_insert(db,'google_accounts',**account)
    with pytest.raises(sqlite3.IntegrityError):
        calendar_insert(db,'google_accounts',**account)
    db.execute("INSERT INTO google_sync_states (calendar_id,user_id,sync_timezone,updated_at) VALUES ('local','u','UTC',1)")
    for status in ['idle','syncing','error']:
        db.execute('UPDATE google_sync_states SET sync_status=?',(status,))
    with pytest.raises(sqlite3.IntegrityError):
        db.execute("UPDATE google_sync_states SET sync_status='bad'")
