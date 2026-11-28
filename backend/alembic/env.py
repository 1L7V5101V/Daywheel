from alembic import context
from app.config import Settings
from app.db.session import make_engine
from app.db.base import Base
import app.models  # noqa: F401

def run():
    engine = context.config.attributes.get("engine")
    owned = engine is None
    if owned:
        engine = make_engine(Settings().db_path)
    try:
        with engine.connect() as connection:
            context.configure(connection=connection, target_metadata=Base.metadata, render_as_batch=True)
            with context.begin_transaction():
                context.run_migrations()
    finally:
        if owned:
            engine.dispose()
run()
