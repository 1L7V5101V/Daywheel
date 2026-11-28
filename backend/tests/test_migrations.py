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
        assert connection.execute("SELECT version_num FROM alembic_version").fetchone() == ("0001",)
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
