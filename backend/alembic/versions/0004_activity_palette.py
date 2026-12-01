"""Replace legacy default colors with the reference activity palette."""
import time
from alembic import op
import sqlalchemy as sa

revision = '0004'
down_revision = '0003'
branch_labels = None
depends_on = None

COLOR_MAP = {
    '#A3B8D1': '#4285F4',
    '#9CB7A0': '#33B679',
    '#B9A6CE': '#B39DDB',
    '#D8A5AC': '#E67C73',
    '#D9B58B': '#F6BF26',
    '#B6B7BA': '#A79B8E',
    '#A6BDB8': '#009688',
    '#C3B6A5': '#A79B8E',
}


def upgrade():
    connection = op.get_bind()
    now = int(time.time())
    for old, new in COLOR_MAP.items():
        for table, restriction in (
            ('activity_categories', ''),
            ('journal_items', ''),
            ('calendars', " AND source_type = 'local'"),
            ('calendar_events', " AND calendar_id IN (SELECT id FROM calendars WHERE source_type = 'local')"),
        ):
            connection.execute(sa.text(
                f'UPDATE {table} SET color = :new, version = version + 1, updated_at = :now '
                f'WHERE upper(color) = :old{restriction}'
            ), {'old': old, 'new': new, 'now': now})


def downgrade():
    # New colors may have been selected explicitly after upgrade. Keep user data.
    pass
