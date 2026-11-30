"""Phase 03 offline intent deduplication and audit log."""
from alembic import op
import sqlalchemy as sa

revision = '0003'
down_revision = '0002'
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        'offline_intent_logs',
        sa.Column('id', sa.Text, primary_key=True),
        sa.Column('user_id', sa.Text, sa.ForeignKey('users.id', ondelete='CASCADE'), nullable=False),
        sa.Column('intent_id', sa.Text, nullable=False),
        sa.Column('intent_type', sa.Text, nullable=False),
        sa.Column('triggered_at', sa.Integer, nullable=False),
        sa.Column('status', sa.Text, nullable=False),
        sa.Column('adjusted', sa.Integer, nullable=False, server_default=sa.text('0')),
        sa.Column('result_json', sa.Text, nullable=False),
        sa.Column('processed_at', sa.Integer, nullable=False),
        sa.CheckConstraint("intent_type IN ('timewheel.quick', 'timewheel.backfill', 'timewheel.mark_unrecorded', "
                           "'todo.complete', 'todo.uncomplete', 'journal.increment', 'journal.clear')"),
        sa.CheckConstraint("status IN ('applied', 'adjusted', 'skipped', 'conflict')"),
        sa.CheckConstraint('adjusted IN (0, 1)'),
    )
    op.create_index('uq_offline_intent_user_intent', 'offline_intent_logs', ['user_id', 'intent_id'], unique=True)
    op.create_index('idx_offline_intent_user_processed', 'offline_intent_logs', ['user_id', 'processed_at'])


def downgrade():
    op.drop_index('idx_offline_intent_user_processed', table_name='offline_intent_logs')
    op.drop_index('uq_offline_intent_user_intent', table_name='offline_intent_logs')
    op.drop_table('offline_intent_logs')
