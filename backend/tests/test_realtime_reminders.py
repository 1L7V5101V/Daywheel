from datetime import datetime, timezone
from unittest.mock import Mock
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
import asyncio
import pytest
from sqlalchemy import select, func, event
from starlette.websockets import WebSocketDisconnect
from app.db.session import immediate_transaction, read_session
from app.models import User, UserSettings, ActivityRecord, JournalItem, JournalEntry, Session, PersonalAccessToken
from app.models.settings import PushSubscription, ReminderDispatchLog
from app.services.reminder_service import evaluate_and_dispatch, in_dnd
from app.services.seed_service import new_id
from app.ws.manager import ConnectionManager


def ts(value):
    return int(datetime.fromisoformat(value.replace('Z', '+00:00')).timestamp())


@pytest.mark.parametrize('invalid', ['missing', 'revoked', 'expired'])
def test_ws_rejects(logged_in, invalid):
    c = logged_in
    if invalid == 'missing':
        c.cookies.clear()
    else:
        with immediate_transaction(c.app.state.engine) as db:
            row = db.scalar(select(Session))
            if invalid == 'revoked':
                row.revoked_at = 1
            else:
                row.expires_at = 1
    with pytest.raises(WebSocketDisconnect) as error:
        with c.websocket_connect('/api/v1/ws'):
            pass
    assert error.value.code == 4401


def test_ws_heartbeat(logged_in):
    with logged_in.websocket_connect('/api/v1/ws') as ws:
        ws.send_json({'type': 'ping'})
        assert ws.receive_json() == {'type': 'pong'}


def test_concurrent_reads_and_ws_with_active_writer(logged_in):
    c = logged_in
    engine = c.app.state.engine
    token = c.post('/api/v1/tokens', json={'name': 'concurrent', 'scope': 'write'}).json()['token']
    with immediate_transaction(engine) as db:
        db.scalar(select(Session)).last_seen_at = 1
        db.scalar(select(PersonalAccessToken)).last_used_at = 1
    statements = []
    barrier = Barrier(12)

    def capture(conn, cursor, statement, parameters, context, executemany):
        statements.append(statement)

    def read(index):
        barrier.wait(timeout=10)
        for _ in range(3):
            if index % 3 == 0:
                with c.websocket_connect('/api/v1/ws') as ws:
                    ws.send_json({'type': 'ping'})
                    assert ws.receive_json() == {'type': 'pong'}
            else:
                headers = {'Authorization': 'Bearer '+token} if index % 3 == 1 else {}
                response = c.get('/api/v1/settings', headers=headers)
                assert response.status_code == 200, response.text

    # Hold the writer lock until every read and handshake has finished. Any
    # accidental BEGIN IMMEDIATE or metadata UPDATE will time out and fail.
    with immediate_transaction(engine):
        event.listen(engine, 'before_cursor_execute', capture)
        try:
            with ThreadPoolExecutor(max_workers=12) as pool:
                futures = [pool.submit(read, index) for index in range(12)]
                for future in futures:
                    future.result(timeout=30)
            evaluate_and_dispatch(engine, Mock(), now_utc=1)
        finally:
            event.remove(engine, 'before_cursor_execute', capture)
    assert not any(sql.upper().startswith(('BEGIN IMMEDIATE', 'UPDATE', 'INSERT', 'DELETE')) for sql in statements)
    with read_session(engine) as db:
        assert db.scalar(select(Session.last_seen_at)) == 1
        assert db.scalar(select(PersonalAccessToken.last_used_at)) == 1
    assert c.patch('/api/v1/settings', json={'theme': 'dark'}).status_code == 200
    assert c.post('/api/v1/todos', json={'title': 'PAT write'},
                  headers={'Authorization': 'Bearer '+token}).status_code == 201
    with read_session(engine) as db:
        assert db.scalar(select(Session.last_seen_at)) > 1
        assert db.scalar(select(PersonalAccessToken.last_used_at)) > 1


