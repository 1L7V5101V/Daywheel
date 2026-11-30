from sqlalchemy import Column, Text, Integer, ForeignKey, CheckConstraint, Index, text
from app.db.base import Base


class OfflineIntentLog(Base):
    __tablename__ = 'offline_intent_logs'
    id = Column(Text, primary_key=True)
    user_id = Column(Text, ForeignKey('users.id', ondelete='CASCADE'), nullable=False)
    intent_id = Column(Text, nullable=False)
    intent_type = Column(Text, nullable=False)
    triggered_at = Column(Integer, nullable=False)
    status = Column(Text, nullable=False)
    adjusted = Column(Integer, CheckConstraint('adjusted IN (0, 1)'), nullable=False, server_default=text('0'))
    result_json = Column(Text, nullable=False)
    processed_at = Column(Integer, nullable=False)
    __table_args__ = (
        CheckConstraint("intent_type IN ('timewheel.quick', 'timewheel.backfill', 'timewheel.mark_unrecorded', "
                        "'todo.complete', 'todo.uncomplete', 'journal.increment', 'journal.clear')"),
        CheckConstraint("status IN ('applied', 'adjusted', 'skipped', 'conflict')"),
        Index('uq_offline_intent_user_intent', 'user_id', 'intent_id', unique=True),
        Index('idx_offline_intent_user_processed', 'user_id', 'processed_at'),
    )
