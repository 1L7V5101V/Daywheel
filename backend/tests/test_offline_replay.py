"""Offline replay protocol, historical ranges, transaction isolation and auth."""
import sqlite3
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
from unittest.mock import Mock
import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import select, inspect, create_engine, event
from app.api.serialization import timestamp
from app.db.base import Base
from app.db.session import immediate_transaction, read_session, make_engine
from app.models import OfflineIntentLog, ActivityRecord, TodoItem, JournalEntry, User, UserSettings
from app.services.todo_service import TodoService
from app.services.timewheel_service import TimewheelService

BASE = '/api/v1'
REPLAY = BASE + '/sync/replay'
T = 1795867200  # 2026-11-28 12:00 UTC
DAY = '2026-11-28'


@pytest.fixture
def offline(logged_in, monkeypatch):
    for module in ('offline_replay_service', 'timewheel_service', 'todo_service', 'journal_service'):
        monkeypatch.setattr(f'app.services.{module}.now_seconds', lambda: T)
    return logged_in


def intent(id, kind, at=T-100, seq=0, preview=None, **payload):
    result = dict(intent_id=id, client_seq=seq, intent_type=kind, triggered_at=at, payload=payload)
    if preview is not None:
        result['preview'] = preview
    return result


def replay(c, *intents, headers=None):
    response = c.post(REPLAY, json={'intents': list(intents)}, headers=headers)
    assert response.status_code == 200, response.text
    return response.json()


def types(c):
    return [row['id'] for row in c.get(BASE + '/timewheel/categories').json()['display_order']][:2]


def record(c, activity, start, end, note=''):
    response = c.post(BASE + '/timewheel/records', json=dict(activity_type_id=activity,
        is_unrecorded=activity is None, start_at=timestamp(start), end_at=timestamp(end), note=note))
    assert response.status_code == 201, response.text
    return response.json()


def records(c):
    with read_session(c.app.state.engine) as db:
        rows = db.scalars(select(ActivityRecord).where(ActivityRecord.deleted_at.is_(None))
                          .order_by(ActivityRecord.start_at)).all()
        assert all(left.end_at <= right.start_at for left, right in zip(rows, rows[1:]))
        return [(r.start_at, r.end_at, r.activity_type_id, bool(r.is_placeholder)) for r in rows]


def todo(c, title='Task'):
    response = c.post(BASE + '/todos', json={'title': title})
    assert response.status_code == 201, response.text
    return response.json()['id']


def journal(c):
    response = c.post(BASE + '/journal/items', json={'name': 'Replay water', 'icon': 'W', 'color': '#aabbcc'})
    assert response.status_code == 201, response.text
    return response.json()['id']


def logs(c):
    with read_session(c.app.state.engine) as db:
        return db.scalars(select(OfflineIntentLog).order_by(OfflineIntentLog.triggered_at, OfflineIntentLog.intent_id)).all()


@pytest.mark.parametrize('auth', ['cookie', 'write_pat'])
def test_all_seven_types_end_to_end(offline, auth):
    c = offline
    a, b = types(c)
    task, item = todo(c), journal(c)
    record(c, a, T-1000, T-900)
    headers = None
    if auth == 'write_pat':
        token = c.post(BASE + '/tokens', json={'name': 'Offline', 'scope': 'write'}).json()['token']
        headers = {'Authorization': 'Bearer ' + token}
        c.cookies.clear()
    batch = [
        intent('quick', 'timewheel.quick', T-800, activity_type_id=b,
               preview={'start_at': T-900, 'end_at': timestamp(T-800)}),
        intent('backfill', 'timewheel.backfill', T-700, end_at=timestamp(T-750), activity_type_id=b, note='offline'),
        intent('unrecorded', 'timewheel.mark_unrecorded', T-600, preview={'start_at': T-750, 'end_at': T-600}),
        intent('complete', 'todo.complete', T-500, todo_id=task),
        intent('uncomplete', 'todo.uncomplete', T-400, todo_id=task),
        intent('increment', 'journal.increment', T-300, item_id=item, entry_date=DAY),
        intent('clear', 'journal.clear', T-200, item_id=item, entry_date=DAY),
    ]
    data = replay(c, *reversed(batch), headers=headers)
    assert [r['intent_id'] for r in data['results']] == [i['intent_id'] for i in batch]
    assert [r['status'] for r in data['results']] == ['applied'] * 7
    assert data['synced_count'] == 7 and data['adjusted_count'] == 0
    assert data['affected_modules'] == ['journal', 'timewheel', 'todo']
    assert data['results'][1]['record']['note'] == 'offline'
    assert data['results'][3]['todo']['completed_at'] == timestamp(T)
    assert data['results'][4]['todo']['completed_at'] is None
    assert data['results'][5]['journal_entry']['count'] == 1
    assert data['results'][6]['journal_entry']['count'] == 0
    assert records(c) == [(T-1000, T-900, a, False), (T-900, T-750, b, False), (T-750, T-600, None, False)]
    cached = replay(c, *batch, headers=headers)
    assert cached['results'] == data['results'] and cached['affected_modules'] == []
    assert len(logs(c)) == 7