@pytest.mark.parametrize('module,path,body,reason', [
    ('timewheel', '/timewheel/records/quick', None, 'record.quick'),
    ('todo', '/todos', {'title': 'Realtime'}, 'todo.created'),
    ('journal', '/journal/entries/increment', None, 'journal.incremented'),
    ('settings', '/settings', {'theme': 'dark'}, 'settings.updated'),
])
def test_committed_broadcast(logged_in, module, path, body, reason):
    c = logged_in
    if module == 'timewheel':
        body = {'activity_type_id': c.get('/api/v1/timewheel/categories').json()['display_order'][0]['id']}
    if module == 'journal':
        item = c.post('/api/v1/journal/items', json={'name': 'Water', 'icon': 'W', 'color': '#aabbcc'}).json()
        body = {'item_id': item['id'], 'entry_date': '2026-01-01'}
    original = c.app.state.ws_manager.broadcast_from_thread
    observed = []
    def committed(user_id, message):
        with immediate_transaction(c.app.state.engine) as db:
            model = {'timewheel': ActivityRecord, 'todo': __import__('app.models', fromlist=['TodoItem']).TodoItem,
                     'journal': JournalEntry, 'settings': UserSettings}[module]
            assert db.scalar(select(func.count()).select_from(model)) >= 1
            if module == 'settings':
                assert db.scalar(select(UserSettings.theme)) == 'dark'
        observed.append(message)
        original(user_id, message)
    c.app.state.ws_manager.broadcast_from_thread = committed
    with c.websocket_connect('/api/v1/ws') as a, c.websocket_connect('/api/v1/ws') as b:
        response = (c.patch if module == 'settings' else c.post)('/api/v1'+path, json=body)
        assert response.status_code in (200, 201), response.text
        for ws in (a, b):
            event = ws.receive_json()
            assert event['module'] == module and event['reason'] == reason
            assert event['type'] == 'sync.changed' and event['timestamp'].endswith('Z')
    assert len(observed) == 1


def test_push_crud_and_pat(logged_in):
    c = logged_in
    assert c.get('/api/v1/push/vapid-public-key').json() == {'configured': False, 'public_key': None}
    c.app.state.settings.vapid_public_key = 'public'
    c.app.state.settings.vapid_private_key = 'private'
    assert c.get('/api/v1/push/vapid-public-key').json() == {'configured': True, 'public_key': 'public'}
    body = {'endpoint': 'https://push.example/sub', 'p256dh': 'key', 'auth': 'secret'}
    for key in ['first', 'updated']:
        body['p256dh'] = key
        assert c.post('/api/v1/push/subscriptions', json=body).status_code == 201
    with immediate_transaction(c.app.state.engine) as db:
        rows = db.scalars(select(PushSubscription)).all()
        assert len(rows) == 1 and rows[0].p256dh == 'updated'
    token = c.post('/api/v1/tokens', json={'name': 'push', 'scope': 'write'}).json()['token']
    headers = {'Authorization': 'Bearer '+token}
    assert c.post('/api/v1/push/subscriptions', json=body, headers=headers).status_code == 403
    assert c.delete('/api/v1/push/subscriptions', params={'endpoint': body['endpoint']}, headers=headers).status_code == 403
    assert c.get('/api/v1/push/vapid-public-key', headers=headers).status_code == 200
    for _ in range(2):
        assert c.delete('/api/v1/push/subscriptions', params={'endpoint': body['endpoint']}).status_code == 204


@pytest.fixture
def reminders(account):
    engine = account.app.state.engine
    manager = Mock()
    manager.settings = account.app.state.settings
    with immediate_transaction(engine) as db:
        uid = db.scalar(select(User.id))
    return engine, manager, uid


def configure(reminders, **changes):
    engine, _, uid = reminders
    with immediate_transaction(engine) as db:
        row = db.get(UserSettings, uid)
        for key, value in changes.items():
            setattr(row, key, value)


def record(reminders, end, deleted=False):
    engine, _, uid = reminders
    with immediate_transaction(engine) as db:
        db.add(ActivityRecord(id=new_id(), user_id=uid, is_unrecorded=1, start_at=end-60,
                             end_at=end, created_at=end, updated_at=end, deleted_at=end if deleted else None))


def evaluate(reminders, now, sender=None):
    engine, manager, _ = reminders
    evaluate_and_dispatch(engine, manager, now, sender)
    return manager.broadcast_from_thread.call_count


def test_inactivity_threshold_reset_and_dedupe(reminders):
    configure(reminders, timewheel_reminder_enabled=1)
    assert evaluate(reminders, 10000) == 0
    record(reminders, 10000)
    record(reminders, 50000, deleted=True)
    assert evaluate(reminders, 17199) == 0
    assert evaluate(reminders, 17200) == 1
    assert evaluate(reminders, 20000) == 1
    record(reminders, 20000)
    assert evaluate(reminders, 27199) == 1
    assert evaluate(reminders, 27200) == 2


