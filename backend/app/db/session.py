from contextlib import contextmanager
from sqlalchemy import create_engine, event
from sqlalchemy.orm import Session

def make_engine(path):
    path = path.resolve()
    path.parent.mkdir(parents=True, exist_ok=True)
    engine = create_engine("sqlite:///" + path.as_posix(),
                           connect_args={"check_same_thread": False, "timeout": 5})
    @event.listens_for(engine, "connect")
    def configure(connection, _):
        cursor = connection.cursor()
        for pragma in ("busy_timeout=5000", "journal_mode=WAL", "foreign_keys=ON", "synchronous=NORMAL"):
            cursor.execute("PRAGMA " + pragma)
        cursor.close()
    return engine

@contextmanager
def read_session(engine):
    """Read without reserving SQLite's writer lock or flushing ORM changes."""
    with Session(engine, autoflush=False, expire_on_commit=False) as session:
        yield session

@contextmanager
def immediate_transaction(engine):
    with Session(engine, expire_on_commit=False) as session:
        try:
            session.connection().exec_driver_sql("BEGIN IMMEDIATE")
            yield session
            session.commit()
        except BaseException:
            session.rollback()
            raise