def test_auth_read_pat_and_missing_cookie(offline):
    c = offline
    token = c.post(BASE + '/tokens', json={'name': 'Read', 'scope': 'read'}).json()['token']
    c.cookies.clear()
    assert c.post(REPLAY, json={'intents': []}).status_code == 401
    assert c.post(REPLAY, json={'intents': []}, headers={'Authorization': 'Bearer ' + token}).status_code == 403
    assert logs(c) == []


def test_sorting_uses_timestamp_then_sequence_then_id(offline):
    c = offline
    item = journal(c)
    batch = [intent(id, 'journal.increment', at, seq=seq, item_id=item, entry_date=DAY)
             for id, at, seq in [('z', T-1, 0), ('c', T-2, 2), ('b', T-2, 1), ('a', T-2, 1)]]
    batch[0]['triggered_at'] = timestamp(T-1)
    data = replay(c, *batch)
    assert [r['intent_id'] for r in data['results']] == ['a', 'b', 'c', 'z']
    assert [r['journal_entry']['count'] for r in data['results']] == [1, 2, 3, 4]


def test_idempotency_within_batch_and_across_retries(offline):
    c = offline
    item = journal(c)
    inc = intent('once', 'journal.increment', item_id=item, entry_date=DAY)
    data = replay(c, inc, inc)
    assert data['results'][0] == data['results'][1]
    assert data['synced_count'] == 1 and data['adjusted_count'] == 0
    assert data['results'][0]['journal_entry']['count'] == 1
    before = logs(c)[0]
    # Identity is user + intent_id, even if a retry supplies a different payload.
    retry = replay(c, dict(inc, triggered_at=T+1000, payload={'item_id': 'missing'}))
    assert retry['results'] == data['results'][:1] and retry['affected_modules'] == []
    after = logs(c)[0]
    assert before.id == after.id and before.result_json == after.result_json
    with read_session(c.app.state.engine) as db:
        assert db.scalar(select(JournalEntry.count).where(JournalEntry.item_id == item)) == 1
        assert db.scalar(select(JournalEntry.version).where(JournalEntry.item_id == item)) == 1


def test_concurrent_retry_only_increments_once(offline):
    c = offline
    item = journal(c)
    inc = intent('concurrent', 'journal.increment', item_id=item, entry_date=DAY)
    with ThreadPoolExecutor(max_workers=2) as pool:
        data = list(pool.map(lambda _: replay(c, inc), range(2)))
    assert data[0]['results'] == data[1]['results']
    assert sorted(len(d['affected_modules']) for d in data) == [0, 1]
    assert len(logs(c)) == 1


@pytest.mark.parametrize('delta', [59, 60, 120])
@pytest.mark.parametrize('same_type', [False, True])
def test_first_quick_placeholder_then_historical_quick(offline, delta, same_type):
    c = offline
    a, b = types(c)
    target = a if same_type else b
    first, second = T-300, T-300+delta
    data = replay(c,
        intent('second', 'timewheel.quick', second, activity_type_id=target),
        intent('first', 'timewheel.quick', first, activity_type_id=a,
               preview={'start_at': first, 'end_at': first+60}))
    assert data['results'][0]['record']['is_placeholder']
    with read_session(c.app.state.engine) as db:
        assert db.scalar(select(UserSettings.first_record_start_at)) == first
        assert all(r.created_at == r.updated_at == T for r in db.scalars(select(ActivityRecord)))
    if delta <= 60:
        assert data['results'][1]['code'] == 'TIMEWHEEL_OCCUPIED'
        assert records(c) == [(first, first+60, a, True)]
    elif same_type:
        assert records(c) == [(first, second, a, False)]
        assert data['results'][1]['record']['id'] == data['results'][0]['record']['id']
    else:
        assert records(c) == [(first, first+60, a, True), (first+60, second, b, False)]


