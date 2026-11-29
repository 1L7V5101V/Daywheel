from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
import json
from threading import Barrier
from unittest.mock import Mock

import pytest
from sqlalchemy import event as sql_event, select

from app.api.serialization import timestamp
from app.db.session import immediate_transaction, read_session
from app.models import Calendar, CalendarEvent, CalendarReminder, User, UserSettings
from app.models.settings import PushSubscription, ReminderDispatchLog
from app.schemas.calendar import CalendarReminderSnooze
from app.services.calendar_reminder_service import (
    collect_due_calendar_reminders, commit_calendar_reminder_actions, compute_reminder_triggers,
    cancel_calendar_reminders, cancel_event_reminders, reconcile_imported_event_reminders, snooze_reminder,
)
from app.services.reminder_service import evaluate_and_dispatch
from app.services.seed_service import new_id

BASE = '/api/v1/calendar'
START = int(datetime(2027, 1, 5, 10, tzinfo=timezone.utc).timestamp())


@pytest.fixture
def scheduler(logged_in, monkeypatch):
    client = logged_in
    manager = Mock(settings=client.app.state.settings)
    push = Mock()
    clock = [START - 1800]
    monkeypatch.setattr('app.services.calendar_reminder_service.now_seconds', lambda: clock[0])
    return client, client.app.state.engine, manager, push, clock


def create(scheduler, **changes):
    body = dict(title='Meeting', start_at=timestamp(START), end_at=timestamp(START + 3600),
                event_timezone='UTC')
    body.update(changes)
    response = scheduler[0].post(BASE + '/events', json=body)
    assert response.status_code == 201, response.text
    return response.json()


def tick(scheduler, now):
    _, engine, manager, push, clock = scheduler
    clock[0] = now
    evaluate_and_dispatch(engine, manager, now, push)
    return [call.args[1] for call in manager.broadcast_from_thread.call_args_list]


def rows(scheduler, status=None):
    response = scheduler[0].get(BASE + '/reminders', params={} if status is None else {'status': status})
    assert response.status_code == 200, response.text
    return response.json()


def snooze(scheduler, reminder_id, **body):
    response = scheduler[0].post(BASE + f'/reminders/{reminder_id}/snooze', json=body)
    assert response.status_code == 201, response.text
    return response.json()


def pending(scheduler, event, trigger, slot='2027-01-05', start=START, source=None):
    with immediate_transaction(scheduler[1]) as db:
        row = CalendarReminder(id=new_id(), user_id=event['user_id'], event_id=event['id'],
            occurrence_date=slot, occurrence_start_at=start, occurrence_end_at=start + 3600,
            trigger_at=trigger, snoozed_from_id=source, status='pending', sent_at=None,
            created_at=1, updated_at=1)
        db.add(row)
        db.flush()
        return row.id


def patch_event(scheduler, event, **body):
    response = scheduler[0].patch(BASE + '/events/' + event['id'], json=body)
    assert response.status_code == 200, response.text
    return response.json()


def test_default_timed_ws_push_and_committed_dedupe(scheduler):
    event = create(scheduler)
    with immediate_transaction(scheduler[1]) as db:
        db.add(PushSubscription(id=new_id(), user_id=event['user_id'], endpoint='https://push.example/sub',
            p256dh='key', auth='secret', created_at=1, updated_at=1))
    def delivered(subscription, payload):
        with immediate_transaction(scheduler[1]) as db:
            row = db.get(CalendarReminder, payload['reminder_id'])
            assert row.status == 'sent' and row.sent_at == START - 1800
        assert subscription['keys']['auth'] == 'secret'
    scheduler[3].side_effect = delivered
    assert tick(scheduler, START - 1801) == []
    message, = tick(scheduler, START - 1800)
    assert message['type'] == 'notification.reminder'
    assert message['reminder_type'] == 'calendar_event'
    assert message['event_id'] == event['id']
    assert message['title'] == '日程提醒：Meeting'
    assert message['body'].startswith('30 分钟后开始 · 2027-01-05 10:00')
    assert message['snooze_options'] == [5, 10, 15, 30]
    assert message['target_path'] == '/calendar?view=week&date=2027-01-05'
    assert message['timestamp'] == timestamp(START - 1800)
    assert len(tick(scheduler, START - 1799)) == 1
    scheduler[3].assert_called_once()
    row, = rows(scheduler, 'sent')
    assert row['id'] == message['reminder_id']
    for field, value in dict(occurrence_start_at=START, occurrence_end_at=START + 3600,
                             trigger_at=START - 1800, sent_at=START - 1800,
                             created_at=START - 1800, updated_at=START - 1800).items():
        assert row[field] == timestamp(value)


