import pytest
from sqlalchemy import select
from app.db.session import immediate_transaction
from app.models import PersonalAccessToken
from app.services.auth_service import digest

BASE = "/api/v1"


@pytest.mark.parametrize("scope", ["read", "write"])
def test_pat_permissions_and_storage(logged_in, scope):
    client = logged_in
    result = client.post(BASE + "/tokens", json={"name": "integration", "scope": scope, "expires_at": "2099-01-01T00:00:00Z"})
    assert result.status_code == 201
    created = result.json()
    token = created["token"]
    assert token.startswith("dw_pat_") and created["expires_at"] == "2099-01-01T00:00:00Z"
    assert "token_hash" not in created
    listed = client.get(BASE + "/tokens").json()
    assert len(listed) == 1 and "token" not in listed[0] and "token_hash" not in listed[0]
    with immediate_transaction(client.app.state.engine) as db:
        row = db.get(PersonalAccessToken, created["id"])
        assert row.token_hash == digest(token) and row.token_prefix == token[:15]
        assert token not in vars(row).values()
        assert row.last_used_at is None
    headers = {"authorization": "Bearer " + token}
    # Authorization must take precedence even while a valid browser cookie exists.
    assert client.get(BASE + "/settings", headers=headers).status_code == 200
    with immediate_transaction(client.app.state.engine) as db:
        assert db.get(PersonalAccessToken, created["id"]).last_used_at is None
    assert client.patch(BASE + "/settings", headers=headers, json={"theme": "dark"}).status_code == (200 if scope == "write" else 403)
    for method, path, body in [
        ("GET", "/auth/sessions", None), ("DELETE", "/auth/sessions/missing", None),
        ("GET", "/tokens", None), ("POST", "/tokens", {"name": "nested", "scope": "write"}),
        ("DELETE", "/tokens/missing", None), ("POST", "/auth/logout", None),
        ("POST", "/auth/password", {"old_password": "password123", "new_password": "new-password"}),
        ("POST", "/auth/totp/setup", None), ("POST", "/auth/totp/enable", {"code": "123456"}),
        ("POST", "/auth/totp/disable", {"password": "password123"}),
    ]:
        assert client.request(method, BASE + path, headers=headers, json=body).status_code == 403
    with immediate_transaction(client.app.state.engine) as db:
        assert (db.get(PersonalAccessToken, created["id"]).last_used_at is not None) == (scope == "write")
        db.get(PersonalAccessToken, created["id"]).expires_at = 0
    assert client.get(BASE + "/settings", headers=headers).status_code == 401
    with immediate_transaction(client.app.state.engine) as db:
        db.get(PersonalAccessToken, created["id"]).expires_at = None
    assert client.delete(BASE + "/tokens/" + created["id"]).status_code == 204
    assert client.get(BASE + "/settings", headers=headers).status_code == 401
    assert "token" not in client.get(BASE + "/tokens").json()[0]
    assert client.delete(BASE + "/tokens/missing").status_code == 404
    client.cookies.clear()
    assert client.get(BASE + "/settings", headers=headers).status_code == 401


@pytest.mark.parametrize("authorization", ["Bearer dw_pat_unknown", "Basic abc", "Bearer invalid"])
def test_invalid_authorization(logged_in, authorization):
    assert logged_in.get(BASE + "/settings", headers={"authorization": authorization}).status_code == 401


def test_settings(logged_in):
    client = logged_in
    before = client.get(BASE + "/settings").json()
    assert before["primary_timezone"] == "UTC"
    changes = {"primary_timezone": "Asia/Hong_Kong", "theme": "dark", "dnd_enabled": True,
               "dnd_start_hhmm": "23:30", "dnd_end_hhmm": "07:00", "journal_reminder_time_hhmm": "22:15"}
    response = client.patch(BASE + "/settings", json=changes)
    assert response.status_code == 200
    after = response.json()
    assert all(after[key] == value for key, value in changes.items())
    assert after["version"] == before["version"] + 1 and after["updated_at"].endswith("Z")
    assert client.get(BASE + "/settings").json() == after
    assert client.patch(BASE + "/settings", json={}).json() == after


@pytest.mark.parametrize("body", [
    {"primary_timezone": "Mars/Olympus"}, {"primary_timezone": "../UTC"},
    {"dnd_start_hhmm": "24:00"}, {"dnd_end_hhmm": "7:00"},
    {"journal_reminder_time_hhmm": "12:60"}, {"theme": None},
    {"timewheel_reminder_interval_min": 0}, {"unknown": True},
])
def test_settings_validation(logged_in, body):
    assert logged_in.patch(BASE + "/settings", json=body).status_code == 422


@pytest.mark.parametrize("expires_at", ["2000-01-01T00:00:00Z", "2099-01-01T00:00:00"])
def test_token_expiration_validation(logged_in, expires_at):
    assert logged_in.post(BASE + "/tokens", json={"name": "bad", "scope": "read", "expires_at": expires_at}).status_code == 422
