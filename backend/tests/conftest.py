from pathlib import Path
from uuid import uuid4
import shutil
import pytest
from fastapi.testclient import TestClient
from app.config import Settings
from app.main import create_app
from alembic import command
from alembic.config import Config
from app.db.session import make_engine


@pytest.fixture
def config(tmp_path):
    settings = Settings(db_path=tmp_path / "schema.db", cookie_secure=False, admin_username=None, admin_password=None)
    engine = make_engine(settings.db_path)
    migration = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
    migration.attributes["engine"] = engine
    try:
        command.upgrade(migration, "head")
        yield settings
    finally:
        engine.dispose()


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.delenv("DAYWHEEL_ADMIN_USERNAME", raising=False)
    monkeypatch.delenv("DAYWHEEL_ADMIN_PASSWORD", raising=False)
    app = create_app(Settings(db_path=tmp_path / "test.db", cookie_secure=False))
    with TestClient(app) as client:
        yield client


@pytest.fixture
def account(client):
    assert client.post("/api/v1/auth/setup", json={"username": "admin", "password": "password123"}).status_code == 201
    return client


@pytest.fixture
def logged_in(account):
    assert account.post("/api/v1/auth/login", json={"username": "admin", "password": "password123"}).status_code == 200
    return account

@pytest.fixture
def tmp_path():
    # Avoid Windows restricted-token ACLs applied by pytest's mode=0o700 directories.
    path = Path(".test-data") / str(uuid4())
    path.mkdir(parents=True)
    try:
        yield path.resolve()
    finally:
        shutil.rmtree(path)