def test_all_day_keeps_reminder_timezone(scheduler):
    client = scheduler[0]
    assert client.patch('/api/v1/settings', json={'primary_timezone': 'Asia/Hong_Kong'}).status_code == 200
    create(scheduler, is_all_day=True, start_at=None, end_at=None, start_date='2027-01-05',
           end_date='2027-01-05', event_timezone=None)
    assert client.patch('/api/v1/settings', json={'primary_timezone': 'Asia/Tokyo'}).status_code == 200
    trigger = START - 86400  # Jan 4 18:00 HKT == Jan 4 10:00 UTC
    assert tick(scheduler, trigger - 1) == []
    message, = tick(scheduler, trigger)
    row, = rows(scheduler)
    assert row['trigger_at'] == timestamp(trigger)
    assert row['occurrence_start_at'] == '2027-01-04T16:00:00Z'
    assert row['occurrence_end_at'] == '2027-01-05T16:00:00Z'
    assert 'Asia/Tokyo' in message['body'] and '2027-01-05 01:00' in message['body']
    assert len(tick(scheduler, trigger + 3600)) == 1


@pytest.mark.parametrize('all_day', [False, True])
def test_empty_reminders(scheduler, all_day):
    extra = dict(is_all_day=True, start_at=None, end_at=None, start_date='2027-01-05',
                 end_date='2027-01-05') if all_day else {}
    create(scheduler, reminders=[], **extra)
    assert tick(scheduler, START - 1800) == []
    assert rows(scheduler) == []


@pytest.mark.parametrize('all_day', [False, True])
def test_custom_sixty_day_lookahead(scheduler, all_day):
    extra = dict(is_all_day=True, start_at=None, end_at=None, start_date='2027-01-05',
        end_date='2027-01-05', reminders=[dict(days_before=60, time_hhmm='10:00', timezone='UTC')]) if all_day else {
        'reminders': [dict(minutes_before=60 * 1440)]}
    create(scheduler, **extra)
    assert len(tick(scheduler, START - 60 * 86400)) == 1
    assert len(tick(scheduler, START - 60 * 86400 + 1)) == 1


def test_recurrence_cancel_override_and_each_occurrence(scheduler):
    master = create(scheduler, recurrence=dict(freq='daily', end_type='count', count=4))
    assert scheduler[0].delete(BASE + '/events/' + master['id'], params={
        'scope': 'single', 'occurrence_date': '2027-01-06'}).status_code == 204
    override = patch_event(scheduler, master, scope='single', occurrence_date='2027-01-07',
        start_at=timestamp(START + 2 * 86400 + 3600), end_at=timestamp(START + 2 * 86400 + 7200))
    assert len(tick(scheduler, START - 1800)) == 1
    assert len(tick(scheduler, START + 86400 - 1800)) == 1
    assert len(tick(scheduler, START + 2 * 86400 - 1800)) == 1
    messages = tick(scheduler, START + 2 * 86400 + 1800)
    assert len(messages) == 2 and messages[-1]['event_id'] == override['id']
    messages = tick(scheduler, START + 3 * 86400 - 1800)
    assert len(messages) == 3
    assert {r['occurrence_date'] for r in rows(scheduler)} == {'2027-01-05', '2027-01-07', '2027-01-08'}


@pytest.mark.parametrize('delete', [False, True])
def test_following_cancels_master_and_exception_pending(scheduler, delete):
    master = create(scheduler, recurrence=dict(freq='daily', end_type='count', count=4))
    override = patch_event(scheduler, master, scope='single', occurrence_date='2027-01-07', title='Override')
    pending(scheduler, master, START + 300, slot='2027-01-05')
    pending(scheduler, master, START + 86400 + 300, slot='2027-01-06', start=START + 86400)
    pending(scheduler, override, START + 2 * 86400 + 300, slot='2027-01-07', start=START + 2 * 86400)
    if delete:
        assert scheduler[0].delete(BASE + '/events/' + master['id'], params={
            'scope': 'this_and_following', 'occurrence_date': '2027-01-06'}).status_code == 204
    else:
        patch_event(scheduler, master, scope='this_and_following', occurrence_date='2027-01-06',
            start_at=timestamp(START + 86400 + 3600), end_at=timestamp(START + 86400 + 7200))
    assert len(rows(scheduler, 'cancelled')) == 2
    assert len(rows(scheduler, 'pending')) == 1
    assert tick(scheduler, START + 86400 - 1800) == []
    messages = tick(scheduler, START + 86400 + 1800)
    assert len(messages) == (0 if delete else 1)