@pytest.mark.parametrize('other_range,occupied', [((-850, -700), True), ((-850, -750), False), ((-750, -650), True)])
def test_other_device_quick_reanchors_without_overlap(offline, other_range, occupied):
    c = offline
    a, b = types(c)
    record(c, a, T-1000, T-900)
    record(c, b, T+other_range[0], T+other_range[1])
    data = replay(c, intent('quick', 'timewheel.quick', T-700, activity_type_id=a,
                            preview={'start_at': T-900, 'end_at': T-700}))
    result = data['results'][0]
    assert result['adjusted']
    if occupied:
        assert result['code'] == 'TIMEWHEEL_OCCUPIED' and result['record'] is None
        assert data['affected_modules'] == []
    else:
        assert result['record']['start_at'] == timestamp(T-750)
        assert data['affected_modules'] == ['timewheel']
    records(c)


@pytest.mark.parametrize('kind', ['timewheel.quick', 'timewheel.backfill'])
@pytest.mark.parametrize('placeholder', [False, True])
def test_occupied_historical_times_leave_records_unchanged(offline, kind, placeholder):
    c = offline
    a, _ = types(c)
    if placeholder:
        replay(c, intent('first', 'timewheel.quick', T-150, activity_type_id=a))
    else:
        record(c, a, T-200, T-50)
    before = records(c)
    payload = dict(activity_type_id=a)
    if kind.endswith('backfill'):
        payload['end_at'] = T-100
    data = replay(c, intent('occupied', kind, T-100, **payload))
    assert data['results'][0]['code'] == 'TIMEWHEEL_OCCUPIED'
    assert data['affected_modules'] == [] and records(c) == before


def test_first_placeholder_preview_difference_and_timezone_timestamp(offline):
    c = offline
    a, _ = types(c)
    # This offset string and the epoch preview denote the same UTC instant.
    data = replay(c, intent('first', 'timewheel.quick', '2026-11-28T19:55:00+08:00',
                            activity_type_id=a, preview={'start_at': T-300, 'end_at': T-290}))
    assert data['results'][0]['adjusted']
    assert data['results'][0]['record']['start_at'] == timestamp(T-300)
    assert logs(c)[0].triggered_at == T-300


def test_records_strictly_after_quick_do_not_shift_the_historical_anchor(offline):
    c = offline
    a, b = types(c)
    record(c, a, T-900, T-800)
    record(c, a, T-600, T-500)
    data = replay(c, intent('past', 'timewheel.quick', T-700, activity_type_id=b,
                            preview={'start_at': T-800, 'end_at': T-700}))
    assert not data['results'][0]['adjusted']
    assert records(c) == [(T-900, T-800, a, False), (T-800, T-700, b, False), (T-600, T-500, a, False)]


def test_future_record_does_not_prevent_historical_gap_and_merges_both_sides(offline):
    c = offline
    a, _ = types(c)
    left = record(c, a, T-900, T-800, 'left')
    right = record(c, a, T-700, T-600, 'right')
    data = replay(c, intent('fill', 'timewheel.backfill', T-650, end_at=T-700, activity_type_id=a,
                            note='middle', preview={'start_at': T-800, 'end_at': T-700}))
    result = data['results'][0]
    assert not result['adjusted']
    assert result['record']['id'] == left['id'] and result['record']['note'] == 'left\nmiddle\nright'
    assert records(c) == [(T-900, T-600, a, False)]
    with read_session(c.app.state.engine) as db:
        assert db.get(ActivityRecord, right['id']).deleted_at == T
        assert db.get(ActivityRecord, left['id']).updated_at >= db.get(ActivityRecord, left['id']).created_at


