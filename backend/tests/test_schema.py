from pathlib import Path
import sqlite3
from uuid import uuid4
import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import inspect
from app.db.session import make_engine, immediate_transaction
from app.db.base import Base
from app.models import User

TABLES = {"calendars", "calendar_events", "calendar_reminders", "google_accounts", "google_sync_states", "users", "user_settings", "sessions", "personal_access_tokens", "push_subscriptions", "reminder_dispatch_logs", "activity_categories", "activity_types", "activity_records", "todo_items", "journal_items", "journal_entries"}
INDEXES = {"uq_calendars_user_primary_local", "uq_calendars_user_google_ext", "idx_calendars_user", "idx_calendar_events_user_timed", "idx_calendar_events_user_allday", "idx_calendar_events_master", "uq_calendar_events_master_occ", "uq_calendar_events_external", "idx_calendar_reminders_due", "idx_calendar_reminders_event", "idx_google_sync_user", "idx_sessions_user", "idx_pat_user", "idx_push_user", "idx_categories_user", "idx_types_user_display", "idx_types_category", "idx_records_active_range", "idx_records_active_end", "uq_todo_active_incomplete_title", "idx_todo_incomplete_order", "idx_todo_completed_order", "uq_journal_active_name", "idx_journal_items_order", "idx_journal_entries_date", "idx_journal_entries_item_date"}

TABLES.add('offline_intent_logs')
INDEXES.update({'uq_offline_intent_user_intent', 'idx_offline_intent_user_processed'})


def test_migration_metadata_and_pragmas(config):
    engine=make_engine(config.db_path)
    try:
        assert set(inspect(engine).get_table_names()) == TABLES | {"alembic_version"}
        indexes={idx["name"] for table in TABLES for idx in inspect(engine).get_indexes(table)}
        assert indexes==INDEXES
        for _ in range(2):
            with engine.connect() as connection:
                assert [connection.exec_driver_sql("PRAGMA "+name).scalar() for name in ["journal_mode","foreign_keys","busy_timeout","synchronous"]]==["wal",1,5000,1]
                # SQLite reports TEXT PRIMARY KEY as nullable. Compare ordinary
                # column nullability directly; constraint behavior is tested below.
                for name, table in Base.metadata.tables.items():
                    columns = {column["name"]: column for column in inspect(connection).get_columns(name)}
                    assert set(columns) == set(table.columns.keys())
                    for column in table.columns:
                        actual = columns[column.name]
                        assert actual["type"].__class__._type_affinity == column.type.__class__._type_affinity
                        if not column.primary_key:
                            assert actual["nullable"] == column.nullable
    finally:
        engine.dispose()

def test_constraints(config):
    db=sqlite3.connect(config.db_path)
    db.execute("PRAGMA foreign_keys=ON")
    def insert(table, **values):
        values.setdefault("id",str(uuid4()))
        columns=",".join(values)
        db.execute(f"INSERT INTO {table} ({columns}) VALUES ({','.join('?' for _ in values)})",list(values.values()))
        return values["id"]
    try:
        user=insert("users",username="owner",password_hash="hash",created_at=1,updated_at=1)
        common=dict(user_id=user,created_at=1,updated_at=1)
        todo=dict(**common,title="Task",normalized_title="task",incomplete_since=1)
        insert("todo_items",**todo)
        with pytest.raises(sqlite3.IntegrityError): insert("todo_items",**todo)
        insert("todo_items",**todo,completed_at=2)
        insert("todo_items",**todo,deleted_at=2)
        with pytest.raises(sqlite3.IntegrityError): insert("todo_items",**{**todo,"title":""})
        item=insert("journal_items",**common,name="Water",normalized_name="water",icon="x",color="#A3B8D1")
        with pytest.raises(sqlite3.IntegrityError): insert("journal_items",**common,name="water",normalized_name="water",icon="x",color="#A3B8D1")
        entry=dict(**common,item_id=item,entry_date="2026-11-28",count=1)
        insert("journal_entries",**entry)
        with pytest.raises(sqlite3.IntegrityError): insert("journal_entries",**entry)
        for count in [0,100,-1]:
            with pytest.raises(sqlite3.IntegrityError): insert("journal_entries",**{**entry,"count":count,"entry_date":"2026-11-27"})
        insert("journal_entries",**{**entry,"count":99,"entry_date":"2026-11-26"})
        category=insert("activity_categories",**common,name="Work",color="#9CB7A0")
        activity=insert("activity_types",**common,category_id=category,name="Code")
        record=dict(**common,activity_type_id=activity,start_at=1,end_at=2)
        insert("activity_records",**record)
        insert("activity_records",**{**record,"activity_type_id":None,"is_unrecorded":1})
        for patch in [{"end_at":1},{"end_at":0},{"activity_type_id":None},{"is_unrecorded":1},{"is_unrecorded":2},{"is_placeholder":2}]:
            with pytest.raises(sqlite3.IntegrityError): insert("activity_records",**{**record,**patch})
        with pytest.raises(sqlite3.IntegrityError): insert("activity_records",**{**record,"activity_type_id":"missing"})
        with pytest.raises(sqlite3.IntegrityError): insert("personal_access_tokens",user_id=user,name="bad",token_prefix="x",token_hash="x",scope="admin",created_at=1)
        with pytest.raises(sqlite3.IntegrityError):
            db.execute("INSERT INTO user_settings (user_id,theme,updated_at) VALUES (?,?,?)",[user,"invalid",1])
        log=dict(user_id=user,reminder_type="journal_daily",dedupe_key="2026-11-28",dispatched_at=1)
        insert("reminder_dispatch_logs",**log)
        with pytest.raises(sqlite3.IntegrityError): insert("reminder_dispatch_logs",**log)
    finally:
        db.close()