def test_reschedule_sent_but_metadata_does_not_resend(scheduler):
    event = create(scheduler)
    assert len(tick(scheduler, START - 1800)) == 1
    patch_event(scheduler, event, title='Renamed', description='New notes')
    assert len(tick(scheduler, START - 1700)) == 1
    patch_event(scheduler, event, start_at=timestamp(START + 7200), end_at=timestamp(START + 10800))
    assert len(tick(scheduler, START + 5400)) == 2
    assert {r['occurrence_start_at'] for r in rows(scheduler)} == {timestamp(START), timestamp(START + 7200)}


@pytest.mark.parametrize('offset,minutes_before,expected', [
    (-600, 30, 1), (0, 30, 0), (1, 30, 0), (0, 0, 1), (119, 0, 1), (120, 0, 0), (3600, 0, 0),
])
def test_catch_up_and_start_grace(scheduler, offset, minutes_before, expected):
    create(scheduler, reminders=[dict(minutes_before=minutes_before)])
    messages = tick(scheduler, START + offset)
    assert len(messages) == expected
    if expected:
        assert messages[0]['body'].startswith('现在开始' if minutes_before == 0 else '10 分钟后开始')
    assert len(tick(scheduler, START + offset + 1)) == expected


@pytest.mark.parametrize('target,offset,expected_status,body_prefix', [
    ('minutes', -1200, 'sent', '20 分钟后开始'),
    ('until', 300, 'sent', '已开始 5 分钟'),
    ('until', 3600, 'skipped', None),
    ('until', 4000, 'skipped', None),
    ('until', 0, 'sent', '已开始 1 分钟'),
])
def test_snooze_delivery_and_end_policy(scheduler, target, offset, expected_status, body_prefix):
    create(scheduler)
    first, = tick(scheduler, START - 1800)
    body = {'minutes': 10} if target == 'minutes' else {'snooze_until': timestamp(START + offset)}
    new = snooze(scheduler, first['reminder_id'], **body)
    assert new['snoozed_from_id'] == first['reminder_id'] and new['sent_at'] is None
    messages = tick(scheduler, START + offset)
    assert len(messages) == (2 if expected_status == 'sent' else 1)
    assert next(r for r in rows(scheduler) if r['id'] == new['id'])['status'] == expected_status
    if body_prefix:
        assert messages[-1]['body'].startswith(body_prefix)
    assert len(tick(scheduler, START + offset + 1)) == len(messages)


@pytest.mark.parametrize('method', ['delete', 'unselect', 'inactive_delete', 'inactive_unselect'])
def test_unavailable_pending_cancels_without_send(scheduler, method):
    event = create(scheduler)
    first, = tick(scheduler, START - 1800)
    snooze(scheduler, first['reminder_id'], minutes=10)
    if method == 'delete':
        assert scheduler[0].delete(BASE + '/events/' + event['id']).status_code == 204
    elif method == 'unselect':
        assert scheduler[0].patch(BASE + '/calendars/' + event['calendar_id'], json={'is_selected': False}).status_code == 200
    else:
        with immediate_transaction(scheduler[1]) as db:
            if method == 'inactive_delete':
                db.get(CalendarEvent, event['id']).deleted_at = 1
            else:
                db.get(Calendar, event['calendar_id']).is_selected = 0
    assert len(tick(scheduler, START - 1200)) == 1
    assert len(rows(scheduler, 'cancelled')) == 1


def test_unselected_calendar_does_not_trigger(scheduler):
    event = create(scheduler)
    assert scheduler[0].patch(BASE + '/calendars/' + event['calendar_id'], json={'is_selected': False}).status_code == 200
    assert tick(scheduler, START - 1800) == []


