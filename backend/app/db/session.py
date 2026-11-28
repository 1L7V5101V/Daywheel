from contextlib import contextmanager
from sqlalchemy import create_engine, event
from sqlalchemy.orm import Session

def make_engine(path):
    path = path.resolve()
    path.parent.mkdir(parents=True, exist_ok=True)
    engine = create_engine("sqlite:///" + path.as_posix(), connect_args={"check_same_thread": False})
    @event.listens_for(engine, "connect")
    def configure(connection, _):
        cursor = connection.cursor()
        for pragma in ("journal_mode=WAL", "foreign_keys=ON", "busy_timeout=5000", "synchronous=NORMAL"):
            cursor.execute("PRAGMA " + pragma)
        cursor.close()
    return engine

@contextmanager
def immediate_transaction(engine):
    with Session(engine, expire_on_commit=False) as session:
        session.connection().exec_driver_sql("BEGIN IMMEDIATE")
        try:
            yield session
            session.commit()
        except BaseException:
            session.rollback()
            raise
