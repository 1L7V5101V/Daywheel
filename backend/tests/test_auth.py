import pyotp
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select, func
from app.config import Settings
from app.main import create_app
from app.db.session import immediate_transaction
from app.models import User, Session, ActivityCategory, ActivityType, JournalItem, UserSettings
from app.services.auth_service import COOKIE_NAME, digest, now_seconds, verify_password

BASE = "/api/v1"
CREDENTIALS = {"username": "admin", "password": "password123"}
EXPECTED_ACTIVITY_TYPES = 18


def test_health_and_setup(client):
    assert client.get(BASE + "/health").json() == {"status": "ok"}
    assert client.get(BASE + "/auth/status").json() == {"initialized": False, "user": None}
    result = client.post(BASE + "/auth/setup", json={**CREDENTIALS, "primary_timezone": "Asia/Hong_Kong"})
    assert result.status_code == 201
    assert result.json()["created_at"].endswith("Z")
    assert "password_hash" not in result.json() and "totp_secret" not in result.json()
    assert client.post(BASE + "/auth/setup", json=CREDENTIALS).status_code == 403
    with immediate_transaction(client.app.state.engine) as db:
        for model, count in [(User, 1), (UserSettings, 1), (ActivityCategory, 6), (ActivityType, EXPECTED_ACTIVITY_TYPES), (JournalItem, 8)]:
            assert db.scalar(select(func.count()).select_from(model)) == count
        user = db.scalar(select(User))
        assert user.password_hash.startswith("$argon2id$")
        assert verify_password(user.password_hash, CREDENTIALS["password"])


def test_environment_initialization(tmp_path, monkeypatch):
    monkeypatch.setenv("DAYWHEEL_DB_PATH", str(tmp_path / "environment.db"))
    monkeypatch.setenv("DAYWHEEL_ADMIN_USERNAME", "environment")
    monkeypatch.setenv("DAYWHEEL_ADMIN_PASSWORD", "environment-password")
    monkeypatch.setenv("DAYWHEEL_COOKIE_SECURE", "false")
    for _ in range(2):
        with TestClient(create_app()) as client:
            assert client.get(BASE + "/auth/status").json()["initialized"]
            assert client.post(BASE + "/auth/login", json={"username": "environment", "password": "environment-password"}).status_code == 200
            with immediate_transaction(client.app.state.engine) as db:
                assert db.scalar(select(func.count()).select_from(ActivityType)) == EXPECTED_ACTIVITY_TYPES


@pytest.mark.parametrize("remember", [False, True])
def test_login_cookie_logout(account, remember):
    result = account.post(BASE + "/auth/login", json={**CREDENTIALS, "remember_me": remember})
    assert result.status_code == 200
    cookie = result.headers["set-cookie"]
    assert "HttpOnly" in cookie and "SameSite=lax" in cookie
    assert ("Max-Age=7776000" in cookie) == remember
    assert account.get(BASE + "/auth/status").json()["user"]["username"] == "admin"
    with immediate_transaction(account.app.state.engine) as db:
        row = db.scalar(select(Session))
        assert row.expires_at - row.created_at == (90 if remember else 1) * 86400
        assert row.token_hash == digest(account.cookies.get(COOKIE_NAME))
        row.last_seen_at = 1
    assert account.get(BASE + "/settings").status_code == 200
    with immediate_transaction(account.app.state.engine) as db:
        assert db.scalar(select(Session)).last_seen_at == 1
    assert account.patch(BASE + "/settings", json={"theme": "dark"}).status_code == 200
    with immediate_transaction(account.app.state.engine) as db:
        assert db.scalar(select(Session)).last_seen_at > 1
    assert account.post(BASE + "/auth/logout").status_code == 204
    assert account.get(BASE + "/settings").status_code == 401


def test_lockout_and_recovery(account):
    for _ in range(5):
        assert account.post(BASE + "/auth/login", json={**CREDENTIALS, "password": "wrong"}).status_code == 401
    assert account.post(BASE + "/auth/login", json=CREDENTIALS).status_code == 423
    with immediate_transaction(account.app.state.engine) as db:
        user = db.scalar(select(User))
        assert user.failed_login_count == 5
        user.locked_until = now_seconds() - 1
    assert account.post(BASE + "/auth/login", json=CREDENTIALS).status_code == 200
    with immediate_transaction(account.app.state.engine) as db:
        assert db.scalar(select(User)).failed_login_count == 0
    assert account.post(BASE + "/auth/login", json={"username": "missing", "password": "wrong"}).status_code == 401