@pytest.mark.parametrize('new_record', [False, True])
def test_cross_midnight_dnd_deferral(reminders, new_record):
    configure(reminders, primary_timezone='Asia/Hong_Kong', timewheel_reminder_enabled=1, dnd_enabled=1)
    record(reminders, ts('2026-11-27T15:00:00Z'))
    assert evaluate(reminders, ts('2026-11-27T17:00:00Z')) == 0
    if new_record:
        record(reminders, ts('2026-11-27T22:00:00Z'))
    assert evaluate(reminders, ts('2026-11-27T23:00:00Z')) == (0 if new_record else 1)
    assert evaluate(reminders, ts('2026-11-28T00:00:00Z')) == 1


@pytest.mark.parametrize('start,end,current,expected', [
    ('23:00', '07:00', '23:00', True), ('23:00', '07:00', '06:59', True),
    ('23:00', '07:00', '07:00', False), ('13:00', '14:00', '13:00', True),
    ('13:00', '14:00', '14:00', False), ('13:00', '14:00', '12:59', False),
])
def test_dnd_boundaries(start, end, current, expected):
    settings = UserSettings(dnd_enabled=1, dnd_start_hhmm=start, dnd_end_hhmm=end)
    assert in_dnd(settings, current) == expected


@pytest.mark.parametrize('zone,now,expected', [
    ('Asia/Hong_Kong', '2026-11-28T13:59:00Z', 0),
    ('Asia/Hong_Kong', '2026-11-28T14:00:00Z', 1),
    ('America/New_York', '2026-11-28T14:00:00Z', 0),
    ('Pacific/Kiritimati', '2026-11-28T10:00:00Z', 0),
    ('America/New_York', '2026-11-28T03:00:00Z', 1),
])
def test_journal_primary_timezone(reminders, zone, now, expected):
    configure(reminders, journal_reminder_enabled=1, primary_timezone=zone)
    assert evaluate(reminders, ts(now)) == expected
    assert evaluate(reminders, ts(now)+1) == expected
    if expected:
        with immediate_transaction(reminders[0]) as db:
            log = db.scalar(select(ReminderDispatchLog))
            from zoneinfo import ZoneInfo
            assert log.dedupe_key == datetime.fromtimestamp(ts(now), timezone.utc).astimezone(ZoneInfo(zone)).date().isoformat()


def test_journal_skip_any_entry_and_next_day(reminders):
    configure(reminders, journal_reminder_enabled=1)
    engine, _, uid = reminders
    with immediate_transaction(engine) as db:
        item = db.scalar(select(JournalItem).where(JournalItem.user_id == uid))
        if item is None:
            item = JournalItem(id=new_id(), user_id=uid, name='Water', normalized_name='water', icon='W', color='#aabbcc', created_at=1, updated_at=1)
            db.add(item)
            db.flush()
        db.add(JournalEntry(id=new_id(), user_id=uid, item_id=item.id, entry_date='2026-11-28', count=1, created_at=1, updated_at=1))
    assert evaluate(reminders, ts('2026-11-28T22:00:00Z')) == 0
    assert evaluate(reminders, ts('2026-11-29T22:00:00Z')) == 1


@pytest.mark.parametrize('status', [404, 410, 500])
def test_push_failure_cleanup(reminders, status):
    configure(reminders, journal_reminder_enabled=1)
    engine, manager, uid = reminders
    with immediate_transaction(engine) as db:
        db.add(PushSubscription(id=new_id(), user_id=uid, endpoint='https://push.example/sub', p256dh='key', auth='auth', created_at=1, updated_at=1))
    def sender(subscription, message):
        assert subscription['keys']['auth'] == 'auth'
        with immediate_transaction(engine) as db:
            assert db.scalar(select(func.count()).select_from(ReminderDispatchLog)) == 1
        exc = RuntimeError('push failed')
        exc.response = Mock(status_code=status)
        raise exc
    assert evaluate(reminders, ts('2026-11-28T22:00:00Z'), sender) == 1
    with immediate_transaction(engine) as db:
        assert db.scalar(select(func.count()).select_from(PushSubscription)) == (1 if status == 500 else 0)