@pytest.mark.parametrize('kind', ['timewheel.backfill', 'timewheel.mark_unrecorded'])
def test_requires_first_record(offline, kind):
    c = offline
    payload = {'end_at': T-100, 'is_unrecorded': True} if kind.endswith('backfill') else {}
    data = replay(c, intent('no-anchor', kind, **payload))
    assert data['results'][0]['code'] == 'FIRST_RECORD_NOT_STARTED'
    assert data['synced_count'] == 0 and data['adjusted_count'] == 1 and data['affected_modules'] == []


def test_backfill_adjusted_by_device_and_trigger_time(offline):
    c = offline
    a, b = types(c)
    record(c, a, T-1000, T-900)
    record(c, b, T-850, T-800)
    data = replay(c, intent('backfill', 'timewheel.backfill', T-600, end_at=T+100, is_unrecorded=True,
                            preview={'start_at': T-900, 'end_at': T-500}))
    result = data['results'][0]
    assert result['adjusted'] and result['record']['start_at'] == timestamp(T-800)
    assert result['record']['end_at'] == timestamp(T-600)
    records(c)


@pytest.mark.parametrize('preview', [{'start_at': T-300}, {'end_at': T-150}, {'start_at': T-280, 'end_at': T-200}])
def test_mark_unrecorded_only_fills_to_trigger(offline, preview):
    c = offline
    a, _ = types(c)
    record(c, a, T-400, T-300)
    record(c, a, T-280, T-260)
    record(c, a, T-100, T-50)
    data = replay(c, intent('mark', 'timewheel.mark_unrecorded', T-200, preview=preview))
    assert data['results'][0]['adjusted'] == (preview != {'start_at': T-300})
    assert records(c) == [(T-400, T-300, a, False), (T-300, T-280, None, False),
                          (T-280, T-260, a, False), (T-260, T-200, None, False), (T-100, T-50, a, False)]
    empty = replay(c, intent('empty', 'timewheel.mark_unrecorded', T-200))
    assert empty['results'][0]['adjusted'] and empty['results'][0]['records'] == []
    assert empty['affected_modules'] == []


def test_historical_mark_is_allowed_even_with_later_placeholder(offline):
    c = offline
    a, _ = types(c)
    replay(c, intent('first', 'timewheel.quick', T-100, activity_type_id=a))
    assert replay(c, intent('mark', 'timewheel.mark_unrecorded', T-80))['results'][0]['adjusted']
    assert records(c) == [(T-100, T-40, a, True)]


def test_todo_deleted_duplicate_and_already_target_do_not_abort_batch(offline):
    c = offline
    deleted, completed, good = todo(c, 'Deleted'), todo(c, 'Same'), todo(c, 'Good')
    assert c.delete(BASE + '/todos/' + deleted).status_code == 204
    assert c.post(BASE + '/todos/' + completed + '/complete').status_code == 200
    active = todo(c, 'Same')
    data = replay(c,
        intent('a-good', 'todo.complete', todo_id=good),
        intent('b-deleted', 'todo.complete', todo_id=deleted),
        intent('c-deleted', 'todo.uncomplete', todo_id=deleted),
        intent('d-complete', 'todo.complete', todo_id=completed),
        intent('e-duplicate', 'todo.uncomplete', todo_id=completed),
        intent('f-active', 'todo.uncomplete', todo_id=active),
        intent('g-good', 'todo.uncomplete', todo_id=good))
    assert [r['status'] for r in data['results']] == ['applied', 'conflict', 'conflict', 'adjusted', 'conflict', 'adjusted', 'applied']
    assert data['results'][4]['code'] == 'TODO_DUPLICATE_TITLE'
    assert data['synced_count'] == 4 and data['adjusted_count'] == 5
    assert len(logs(c)) == 7
    with read_session(c.app.state.engine) as db:
        assert db.get(TodoItem, good).version == 3
        assert db.get(TodoItem, completed).completed_at is not None
    noop = replay(c, intent('already', 'todo.uncomplete', todo_id=good))
    assert noop['affected_modules'] == [] and noop['results'][0]['adjusted']