def test_totp_lifecycle(logged_in):
    client = logged_in
    setup = client.post(BASE + "/auth/totp/setup").json()
    totp = pyotp.TOTP(setup["secret"])
    assert setup["otpauth_uri"].startswith("otpauth://totp/")
    assert client.post(BASE + "/auth/totp/enable", json={"code": "bad"}).status_code == 422
    assert client.post(BASE + "/auth/totp/enable", json={"code": totp.now()}).status_code == 204
    assert client.post(BASE + "/auth/totp/setup").status_code == 409
    client.post(BASE + "/auth/logout")
    result = client.post(BASE + "/auth/login", json={**CREDENTIALS, "remember_me": True})
    assert result.json()["totp_required"] is True
    assert COOKIE_NAME not in client.cookies
    assert client.get(BASE + "/settings").status_code == 401
    challenge = result.json()["totp_challenge_token"]
    wrong = f"{(int(totp.now()) + 123456) % 1000000:06d}"
    assert client.post(BASE + "/auth/login/totp", json={"totp_challenge_token": challenge, "code": wrong}).status_code == 401
    payload = {"totp_challenge_token": challenge, "code": totp.now()}
    response = client.post(BASE + "/auth/login/totp", json=payload)
    assert response.status_code == 200 and "Max-Age=7776000" in response.headers["set-cookie"]
    assert client.post(BASE + "/auth/login/totp", json=payload).status_code == 401
    assert client.post(BASE + "/auth/totp/disable", json={"password": "wrong"}).status_code == 401
    assert client.post(BASE + "/auth/totp/disable", json={"code": totp.now()}).status_code == 204
    assert client.post(BASE + "/auth/login", json=CREDENTIALS).json()["totp_required"] is False


def test_expired_totp_challenge(logged_in):
    client = logged_in
    secret = client.post(BASE + "/auth/totp/setup").json()["secret"]
    client.post(BASE + "/auth/totp/enable", json={"code": pyotp.TOTP(secret).now()})
    challenge = client.post(BASE + "/auth/login", json=CREDENTIALS).json()["totp_challenge_token"]
    client.app.state.challenges[digest(challenge)][1] = 0
    assert client.post(BASE + "/auth/login/totp", json={"totp_challenge_token": challenge, "code": pyotp.TOTP(secret).now()}).status_code == 401


def test_totp_failures_survive_new_challenges(logged_in):
    client = logged_in
    secret = client.post(BASE + "/auth/totp/setup").json()["secret"]
    totp = pyotp.TOTP(secret)
    client.post(BASE + "/auth/totp/enable", json={"code": totp.now()})
    wrong = next(f"{i:06d}" for i in range(100) if not totp.verify(f"{i:06d}", valid_window=1))
    client.post(BASE + "/auth/logout")
    for _ in range(5):
        challenge = client.post(BASE + "/auth/login", json=CREDENTIALS).json()["totp_challenge_token"]
        assert client.post(BASE + "/auth/login/totp", json={"totp_challenge_token": challenge, "code": wrong}).status_code == 401
    assert client.post(BASE + "/auth/login", json=CREDENTIALS).status_code == 423


def test_sessions_password_and_expiry(logged_in):
    client = logged_in
    first_cookie = client.cookies.get(COOKIE_NAME)
    first = client.get(BASE + "/auth/sessions").json()[0]
    client.post(BASE + "/auth/login", json=CREDENTIALS, headers={"user-agent": "second device"})
    sessions = client.get(BASE + "/auth/sessions").json()
    assert len(sessions) == 2 and sum(row["is_current"] for row in sessions) == 1
    assert all("token_hash" not in row and row["expires_at"].endswith("Z") for row in sessions)
    assert client.delete(BASE + "/auth/sessions/missing").status_code == 404
    assert client.delete(BASE + "/auth/sessions/" + first["id"]).status_code == 204
    assert client.get(BASE + "/settings", headers={"cookie": f"{COOKIE_NAME}={first_cookie}"}).status_code == 401
    assert client.post(BASE + "/auth/password", json={"old_password": "wrong", "new_password": "new-password"}).status_code == 401
    assert client.post(BASE + "/auth/password", json={"old_password": "password123", "new_password": "new-password"}).status_code == 204
    assert client.post(BASE + "/auth/login", json=CREDENTIALS).status_code == 401
    assert client.post(BASE + "/auth/login", json={**CREDENTIALS, "password": "new-password"}).status_code == 200
    with immediate_transaction(client.app.state.engine) as db:
        for row in db.scalars(select(Session)):
            row.expires_at = 0
    assert client.get(BASE + "/settings").status_code == 401