def test_immediate_rollback(config):
    engine=make_engine(config.db_path)
    try:
        with pytest.raises(RuntimeError):
            with immediate_transaction(engine) as db:
                db.add(User(id=str(uuid4()),username="rollback",password_hash="x",created_at=1,updated_at=1))
                db.flush()
                raise RuntimeError("abort")
        with engine.connect() as conn:
            assert conn.exec_driver_sql("SELECT count(*) FROM users").scalar()==0
    finally:
        engine.dispose()

def test_migration_roundtrip(config):
    engine=make_engine(config.db_path)
    migration=Config("alembic.ini")
    migration.attributes["engine"]=engine
    try:
        command.downgrade(migration,"base")
        assert inspect(engine).get_table_names()==["alembic_version"]
        command.upgrade(migration,"head")
        assert set(inspect(engine).get_table_names())==TABLES | {"alembic_version"}
    finally:
        engine.dispose()


def test_calendar_metadata_matches_migration(config, tmp_path):
    """Compare actual DDL from both paths, including checks and partial indexes."""
    import re
    from sqlalchemy import create_engine
    engine = make_engine(config.db_path)
    metadata_engine = create_engine('sqlite:///' + (tmp_path / 'metadata.db').as_posix())
    calendar_tables = {'calendars','calendar_events','calendar_reminders','google_accounts','google_sync_states'}

    def normalized(value):
        return re.sub(r'[\s()]', '', str(value)).lower()

    def foreign_keys(inspector, table):
        # SQLAlchemy's SQLite SQL parser loses ON DELETE options for inline
        # REFERENCES. PRAGMA reports the rules SQLite actually enforces.
        with inspector.bind.connect() as connection:
            return {(f[3], f[2], f[4], f[5], f[6])
                    for f in connection.exec_driver_sql(f'PRAGMA foreign_key_list({table})')}

    def indexes(inspector, table):
        return {(i['name'], tuple(i['column_names']), bool(i['unique']), normalized(i['dialect_options'].get('sqlite_where', '')))
                for i in inspector.get_indexes(table)}

    try:
        Base.metadata.create_all(metadata_engine)
        actual, expected = inspect(engine), inspect(metadata_engine)
        for table in calendar_tables:
            actual_columns = {c['name']: c for c in actual.get_columns(table)}
            expected_columns = {c['name']: c for c in expected.get_columns(table)}
            assert actual_columns.keys() == expected_columns.keys()
            for name, column in actual_columns.items():
                other = expected_columns[name]
                assert normalized(column['default']) == normalized(other['default'])
                assert column['type']._type_affinity == other['type']._type_affinity
                if not column['primary_key']:
                    assert column['nullable'] == other['nullable']
            assert foreign_keys(actual, table) == foreign_keys(expected, table)
            assert indexes(actual, table) == indexes(expected, table)
            assert {normalized(c['sqltext']) for c in actual.get_check_constraints(table)} == {normalized(c['sqltext']) for c in expected.get_check_constraints(table)}
            assert {tuple(c['column_names']) for c in actual.get_unique_constraints(table)} == {tuple(c['column_names']) for c in expected.get_unique_constraints(table)}
    finally:
        engine.dispose()
        metadata_engine.dispose()