def test_failed_flush_translated_to_http_exception_rolls_back_only_savepoint(offline, monkeypatch):
    c = offline
    completed = todo(c, 'Duplicate')
    c.post(BASE + '/todos/' + completed + '/complete')
    todo(c, 'Duplicate')
    good = todo(c, 'Survives')
    # Exercise the partial unique index violation rather than the preflight check.
    monkeypatch.setattr(TodoService, 'check_title', lambda *args: None)
    data = replay(c, intent('a', 'todo.complete', todo_id=good),
                  intent('b', 'todo.uncomplete', todo_id=completed),
                  intent('c', 'todo.uncomplete', todo_id=good))
    assert [r['status'] for r in data['results']] == ['applied', 'conflict', 'applied']
    assert data['results'][1]['code'] == 'TODO_DUPLICATE_TITLE'
    with read_session(c.app.state.engine) as db:
        assert db.get(TodoItem, completed).completed_at is not None
        assert db.get(TodoItem, completed).version == 2
        assert db.get(TodoItem, good).version == 3
    assert len(logs(c)) == 3


@pytest.mark.parametrize('action', ['increment', 'clear'])
def test_journal_archived_missing_and_future_date_conflicts(offline, action):
    c = offline
    item = journal(c)
    c.post(BASE + '/journal/entries/increment', json={'item_id': item, 'entry_date': DAY})
    c.post(BASE + '/journal/items/' + item + '/archive')
    active = c.get(BASE + '/journal/items').json()[0]['id']
    data = replay(c,
        intent('a', 'journal.' + action, item_id=item, entry_date=DAY),
        intent('b', 'journal.' + action, item_id=active, entry_date='2026-11-29'),
        intent('c', 'journal.' + action, item_id='missing', entry_date=DAY),
        intent('d', 'journal.increment', item_id=active, entry_date=DAY))
    assert [r['code'] for r in data['results']] == ['JOURNAL_ITEM_ARCHIVED', 'FUTURE_DATE_NOT_ALLOWED', 'NOT_FOUND', None]
    assert data['synced_count'] == 1 and data['adjusted_count'] == 3
    with read_session(c.app.state.engine) as db:
        assert db.scalar(select(JournalEntry.count).where(JournalEntry.item_id == item)) == 1


def test_journal_cap_clear_noop_and_primary_timezone(offline):
    c = offline
    item = journal(c)
    c.patch(BASE + '/settings', json={'primary_timezone': 'Pacific/Kiritimati'})
    # UTC+14 is already Nov 29 at T. A valid local date is retained during replay.
    data = replay(c, *[intent(str(i), 'journal.increment', seq=i, item_id=item, entry_date='2026-11-29') for i in range(100)])
    assert data['results'][-1]['journal_entry']['count'] == 99
    assert data['synced_count'] == 100
    first = replay(c, intent('clear', 'journal.clear', item_id=item, entry_date='2026-11-29'))
    assert first['affected_modules'] == ['journal']
    noop = replay(c, intent('clear-again', 'journal.clear', item_id=item, entry_date='2026-11-29'))
    assert noop['affected_modules'] == []


@pytest.mark.parametrize('ahead', [1, 60, 61])
def test_clock_skew_is_per_intent_and_conflicts_are_cached(offline, ahead):
    c = offline
    a, _ = types(c)
    task = todo(c)
    bad = intent('clock', 'timewheel.quick', T+ahead, activity_type_id=a)
    data = replay(c, bad, intent('good', 'todo.complete', todo_id=task))
    result = data['results'][1]
    assert result['adjusted'] and data['adjusted_count'] == 1
    assert result['status'] == ('conflict' if ahead > 60 else 'adjusted')
    if ahead > 60:
        assert result['code'] == 'FUTURE_TIMESTAMP' and records(c) == []
    else:
        assert result['record']['start_at'] == timestamp(T)
        assert result['record']['end_at'] == timestamp(T+60)
    retry = replay(c, bad)
    assert retry['results'] == [result] and retry['affected_modules'] == []
    assert len(logs(c)) == 2