@pytest.mark.parametrize('body', [{}, {'minutes': None}, {'minutes': 0}, {'minutes': 1441},
    {'minutes': True}, {'minutes': '5'}, {'minutes': 1.5}, {'minutes': 5, 'snooze_until': '2027-01-06T00:00:00Z'},
    {'snooze_until': '2027-01-01T00:00:00'}, {'snooze_until': 123},
    {'snooze_until': '2027-01-05T09:30:00Z'}, {'snooze_until': '2027-01-05T09:29:59Z'}])
def test_snooze_validation(scheduler, body):
    create(scheduler)
    first, = tick(scheduler, START - 1800)
    response = scheduler[0].post(BASE + f'/reminders/{first["reminder_id"]}/snooze', json=body)
    assert response.status_code == 422, response.text
    assert len(rows(scheduler)) == 1


def test_pending_snooze_replaces_source_and_emits_sync(scheduler):
    event = create(scheduler, reminders=[])
    source = pending(scheduler, event, START - 1200)
    manager = scheduler[0].app.state.ws_manager
    manager.broadcast_from_thread = Mock()
    new = snooze(scheduler, source, minutes=5)
    assert rows(scheduler, 'snoozed')[0]['id'] == source
    assert new['trigger_at'] == timestamp(START - 1500)
    notice = manager.broadcast_from_thread.call_args.args[1]
    assert notice['reason'] == 'calendar.reminder_snoozed' and notice['module'] == 'calendar'
    assert len(tick(scheduler, START - 1500)) == 1


@pytest.mark.parametrize('status', ['cancelled', 'skipped'])
def test_unsnoozable_status(scheduler, status):
    event = create(scheduler)
    source = pending(scheduler, event, START)
    with immediate_transaction(scheduler[1]) as db:
        db.get(CalendarReminder, source).status = status
    response = scheduler[0].post(BASE + f'/reminders/{source}/snooze', json={'minutes': 5})
    assert response.status_code == 409
    assert response.json()['detail']['code'] == 'REMINDER_NOT_SNOOZABLE'


@pytest.mark.parametrize('reason', ['deleted', 'cancelled_exception', 'unselected'])
def test_snooze_unavailable_event(scheduler, reason):
    event = create(scheduler, recurrence=dict(freq='daily')) if reason == 'cancelled_exception' else create(scheduler)
    first, = tick(scheduler, START - 1800)
    if reason == 'cancelled_exception':
        assert scheduler[0].delete(BASE + '/events/' + event['id'], params={
            'scope': 'single', 'occurrence_date': '2027-01-05'}).status_code == 204
    else:
        with immediate_transaction(scheduler[1]) as db:
            if reason == 'deleted':
                db.get(CalendarEvent, event['id']).deleted_at = 1
            else:
                db.get(Calendar, event['calendar_id']).is_selected = 0
    response = scheduler[0].post(BASE + f'/reminders/{first["reminder_id"]}/snooze', json={'minutes': 5})
    assert response.status_code == 409 and response.json()['detail']['code'] == 'EVENT_UNAVAILABLE'


def test_pat_scopes_and_user_isolation(scheduler):
    event = create(scheduler)
    first, = tick(scheduler, START - 1800)
    client = scheduler[0]
    for scope in ('read', 'write'):
        token = client.post('/api/v1/tokens', json={'name': scope, 'scope': scope}).json()['token']
        headers = {'Authorization': 'Bearer ' + token}
        assert client.get(BASE + '/reminders', headers=headers).status_code == 200
        response = client.post(BASE + f'/reminders/{first["reminder_id"]}/snooze',
                               json={'minutes': 5}, headers=headers)
        assert response.status_code == (403 if scope == 'read' else 201)
    assert client.post(BASE + '/reminders/missing/snooze', json={'minutes': 5}).status_code == 404
    with immediate_transaction(scheduler[1]) as db:
        other = User(id=new_id(), username='other', password_hash='unused', created_at=1, updated_at=1)
        db.add(other)
        db.flush()
        db.get(CalendarReminder, first['reminder_id']).user_id = other.id
    response = client.post(BASE + f'/reminders/{first["reminder_id"]}/snooze', json={'minutes': 5})
    assert response.status_code == 404
    assert all(r['id'] != first['reminder_id'] for r in rows(scheduler))
    assert client.get(BASE + '/reminders', params={'status': 'invalid'}).status_code == 422