def test_manager_failure_and_user_isolation():
    async def scenario():
        manager = ConnectionManager()
        good, bad, other = Mock(), Mock(), Mock()
        from unittest.mock import AsyncMock
        for ws in (good, bad, other):
            ws.accept = AsyncMock()
            ws.send_json = AsyncMock()
        bad.send_json.side_effect = RuntimeError('closed')
        await manager.connect('a', good)
        await manager.connect('a', bad)
        await manager.connect('b', other)
        await asyncio.to_thread(manager.broadcast_from_thread, 'a', {'type': 'test'})
        await asyncio.sleep(0.05)
        good.send_json.assert_awaited_once()
        other.send_json.assert_not_awaited()
        assert bad not in manager._connections['a']
    asyncio.run(scenario())


def test_failed_write_does_not_broadcast(logged_in):
    manager = logged_in.app.state.ws_manager
    manager.broadcast_from_thread = Mock()
    assert logged_in.post('/api/v1/todos', json={'title': 'Duplicate'}).status_code == 201
    manager.broadcast_from_thread.reset_mock()
    assert logged_in.post('/api/v1/todos', json={'title': 'Duplicate'}).status_code == 409
    manager.broadcast_from_thread.assert_not_called()


@pytest.mark.parametrize('configured', [False, True])
def test_optional_webpush_import(monkeypatch, configured):
    import builtins
    from app.config import Settings
    from app.services.reminder_service import default_push_sender
    original = builtins.__import__
    def missing(name, *args, **kwargs):
        if name == 'pywebpush':
            raise ImportError('optional package absent')
        return original(name, *args, **kwargs)
    monkeypatch.setattr(builtins, '__import__', missing)
    settings = Settings(vapid_public_key='public' if configured else None, vapid_private_key='private' if configured else None)
    default_push_sender({}, {}, settings)


def test_default_webpush_arguments(monkeypatch):
    import sys
    from types import SimpleNamespace
    from app.config import Settings
    from app.services.reminder_service import default_push_sender
    sender = Mock()
    monkeypatch.setitem(sys.modules, 'pywebpush', SimpleNamespace(webpush=sender))
    settings = Settings(vapid_public_key='public', vapid_private_key='private', vapid_subject='mailto:test@example.com')
    default_push_sender({'endpoint': 'https://push.example'}, {'type': 'notification.reminder'}, settings)
    assert sender.call_args.kwargs['vapid_claims'] == {'sub': 'mailto:test@example.com'}
    assert sender.call_args.kwargs['timeout'] == 10


def test_scheduler_recovers_and_stops(monkeypatch):
    from app.scheduler.runner import run_scheduler
    async def scenario():
        stop = asyncio.Event()
        calls = []
        def evaluation(*args):
            calls.append(1)
            if len(calls) == 1:
                raise RuntimeError('transient')
        monkeypatch.setattr('app.scheduler.runner.evaluate_and_dispatch', evaluation)
        task = asyncio.create_task(run_scheduler(None, None, 0.01, stop))
        for _ in range(100):
            if len(calls) >= 2:
                break
            await asyncio.sleep(0.01)
        stop.set()
        await asyncio.wait_for(task, 1)
        assert len(calls) >= 2
    asyncio.run(scenario())


def test_scheduler_disabled_lifespan(tmp_path, monkeypatch):
    from app.main import create_app
    from app.config import Settings
    from fastapi.testclient import TestClient
    runner = Mock(side_effect=AssertionError('must not start'))
    monkeypatch.setattr('app.main.run_scheduler', runner)
    with TestClient(create_app(Settings(db_path=tmp_path/'disabled.db', scheduler_enabled=False))) as c:
        assert c.get('/api/v1/health').status_code == 200
    runner.assert_not_called()


def test_disabled_reminders(reminders):
    record(reminders, 10000)
    assert evaluate(reminders, ts('2026-11-28T23:00:00Z')) == 0


def test_journal_not_affected_by_dnd(reminders):
    configure(reminders, journal_reminder_enabled=1, dnd_enabled=1, journal_reminder_time_hhmm='23:00')
    assert evaluate(reminders, ts('2026-11-28T23:00:00Z')) == 1


def test_push_endpoint_validation(logged_in):
    for endpoint in ['invalid', 'http://push.example/sub']:
        assert logged_in.post('/api/v1/push/subscriptions', json={'endpoint': endpoint, 'p256dh': 'key', 'auth': 'secret'}).status_code == 422