@pytest.mark.parametrize('kind,payload', [
    ('timewheel.quick', {}), ('timewheel.quick', {'activity_type_id': 'missing'}),
    ('timewheel.backfill', {'end_at': 'bad'}), ('timewheel.mark_unrecorded', {'extra': 1}),
    ('todo.complete', {}), ('todo.uncomplete', {'todo_id': 123}),
    ('journal.increment', {'item_id': 'x', 'entry_date': '2026-02-30'}),
    ('journal.clear', {'item_id': 'x'}),
])
def test_invalid_payloads_do_not_abort_valid_intents(offline, kind, payload):
    c = offline
    task = todo(c)
    data = replay(c, intent('a', 'todo.complete', todo_id=task), intent('b', kind, **payload),
                  intent('c', 'todo.uncomplete', todo_id=task))
    assert [r['status'] for r in data['results']] == ['applied', 'conflict', 'applied']
    assert data['affected_modules'] == ['todo']
    assert len(logs(c)) == 3


@pytest.mark.parametrize('patch', [
    {'intent_id': ''}, {'intent_id': 'x'*129}, {'client_seq': -1}, {'intent_type': 'delete'},
    {'triggered_at': '2026-11-28T12:00:00'}, {'triggered_at': T+0.5}, {'triggered_at': True},
    {'triggered_at': '2026-11-28T12:00:00.500Z'}, {'triggered_at': 10**30},
    {'preview': {'start_at': 'invalid'}}, {'payload': []},
])
def test_envelope_validation(offline, patch):
    response = offline.post(REPLAY, json={'intents': [dict(intent('x', 'todo.complete'), **patch)]})
    assert response.status_code == 422, response.text
    assert logs(offline) == []


def test_empty_batch_and_limit(offline):
    assert replay(offline) == dict(synced_count=0, adjusted_count=0, affected_modules=[], results=[])
    batch = [intent('same', 'todo.complete')]*500
    data = replay(offline, *batch)
    assert len(data['results']) == 500 and len(logs(offline)) == 1
    assert offline.post(REPLAY, json={'intents': batch + batch[:1]}).status_code == 422


def test_broadcasts_once_per_written_module_after_commit(offline, monkeypatch):
    c = offline
    a, _ = types(c)
    task, item = todo(c), journal(c)
    original = c.app.state.ws_manager.broadcast_from_thread
    observed, statements = [], []

    def committed(user_id, message):
        # A new writer can acquire the lock, and sees logs and business writes.
        with immediate_transaction(c.app.state.engine) as db:
            assert len(list(db.scalars(select(OfflineIntentLog)))) == 4
            assert db.get(TodoItem, task).completed_at is not None
            assert db.scalar(select(JournalEntry.count).where(JournalEntry.item_id == item)) == 2
        observed.append(message)
        original(user_id, message)

    monkeypatch.setattr(c.app.state.ws_manager, 'broadcast_from_thread', committed)

    def capture(conn, cursor, statement, parameters, context, executemany):
        statements.append(statement)

    event.listen(c.app.state.engine, 'before_cursor_execute', capture)
    batch = [intent('a', 'timewheel.quick', activity_type_id=a), intent('b', 'todo.complete', todo_id=task),
             intent('c', 'journal.increment', item_id=item, entry_date=DAY),
             intent('d', 'journal.increment', item_id=item, entry_date=DAY)]
    try:
        with c.websocket_connect(BASE + '/ws') as ws:
            data = replay(c, *batch)
            messages = [ws.receive_json() for _ in range(3)]
            assert [m['module'] for m in messages] == data['affected_modules']
            assert all(m['type'] == 'sync.changed' and m['reason'] == 'offline.replayed' and m['timestamp'].endswith('Z') for m in messages)
            assert len(observed) == 3
            assert replay(c, *batch)['affected_modules'] == []
            assert len(observed) == 3
            ws.send_json({'type': 'ping'})
            assert ws.receive_json() == {'type': 'pong'}
        assert 'BEGIN IMMEDIATE' in statements
    finally:
        event.remove(c.app.state.engine, 'before_cursor_execute', capture)


def test_outer_rollback_leaves_no_logs_writes_or_broadcasts(offline, monkeypatch):
    c = offline
    task = todo(c)
    broadcast = Mock()
    monkeypatch.setattr(c.app.state.ws_manager, 'broadcast_from_thread', broadcast)

    def abort(session):
        if not session.in_nested_transaction():
            raise RuntimeError('commit failed')

    from sqlalchemy.orm import Session
    event.listen(Session, 'before_commit', abort)
    try:
        with pytest.raises(RuntimeError, match='commit failed'):
            replay(c, intent('one', 'todo.complete', todo_id=task))
    finally:
        event.remove(Session, 'before_commit', abort)
    assert logs(c) == []
    broadcast.assert_not_called()
    with read_session(c.app.state.engine) as db:
        assert db.get(TodoItem, task).completed_at is None