def test_wal_read_only_with_future_calendar_event(scheduler):
    create(scheduler)
    statements = []
    def capture(conn, cursor, statement, parameters, context, executemany):
        statements.append(statement)
    with immediate_transaction(scheduler[1]):
        sql_event.listen(scheduler[1], 'before_cursor_execute', capture)
        try:
            assert tick(scheduler, START - 1801) == []
        finally:
            sql_event.remove(scheduler[1], 'before_cursor_execute', capture)
    assert not any(sql.upper().startswith(('BEGIN IMMEDIATE', 'INSERT', 'UPDATE', 'DELETE')) for sql in statements)


def test_concurrent_ticks_dedupe(scheduler):
    create(scheduler)
    barrier = Barrier(2)
    def run():
        with read_session(scheduler[1]) as db:
            actions = collect_due_calendar_reminders(db, START - 1800)
        barrier.wait(timeout=10)
        with immediate_transaction(scheduler[1]) as db:
            return commit_calendar_reminder_actions(db, actions, START - 1800)
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(lambda _: run(), range(2)))
    assert sorted(map(len, results)) == [0, 1]
    assert len(rows(scheduler)) == 1


@pytest.mark.parametrize('change', ['reschedule', 'delete', 'unselect', 'disable'])
def test_actions_revalidate_concurrent_changes(scheduler, change):
    event = create(scheduler)
    with read_session(scheduler[1]) as db:
        actions = collect_due_calendar_reminders(db, START - 1800)
    assert len(actions) == 1
    if change == 'reschedule':
        patch_event(scheduler, event, start_at=timestamp(START + 7200), end_at=timestamp(START + 10800))
    elif change == 'delete':
        assert scheduler[0].delete(BASE + '/events/' + event['id']).status_code == 204
    elif change == 'unselect':
        assert scheduler[0].patch(BASE + '/calendars/' + event['calendar_id'], json={'is_selected': False}).status_code == 200
    else:
        patch_event(scheduler, event, reminders=[])
    with immediate_transaction(scheduler[1]) as db:
        assert commit_calendar_reminder_actions(db, actions, START - 1800) == []
    assert rows(scheduler) == []


@pytest.mark.parametrize('edit_override', [False, True])
@pytest.mark.parametrize('delete', [False, True])
def test_single_cancels_master_and_override_pending(scheduler, edit_override, delete):
    master = create(scheduler, recurrence=dict(freq='daily'))
    override = patch_event(scheduler, master, scope='single', occurrence_date='2027-01-05', title='Override')
    pending(scheduler, master, START)
    pending(scheduler, override, START)
    pending(scheduler, master, START + 86400, slot='2027-01-06', start=START + 86400)
    target = override if edit_override else master
    if delete:
        assert scheduler[0].delete(BASE + '/events/' + target['id'], params={
            'scope': 'single', 'occurrence_date': '2027-01-05'}).status_code == 204
    else:
        patch_event(scheduler, target, scope='single', occurrence_date='2027-01-05', title='Updated')
    assert len(rows(scheduler, 'cancelled')) == 2
    assert len(rows(scheduler, 'pending')) == 1


def test_phase01_and_calendar_dispatch_together(scheduler):
    event = create(scheduler)
    with immediate_transaction(scheduler[1]) as db:
        settings = db.get(UserSettings, event['user_id'])
        settings.journal_reminder_enabled = 1
        settings.journal_reminder_time_hhmm = '00:00'
    messages = tick(scheduler, START - 1800)
    assert {m['reminder_type'] for m in messages} == {'journal_daily', 'calendar_event'}
    with read_session(scheduler[1]) as db:
        assert len(db.scalars(select(ReminderDispatchLog)).all()) == 1


