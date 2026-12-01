import importlib.util
from pathlib import Path

import sqlalchemy as sa
from alembic.migration import MigrationContext
from alembic.operations import Operations


def test_palette_migration_preserves_custom_and_external_colors():
    path = Path(__file__).resolve().parents[1] / 'alembic/versions/0004_activity_palette.py'
    spec = importlib.util.spec_from_file_location('palette_migration', path)
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)
    engine = sa.create_engine('sqlite://')
    try:
        with engine.begin() as connection:
            for table in ('activity_categories', 'journal_items', 'calendars', 'calendar_events'):
                connection.exec_driver_sql(f'CREATE TABLE {table} (id TEXT, color TEXT, version INTEGER, updated_at INTEGER, source_type TEXT, calendar_id TEXT)')
            connection.exec_driver_sql("INSERT INTO activity_categories VALUES ('default', '#a3b8d1', 7, 10, NULL, NULL), ('custom', '#123456', 3, 10, NULL, NULL)")
            connection.exec_driver_sql("INSERT INTO journal_items VALUES ('journal', '#9CB7A0', 2, 10, NULL, NULL)")
            connection.exec_driver_sql("INSERT INTO calendars VALUES ('local', '#A3B8D1', 4, 10, 'local', NULL), ('google', '#A3B8D1', 5, 10, 'google', NULL)")
            connection.exec_driver_sql("INSERT INTO calendar_events VALUES ('local-event', '#D8A5AC', 6, 10, NULL, 'local'), ('external-event', '#D8A5AC', 6, 10, NULL, 'google'), ('inherited', NULL, 1, 10, NULL, 'local')")
            with Operations.context(MigrationContext.configure(connection)):
                migration.upgrade()
                first = {table: connection.exec_driver_sql(f'SELECT id, color, version, updated_at FROM {table} ORDER BY id').all()
                         for table in ('activity_categories', 'journal_items', 'calendars', 'calendar_events')}
                migration.upgrade()
                migration.downgrade()
                assert first == {table: connection.exec_driver_sql(f'SELECT id, color, version, updated_at FROM {table} ORDER BY id').all() for table in first}
            categories = {row[0]: row[1:] for row in first['activity_categories']}
            assert categories['default'][0:2] == ('#4285F4', 8)
            assert categories['default'][2] > 10
            assert categories['custom'] == ('#123456', 3, 10)
            assert first['journal_items'][0][1:3] == ('#33B679', 3)
            calendars = {row[0]: row[1:] for row in first['calendars']}
            assert calendars['local'][0:2] == ('#4285F4', 5)
            assert calendars['google'] == ('#A3B8D1', 5, 10)
            events = {row[0]: row[1:] for row in first['calendar_events']}
            assert events['local-event'][0:2] == ('#E67C73', 7)
            assert events['external-event'] == ('#D8A5AC', 6, 10)
            assert events['inherited'] == (None, 1, 10)
    finally:
        engine.dispose()