def test_user_scoped_deduplication_and_resource_ownership(offline):
    c = offline
    item, task = journal(c), todo(c)
    a, _ = types(c)
    with immediate_transaction(c.app.state.engine) as db:
        other_id = 'other-user'
        db.add(User(id=other_id, username='other', password_hash='unused', created_at=T, updated_at=T))
        db.flush()
        db.add(UserSettings(user_id=other_id, primary_timezone='UTC', updated_at=T))
        from app.schemas.sync import OfflineIntentItem
        from app.services.offline_replay_service import OfflineReplayService
        requests = [intent('same', 'journal.increment', item_id=item, entry_date=DAY),
                    intent('todo', 'todo.complete', todo_id=task),
                    intent('wheel', 'timewheel.quick', activity_type_id=a)]
        data = OfflineReplayService(db, other_id, T).replay([OfflineIntentItem.model_validate(i) for i in requests])
        assert all(r.status == 'conflict' for r in data.results) and data.affected_modules == []
    data = replay(c, intent('same', 'journal.increment', item_id=item, entry_date=DAY))
    assert data['results'][0]['journal_entry']['count'] == 1
    assert len(logs(c)) == 4


def test_timewheel_optional_now_preserves_zero(offline):
    with read_session(offline.app.state.engine) as db:
        user_id = db.scalar(select(User.id))
        assert TimewheelService(db, user_id).now == T
        assert TimewheelService(db, user_id, now=0).now == 0


def test_migration_constraints_indexes_and_downgrade(config, tmp_path):
    engine = make_engine(config.db_path)
    migration = Config(str(Path(__file__).resolve().parents[1] / 'alembic.ini'))
    migration.attributes['engine'] = engine
    try:
        with closing(sqlite3.connect(config.db_path)) as db:
            db.execute('PRAGMA foreign_keys=ON')
            db.execute("INSERT INTO users(id,username,password_hash,created_at,updated_at) VALUES ('u','owner','x',1,1)")
            values = dict(id='log', user_id='u', intent_id='intent', intent_type='todo.complete',
                          triggered_at=1, status='applied', adjusted=0, result_json='{}', processed_at=2)

            def insert(**changes):
                row = dict(values, **changes)
                db.execute(f"INSERT INTO offline_intent_logs ({','.join(row)}) VALUES ({','.join('?' for _ in row)})", list(row.values()))

            insert()
            for change in [dict(id='duplicate'), dict(id='type', intent_type='bad'), dict(id='status', status='bad'),
                           dict(id='adjusted', adjusted=2), dict(id='fk', user_id='missing')]:
                with pytest.raises(sqlite3.IntegrityError):
                    insert(**change)
            db.execute("DELETE FROM users WHERE id='u'")
            assert db.execute('SELECT count(*) FROM offline_intent_logs').fetchone()[0] == 0
            db.commit()
        actual = inspect(engine)
        indexes = {i['name']: (i['column_names'], i['unique']) for i in actual.get_indexes('offline_intent_logs')}
        assert indexes == {'uq_offline_intent_user_intent': (['user_id', 'intent_id'], 1),
                           'idx_offline_intent_user_processed': (['user_id', 'processed_at'], 0)}
        metadata_engine = create_engine('sqlite:///' + (tmp_path / 'metadata.db').as_posix())
        try:
            Base.metadata.create_all(metadata_engine)
            expected = inspect(metadata_engine)
            assert {c['sqltext'] for c in actual.get_check_constraints('offline_intent_logs')} == {
                c['sqltext'] for c in expected.get_check_constraints('offline_intent_logs')}
        finally:
            metadata_engine.dispose()
        command.downgrade(migration, '0002')
        assert 'offline_intent_logs' not in inspect(engine).get_table_names()
        assert 'calendar_events' in inspect(engine).get_table_names()
        command.upgrade(migration, 'head')
        assert 'offline_intent_logs' in inspect(engine).get_table_names()
    finally:
        engine.dispose()