def test_list_limit_order_and_calendar_cancellation(scheduler):
    event = create(scheduler, reminders=[])
    with immediate_transaction(scheduler[1]) as db:
        for i in range(205):
            db.add(CalendarReminder(id=new_id(), user_id=event['user_id'], event_id=event['id'],
                occurrence_date='2027-01-05', occurrence_start_at=START, occurrence_end_at=START + 3600,
                trigger_at=START + i // 2, status='pending', created_at=i, updated_at=i))
    result = rows(scheduler)
    assert len(result) == 200
    assert [(r['trigger_at'], r['created_at']) for r in result] == sorted(
        [(r['trigger_at'], r['created_at']) for r in result], reverse=True)
    with immediate_transaction(scheduler[1]) as db:
        cancel_calendar_reminders(db, db.get(Calendar, event['calendar_id']), now=123)
    assert rows(scheduler, 'pending') == []
    assert all(r['updated_at'] == timestamp(123) for r in rows(scheduler, 'cancelled'))


@pytest.mark.parametrize('scope', ['single', 'this_and_following'])
@pytest.mark.parametrize('target', ['master', 'exception'])
def test_event_cancellation_uses_original_slot_of_moved_exception(scheduler, scope, target):
    master = create(scheduler, recurrence=dict(freq='daily', end_type='count', count=5))
    moved = patch_event(scheduler, master, scope='single', occurrence_date='2027-01-06',
        start_at=timestamp(START + 4 * 86400), end_at=timestamp(START + 4 * 86400 + 3600))
    later = patch_event(scheduler, master, scope='single', occurrence_date='2027-01-07', title='Later exception')
    unrelated = create(scheduler, title='Another series', recurrence=dict(freq='daily'))
    earlier_id = pending(scheduler, master, START + 300)
    selected_ids = {
        pending(scheduler, master, START + 86400, slot='2027-01-06', start=START + 86400),
        pending(scheduler, moved, START + 4 * 86400, slot='2027-01-06', start=START + 4 * 86400),
    }
    later_ids = {
        pending(scheduler, master, START + 2 * 86400, slot='2027-01-07', start=START + 2 * 86400),
        pending(scheduler, later, START + 2 * 86400, slot='2027-01-07', start=START + 2 * 86400),
    }
    unrelated_id = pending(scheduler, unrelated, START + 86400, slot='2027-01-06', start=START + 86400)
    sent_id = pending(scheduler, master, START - 1800, slot='2027-01-06', start=START + 86400)
    with immediate_transaction(scheduler[1]) as db:
        sent = db.get(CalendarReminder, sent_id)
        sent.status, sent.sent_at = 'sent', START - 1800
        changed = db.get(CalendarEvent, master['id'] if target == 'master' else moved['id'])
        # An exception supplies its own original slot for a single edit.
        context = {} if target == 'exception' and scope == 'single' else {
            'scope': scope, 'occurrence_date': '2027-01-06'}
        cancel_event_reminders(db, changed, now=123, **context)
    expected = selected_ids | (later_ids if scope == 'this_and_following' else set())
    assert {r['id'] for r in rows(scheduler, 'cancelled')} == expected
    assert {r['id'] for r in rows(scheduler, 'pending')} == (
        {earlier_id, unrelated_id} | (later_ids if scope == 'single' else set()))
    assert {r['id'] for r in rows(scheduler, 'sent')} == {sent_id}
    assert all(r['updated_at'] == timestamp(123) for r in rows(scheduler, 'cancelled'))


@pytest.mark.parametrize('change', ['event', 'calendar', 'imported_start', 'imported_end'])
def test_reminder_effects_roll_back_with_the_event_transaction(scheduler, change):
    event = create(scheduler)
    pending(scheduler, event, START + 300)
    before = rows(scheduler)
    with pytest.raises(RuntimeError, match='Caller write failed'):
        with immediate_transaction(scheduler[1]) as db:
            stored = db.get(CalendarEvent, event['id'])
            if change == 'event':
                cancel_event_reminders(db, stored)
                stored.title = 'Uncommitted title'
            elif change == 'calendar':
                calendar = db.get(Calendar, event['calendar_id'])
                cancel_calendar_reminders(db, calendar)
                calendar.is_selected = 0
            else:
                schedule = {key: getattr(stored, key) for key in (
                    'is_all_day', 'start_at', 'end_at', 'start_date', 'end_date', 'event_timezone')}
                schedule['end_at'] += 3600
                if change == 'imported_start':
                    schedule['start_at'] += 3600
                reconcile_imported_event_reminders(db, stored, schedule, stored.reminders_json, now=123)
                stored.start_at, stored.end_at = schedule['start_at'], schedule['end_at']
            raise RuntimeError('Caller write failed')
    assert rows(scheduler) == before
    response = scheduler[0].get(BASE + '/events/' + event['id'])
    assert response.status_code == 200
    assert response.json() == event


@pytest.mark.parametrize('change', ['metadata', 'end', 'start', 'reminders'])
def test_imported_change_policy_preserves_snooze_until_local_edit(scheduler, change):
    event = create(scheduler)
    message, = tick(scheduler, START - 1800)
    delayed = snooze(scheduler, message['reminder_id'], snooze_until=timestamp(START + 1200))
    with immediate_transaction(scheduler[1]) as db:
        stored = db.get(CalendarEvent, event['id'])
        schedule = {key: getattr(stored, key) for key in (
            'is_all_day', 'start_at', 'end_at', 'start_date', 'end_date', 'event_timezone')}
        reminders = stored.reminders_json
        if change == 'end':
            schedule['end_at'] += 3600
        elif change == 'start':
            schedule['start_at'] += 7200
            schedule['end_at'] += 7200
        elif change == 'reminders':
            reminders = json.dumps([dict(minutes_before=10)])
        reconcile_imported_event_reminders(db, stored, schedule, reminders, now=123)
        for key, value in schedule.items():
            setattr(stored, key, value)
        stored.title, stored.reminders_json = 'Imported title update', reminders
    saved = {r['id']: r for r in rows(scheduler)}
    assert saved[message['reminder_id']]['status'] == 'sent'
    assert saved[delayed['id']]['snoozed_from_id'] == message['reminder_id']
    assert saved[delayed['id']]['trigger_at'] == delayed['trigger_at']
    if change in ('metadata', 'end'):
        assert saved[delayed['id']]['status'] == 'pending'
        assert saved[delayed['id']]['occurrence_end_at'] == timestamp(START + (7200 if change == 'end' else 3600))
        patch_event(scheduler, event, title='Local title update')
        saved = {r['id']: r for r in rows(scheduler)}
    assert saved[delayed['id']]['status'] == 'cancelled'
    assert saved[message['reminder_id']]['status'] == 'sent'


def test_trigger_helper_fallback_and_multiple_specs():
    occurrence = dict(is_all_day=True, start_date='2027-01-05', end_date='2027-01-06',
        reminders=[dict(days_before=1, time_hhmm='18:00', timezone=None),
                   dict(days_before=0, time_hhmm='00:00', timezone='UTC')])
    assert list(compute_reminder_triggers(occurrence, 'Asia/Hong_Kong')) == [
        (START - 86400, START - 18 * 3600, START + 30 * 3600),
        (START - 10 * 3600, START - 10 * 3600, START + 38 * 3600)]


@pytest.mark.parametrize('offset,expected', [(-1, 0), (0, 1), (60, 1), (15 * 3600, 0), (15 * 3600 + 1, 0)])
def test_all_day_same_day_nine_am_reminder(scheduler, offset, expected):
    create(scheduler, is_all_day=True, start_at=None, end_at=None, start_date='2027-01-05',
        end_date='2027-01-05', reminders=[dict(days_before=0, time_hhmm='09:00', timezone='UTC')])
    nine_am = START - 3600
    messages = tick(scheduler, nine_am + offset)
    assert len(messages) == expected
    if expected:
        assert messages[0]['body'] == '全天日程（2027-01-05）'
        assert len(tick(scheduler, nine_am + offset + 1)) == 1


def test_overdue_base_reminders_coalesce_and_never_replay(scheduler):
    create(scheduler, reminders=[dict(minutes_before=60), dict(minutes_before=30)])
    message, = tick(scheduler, START - 600)
    assert message['body'].startswith('10 分钟后开始')
    assert len(tick(scheduler, START - 599)) == 1
    saved = {r['trigger_at']: r for r in rows(scheduler)}
    assert len(saved) == 2
    assert saved[timestamp(START - 3600)]['status'] == 'skipped'
    assert saved[timestamp(START - 3600)]['sent_at'] is None
    assert saved[timestamp(START - 1800)]['status'] == 'sent'
    assert all(r['snoozed_from_id'] is None for r in saved.values())


@pytest.mark.parametrize('reverse', [False, True])
def test_concurrent_overdue_groups_send_once(scheduler, reverse):
    create(scheduler, reminders=[dict(minutes_before=30), dict(minutes_before=60)])
    with read_session(scheduler[1]) as db:
        actions = collect_due_calendar_reminders(db, START - 600)
    if reverse:
        actions.reverse()
    with immediate_transaction(scheduler[1]) as db:
        assert len(commit_calendar_reminder_actions(db, actions, START - 600)) == 1
    with immediate_transaction(scheduler[1]) as db:
        assert commit_calendar_reminder_actions(db, actions, START - 600) == []
    assert sorted(r['status'] for r in rows(scheduler)) == ['sent', 'skipped']
