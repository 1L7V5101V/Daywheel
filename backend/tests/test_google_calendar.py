import asyncio
import io
import json
from concurrent.futures import ThreadPoolExecutor
from threading import Event
from datetime import datetime, timezone
from unittest.mock import Mock
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, urlparse

import pytest
from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy import event as sql_event, select

from app.config import Settings
from app.db.session import immediate_transaction, read_session
from app.models import Calendar, CalendarEvent, CalendarReminder, GoogleAccount, GoogleSyncState, User
from app.services import google_calendar_service as service
from app.services.reminder_service import evaluate_and_dispatch
from app.services.seed_service import new_id

BASE = '/api/v1/calendar/google'
NOW = int(datetime(2027, 1, 5, 12, tzinfo=timezone.utc).timestamp())
MIDNIGHT = NOW - 12 * 3600


def timed(id='meeting', start=NOW + 7200, end=NOW + 10800, **changes):
    item = dict(id=id, summary='Meeting', start={'dateTime': service.timestamp(start)},
                end={'dateTime': service.timestamp(end)}, reminders={'useDefault': True})
    item.update(changes)
    return item


def all_day(id='holiday', start='2027-01-05', end='2027-01-06', **changes):
    item = dict(id=id, summary='Holiday', start={'date': start}, end={'date': end},
                reminders={'overrides': [{'method': 'popup', 'minutes': 360}]})
    item.update(changes)
    return item


class FakeGoogle:
    def __init__(self):
        self.calendars = [dict(id='primary@example.com', summary='Main', primary=True,
                               backgroundColor='#123abc'), dict(id='other', summary='Other', backgroundColor='bad')]
        self.items = [timed()]
        self.calls = []
        self.fail = self.refresh_fail = self.expired = False
        self.tokens = dict(access_token='access', refresh_token='refresh', expires_in=3600,
                           account_email='test@example.com')

    def build_auth_url(self, client_id, redirect_uri, state):
        return 'https://accounts.google.com/auth?state=' + state

    def exchange_code(self, *args):
        if self.fail:
            raise service.GoogleApiError('exchange failed')
        return self.tokens.copy()

    def list_calendars(self, token):
        return self.calendars

    def refresh_access_token(self, *args):
        if self.refresh_fail:
            raise service.GoogleApiError('refresh failed')
        return dict(access_token='new-access', expires_in=7200)

    def list_events(self, token, external_id, **kwargs):
        self.calls.append((token, external_id, kwargs))
        if self.fail:
            raise service.GoogleApiError('offline')
        if self.expired and kwargs['sync_token']:
            raise service.GoogleSyncTokenExpired('expired')
        return dict(items=self.items, next_page_token=None, next_sync_token='next-token',
                    default_reminders=[{'method': 'popup', 'minutes': 30}])


@pytest.fixture
def google(logged_in, monkeypatch):
    client = logged_in
    settings = client.app.state.settings
    settings.google_client_id, settings.google_client_secret = 'client', 'secret'
    settings.google_redirect_uri = 'https://daywheel.test/api/v1/calendar/google/callback'
    fake = FakeGoogle()
    client.app.state.google_client = fake
    monkeypatch.setattr(service, 'now_seconds', lambda: NOW)
    client.app.state.ws_manager.broadcast_from_thread = Mock()
    return client, fake


def connect(google, tz='UTC', format='json'):
    client, _ = google
    response = client.post(BASE + '/auth-url', json={'device_timezone': tz})
    assert response.status_code == 200, response.text
    return client.get(BASE + '/callback', params=dict(code='code', state=response.json()['state'], format=format),
                      follow_redirects=False)


def user_id(client):
    with read_session(client.app.state.engine) as db:
        return db.scalar(select(User.id))


def events(client, include_deleted=False):
    with read_session(client.app.state.engine) as db:
        query = select(CalendarEvent).where(CalendarEvent.external_event_id.is_not(None))
        if not include_deleted:
            query = query.where(CalendarEvent.deleted_at.is_(None))
        return list(db.scalars(query.order_by(CalendarEvent.external_event_id)))


def sync(client):
    result = client.post(BASE + '/sync')
    assert result.status_code == 200, result.text
    return result.json()


def add_pending(client, row):
    with immediate_transaction(client.app.state.engine) as db:
        reminder = CalendarReminder(id=new_id(), user_id=row.user_id, event_id=row.id,
            occurrence_date='2027-01-05', occurrence_start_at=row.start_at or MIDNIGHT,
            occurrence_end_at=row.end_at or MIDNIGHT + 86400, trigger_at=NOW + 60,
            status='pending', created_at=NOW, updated_at=NOW)
        db.add(reminder)
        return reminder.id


def test_settings():
    assert not Settings(google_client_id=None, google_client_secret=None, google_redirect_uri=None).google_oauth_configured
    assert Settings(google_client_id='a', google_client_secret='b', google_redirect_uri='c').google_oauth_configured
    assert Settings(google_sync_interval_seconds=10).google_sync_interval_seconds == 10
    with pytest.raises(ValidationError):
        Settings(google_sync_interval_seconds=9)


def test_not_configured_and_missing_connection(logged_in):
    settings = logged_in.app.state.settings
    settings.google_client_id = settings.google_client_secret = settings.google_redirect_uri = None
    assert logged_in.get(BASE + '/status').json()['connected'] is False
    response = logged_in.post(BASE + '/auth-url')
    assert response.status_code == 503
    assert response.json()['detail']['code'] == 'GOOGLE_OAUTH_NOT_CONFIGURED'
    assert logged_in.post(BASE + '/sync').status_code == 404
    assert logged_in.post(BASE + '/disconnect').status_code == 404


def test_oauth_default_primary_upsert_and_committed_broadcast(google):
    client, fake = google
    result = connect(google)
    assert result.status_code == 200, result.text
    data = result.json()
    assert data['configured'] and data['connected'] and data['account_email'] == 'test@example.com'
    assert data['connected_at'] == service.timestamp(NOW)
    primary, secondary = data['calendars']
    assert primary['is_selected'] and primary['is_google_primary']
    assert not secondary['is_selected'] and secondary['color'] == '#4285F4'
    assert primary['last_success_at'] == service.timestamp(NOW)
    row, = events(client)
    assert json.loads(row.reminders_json) == [{'minutes_before': 30}]
    assert fake.calls[-1][2] == dict(sync_token=None, time_min=service.timestamp(MIDNIGHT), page_token=None)
    assert client.app.state.ws_manager.broadcast_from_thread.call_args.args[1]['reason'] == 'google.connected'
    assert client.app.state.google_oauth_states == {}
    fake.tokens.pop('refresh_token')
    assert connect(google).status_code == 200
    assert len(events(client)) == 1
    with read_session(client.app.state.engine) as db:
        assert db.scalar(select(GoogleAccount)).refresh_token == 'refresh'
        assert len(db.scalars(select(Calendar).where(Calendar.source_type == 'google')).all()) == 2


def test_no_primary_fallback_and_preserved_selection(google):
    client, fake = google
    fake.calendars[0].pop('primary')
    assert connect(google).status_code == 200
    calendars = client.get(BASE + '/status').json()['calendars']
    main = next(c for c in calendars if c['external_id'] == 'primary@example.com')
    other = next(c for c in calendars if c['external_id'] == 'other')
    assert main['is_selected']
    assert client.patch('/api/v1/calendar/calendars/' + other['id'], json={'is_selected': True}).status_code == 200
    assert connect(google).status_code == 200
    assert all(c['is_selected'] for c in client.get(BASE + '/status').json()['calendars'])


@pytest.mark.parametrize('kind', ['unknown', 'expired', 'mismatched'])
def test_invalid_oauth_state_is_consumed(google, kind):
    client, fake = google
    state = 'invalid'
    if kind != 'unknown':
        client.app.state.google_oauth_states[state] = dict(user_id=user_id(client) if kind == 'expired' else 'other',
            expires_at=NOW - 1 if kind == 'expired' else NOW + 900, device_timezone='UTC')
    result = client.get(BASE + '/callback', params=dict(code='x', state=state, format='json'))
    assert result.status_code == 400
    assert state not in client.app.state.google_oauth_states
    assert not fake.calls


def test_redirects_oauth_failure_pruning_and_timezone_validation(google):
    client, fake = google
    assert client.post(BASE + '/auth-url', json={'device_timezone': 'Not/AZone'}).status_code == 422
    client.app.state.google_oauth_states['expired'] = dict(expires_at=NOW, user_id='x', device_timezone='UTC')
    assert connect(google, format='redirect').headers['location'] == '/settings?google_calendar=connected'
    assert 'expired' not in client.app.state.google_oauth_states
    response = client.get(BASE + '/callback', params={'code': 'x', 'state': 'x'}, follow_redirects=False)
    assert response.status_code == 302 and response.headers['location'] == '/settings?google_calendar=error'
    fake.fail = True
    response = connect(google)
    assert response.status_code == 400


@pytest.mark.parametrize('scope', ['read', 'write'])
def test_google_endpoints_reject_pat_even_with_cookie(google, scope):
    client, _ = google
    token = client.post('/api/v1/tokens', json={'name': scope, 'scope': scope}).json()['token']
    headers = {'Authorization': 'Bearer ' + token}
    for method, path in [('GET', '/status'), ('POST', '/auth-url'), ('GET', '/callback?code=x&state=x'),
                         ('POST', '/sync'), ('POST', '/disconnect')]:
        assert client.request(method, BASE + path, headers=headers).status_code == 403
    client.cookies.clear()
    assert client.get(BASE + '/status').status_code == 401


def test_device_boundary_overlap_and_all_day_conversion(google):
    client, fake = google
    # Tokyo Jan 5 midnight is Jan 4 15:00 UTC.
    boundary = MIDNIGHT - 9 * 3600
    fake.items = [timed('cross', boundary - 3600, boundary + 7200),
        timed('old', boundary - 7200, boundary), all_day(),
        all_day('old-day', '2027-01-03', '2027-01-05')]
    assert connect(google, 'Asia/Tokyo').status_code == 200
    rows = {r.external_event_id: r for r in events(client)}
    assert set(rows) == {'cross', 'holiday'}
    assert rows['cross'].start_at == boundary - 3600 and rows['cross'].display_from_at == boundary
    assert rows['holiday'].end_date == '2027-01-05'
    assert json.loads(rows['holiday'].reminders_json) == [dict(days_before=1, time_hhmm='18:00', timezone='Asia/Tokyo')]
    assert client.patch('/api/v1/settings', json={'primary_timezone': 'America/New_York'}).status_code == 200
    sync(client)
    assert fake.calls[-1][2]['sync_token'] == 'next-token' and fake.calls[-1][2]['time_min'] is None
    with read_session(client.app.state.engine) as db:
        state = db.scalar(select(GoogleSyncState).where(GoogleSyncState.sync_token.is_not(None)))
        assert state.sync_start_at == boundary and state.sync_timezone == 'Asia/Tokyo'


@pytest.mark.parametrize('operation', ['disconnect', 'deselect'])
def test_retention_exact_boundaries_pending_and_reselection(google, operation):
    client, fake = google
    fake.items = [timed('started', NOW, NOW + 3600, reminders={'overrides': [{'method': 'popup', 'minutes': 0}]}), timed('past', NOW - 3600, NOW - 1),
        timed('future', NOW + 1, NOW + 3601),
        all_day('today', reminders={'overrides': [{'method': 'popup', 'minutes': 0}]}),
        all_day('tomorrow', '2027-01-06', '2027-01-07')]
    primary = connect(google).json()['calendars'][0]
    row = next(r for r in events(client) if r.external_event_id == 'started')
    pending_id = add_pending(client, row)
    if operation == 'disconnect':
        response = client.post(BASE + '/disconnect', json={'device_timezone': 'UTC'})
        assert response.status_code == 200 and not response.json()['connected']
        assert client.post(BASE + '/disconnect').json() == response.json()
        with read_session(client.app.state.engine) as db:
            account = db.scalar(select(GoogleAccount))
            assert (account.access_token, account.refresh_token, account.token_expires_at) == ('', '', None)
    else:
        assert client.patch('/api/v1/calendar/calendars/' + primary['id'],
            json={'is_selected': False, 'device_timezone': 'UTC'}).status_code == 200
    assert {r.external_event_id for r in events(client)} == {'started', 'past', 'today'}
    with read_session(client.app.state.engine) as db:
        assert db.get(CalendarReminder, pending_id).status == 'cancelled'
        assert db.get(GoogleSyncState, primary['id']).sync_token is None
    retained = {r.id for r in events(client)}
    response = client.get('/api/v1/calendar/events', params={
        'from': service.timestamp(MIDNIGHT), 'to': service.timestamp(MIDNIGHT + 2 * 86400),
        'tz': 'UTC', 'calendar_id': primary['id']})
    assert response.status_code == 200, response.text
    assert {r['event_id'] for r in response.json()['occurrences']} == retained
    response = client.get('/api/v1/calendar/comparison', params={
        'from_date': '2027-01-05', 'to_date': '2027-01-06', 'tz': 'UTC', 'calendar_id': primary['id']})
    assert response.status_code == 200, response.text
    assert {r['event_id'] for day in response.json()['days']
        for r in day['timed_items'] + day['all_day_events']} == retained
    exported = client.get('/api/v1/data/export/ics').text
    assert exported.count('BEGIN:VEVENT') == 3
    assert all('UID:' + event_id + '@daywheel' in exported for event_id in retained)
    manager = Mock(settings=client.app.state.settings)
    evaluate_and_dispatch(client.app.state.engine, manager, NOW + 1, Mock())
    manager.broadcast_from_thread.assert_not_called()
    with read_session(client.app.state.engine) as db:
        assert db.scalars(select(CalendarReminder).where(CalendarReminder.status == 'pending')).all() == []
    original = {r.external_event_id: r.id for r in events(client)}
    fake.items[1]['summary'] = 'Changed title'
    if operation == 'disconnect':
        assert connect(google).status_code == 200
    else:
        assert client.patch('/api/v1/calendar/calendars/' + primary['id'],
            json={'is_selected': True, 'device_timezone': 'Asia/Tokyo'}).status_code == 200
        with read_session(client.app.state.engine) as db:
            state = db.get(GoogleSyncState, primary['id'])
            assert state.sync_token is None and state.sync_timezone == 'Asia/Tokyo'
        sync(client)
    assert len(events(client)) == 5
    assert all(r.id == original[r.external_event_id] for r in events(client) if r.external_event_id in original)
    assert next(r for r in events(client) if r.external_event_id == 'past').title == 'Changed title'


@pytest.mark.parametrize('full', [False, True])
@pytest.mark.parametrize('all_day_event', [False, True])
@pytest.mark.parametrize('historically_visible', [False, True])
def test_cancelled_or_missing_preserves_only_preboundary_history(google, full, all_day_event, historically_visible):
    client, fake = google
    fake.items = [all_day('cross', '2027-01-04', '2027-01-07') if all_day_event
                  else timed('cross', MIDNIGHT - 3600, MIDNIGHT + 7200)]
    primary = connect(google).json()['calendars'][0]
    row, = events(client)
    reminder_id = add_pending(client, row)
    with immediate_transaction(client.app.state.engine) as db:
        saved = db.get(CalendarEvent, row.id)
        if historically_visible:
            saved.display_from_at = saved.display_from_date = None
        if full:
            db.get(GoogleSyncState, primary['id']).sync_token = None
    fake.items = [] if full else [dict(id='cross', status='cancelled')]
    assert sync(client)['synced_calendars'] == 1
    with read_session(client.app.state.engine) as db:
        saved = db.get(CalendarEvent, row.id)
        assert db.get(CalendarReminder, reminder_id).status == 'cancelled'
        if historically_visible:
            assert saved.deleted_at is None
            assert saved.end_date == '2027-01-04' if all_day_event else saved.end_at == MIDNIGHT
        else:
            assert saved.deleted_at == NOW


def test_410_fallback_and_pagination(google):
    client, fake = google
    connect(google)
    fake.expired = True
    assert sync(client)['synced_calendars'] == 1
    assert [call[2]['sync_token'] for call in fake.calls[-2:]] == ['next-token', None]
    calls = []
    def pages(token, external_id, **kwargs):
        calls.append(kwargs)
        return dict(items=[timed('page2' if kwargs['page_token'] else 'page1')],
            next_page_token=None if kwargs['page_token'] else 'page2',
            next_sync_token='final' if kwargs['page_token'] else None,
            default_reminders=[dict(method='popup', minutes=15)])
    fake.list_events = pages
    assert sync(client)['synced_calendars'] == 1
    assert calls[0]['sync_token'] == calls[1]['sync_token'] == 'next-token'
    assert calls[1]['page_token'] == 'page2'
    with read_session(client.app.state.engine) as db:
        assert db.scalar(select(GoogleSyncState).where(GoogleSyncState.sync_token == 'final')) is not None


@pytest.mark.parametrize('failure', ['api', 'parse', 'page', 'refresh'])
def test_failure_preserves_events_reminders_and_success_timestamp(google, failure):
    client, fake = google
    primary = connect(google).json()['calendars'][0]
    row, = events(client)
    reminder_id = add_pending(client, row)
    if failure == 'refresh':
        fake.refresh_fail = True
        with immediate_transaction(client.app.state.engine) as db:
            db.scalar(select(GoogleAccount)).token_expires_at = NOW
    elif failure == 'api':
        fake.fail = True
    elif failure == 'parse':
        fake.items = [timed(summary='Must roll back'), dict(id='broken', start={})]
    else:
        def pages(token, external_id, **kwargs):
            if kwargs['page_token']:
                raise service.GoogleApiError('page failed')
            return dict(items=[dict(id='meeting', status='cancelled')], next_page_token='next')
        fake.list_events = pages
    result = sync(client)
    assert result['synced_calendars'] == 0 and result['failed_calendars'] == 1
    state = result['status']['calendars'][0]
    assert state['sync_status'] == 'error' and state['last_error']
    assert state['last_success_at'] == service.timestamp(NOW)
    saved, = events(client)
    assert saved.title == row.title and saved.start_at == row.start_at
    with read_session(client.app.state.engine) as db:
        assert db.get(CalendarReminder, reminder_id).status == 'pending'
        assert db.get(GoogleSyncState, primary['id']).sync_token == 'next-token'


def test_refresh_and_per_calendar_failure_isolation(google):
    client, fake = google
    other = connect(google).json()['calendars'][1]
    assert client.patch('/api/v1/calendar/calendars/' + other['id'], json={'is_selected': True}).status_code == 200
    with immediate_transaction(client.app.state.engine) as db:
        db.scalar(select(GoogleAccount)).token_expires_at = NOW + 60
    original = fake.list_events
    def list_events(token, external_id, **kwargs):
        if external_id == 'other':
            raise service.GoogleApiError('x' * 600)
        return original(token, external_id, **kwargs)
    fake.list_events = list_events
    result = sync(client)
    assert (result['synced_calendars'], result['failed_calendars']) == (1, 1)
    assert len(result['status']['calendars'][1]['last_error']) == 500
    assert fake.calls[-1][0] == 'new-access'


def test_google_reminder_metadata_dedupe_reschedule_and_disabled(google):
    client, fake = google
    connect(google)
    manager = Mock(settings=client.app.state.settings)
    push = Mock()
    def tick(now):
        evaluate_and_dispatch(client.app.state.engine, manager, now, push)
        return manager.broadcast_from_thread.call_count
    assert tick(NOW + 5400) == 1
    fake.items[0].update(summary='Rename', description='Notes')
    sync(client)
    assert tick(NOW + 5500) == 1
    fake.items = [timed(start=NOW + 14400, end=NOW + 18000)]
    sync(client)
    assert tick(NOW + 12600) == 2
    fake.items[0]['reminders'] = {'overrides': []}
    sync(client)
    assert json.loads(events(client)[0].reminders_json) == []


def test_due_sync_read_only_fast_path_and_due_broadcast(google):
    client, fake = google
    primary = connect(google).json()['calendars'][0]
    engine, manager, settings = client.app.state.engine, Mock(), client.app.state.settings
    statements = []
    def capture(conn, cursor, statement, parameters, context, executemany):
        statements.append(statement)
    with immediate_transaction(engine):
        sql_event.listen(engine, 'before_cursor_execute', capture)
        try:
            service.sync_due_google_calendars(engine, manager, settings, fake, NOW + 299)
        finally:
            sql_event.remove(engine, 'before_cursor_execute', capture)
    assert not any(s.upper().startswith(('BEGIN IMMEDIATE', 'INSERT', 'UPDATE', 'DELETE')) for s in statements)
    manager.broadcast_from_thread.assert_not_called()
    service.sync_due_google_calendars(engine, manager, settings, fake, NOW + 300)
    assert manager.broadcast_from_thread.call_args.args[1]['reason'] == 'google.synced'
    with immediate_transaction(engine) as db:
        db.get(Calendar, primary['id']).is_selected = 0
    manager.reset_mock()
    with immediate_transaction(engine):
        service.sync_due_google_calendars(engine, manager, settings, fake, NOW + 1000)
    manager.broadcast_from_thread.assert_not_called()


def test_scheduler_backwards_compatibility_and_google_integration(monkeypatch):
    from app.scheduler import runner
    for enabled in (False, True):
        calls = []
        async def run():
            stop = asyncio.Event()
            def reminders(*args):
                calls.append('reminders')
                stop.set()
            monkeypatch.setattr(runner, 'evaluate_and_dispatch', reminders)
            monkeypatch.setattr(runner, 'sync_due_google_calendars', lambda *args: calls.append('google'))
            kwargs = dict(settings=object(), google_client=object()) if enabled else {}
            await runner.run_scheduler(None, None, 0.01, stop, **kwargs)
        asyncio.run(run())
        assert calls == (['reminders', 'google'] if enabled else ['reminders'])


def test_stdlib_client_oauth_tokens_and_calendar_pagination(monkeypatch):
    client = service.GoogleCalendarClient()
    query = parse_qs(urlparse(client.build_auth_url('id', 'https://app/callback', 'state')).query)
    assert query['access_type'] == ['offline'] and query['prompt'] == ['consent']
    assert set(query['scope'][0].split()) == {'openid', 'email', 'https://www.googleapis.com/auth/calendar.readonly'}
    responses = [dict(access_token='a', refresh_token='r', expires_in=3600), dict(email='a@example.com'),
                 dict(access_token='b', expires_in=60), dict(items=[dict(id='a')], nextPageToken='next'),
                 dict(items=[dict(id='b')]), dict(items=[], nextSyncToken='sync')]
    calls = []
    def urlopen(req, timeout):
        calls.append(req)
        assert timeout == 30
        return io.BytesIO(json.dumps(responses.pop(0)).encode())
    monkeypatch.setattr(service.request, 'urlopen', urlopen)
    assert client.exchange_code('id', 'secret', 'https://app/callback', 'code')['account_email'] == 'a@example.com'
    assert parse_qs(calls[0].data.decode())['grant_type'] == ['authorization_code']
    assert client.refresh_access_token('id', 'secret', 'r')['access_token'] == 'b'
    assert [r['id'] for r in client.list_calendars('b')] == ['a', 'b']
    assert parse_qs(urlparse(calls[-1].full_url).query)['pageToken'] == ['next']
    assert client.list_events('b', 'a/b@example.com', sync_token='s', time_min='ignored')['next_sync_token'] == 'sync'
    assert 'a%2Fb%40example.com' in calls[-1].full_url
    assert 'timeMin' not in parse_qs(urlparse(calls[-1].full_url).query)


@pytest.mark.parametrize('error,expected', [
    (HTTPError('url', 410, 'gone', {}, None), service.GoogleSyncTokenExpired),
    (HTTPError('url', 403, 'denied', {}, None), service.GoogleApiError),
    (URLError('offline'), service.GoogleApiError),
])
def test_stdlib_client_errors(monkeypatch, error, expected):
    def fail(*args, **kwargs):
        raise error
    monkeypatch.setattr(service.request, 'urlopen', fail)
    with pytest.raises(expected):
        service.GoogleCalendarClient().list_events('token', 'id')


@pytest.mark.parametrize('minutes,expected', [
    (0, dict(days_before=0, time_hhmm='00:00', timezone='Asia/Tokyo')),
    (30, dict(days_before=1, time_hhmm='23:30', timezone='Asia/Tokyo')),
    (1440, dict(days_before=1, time_hhmm='00:00', timezone='Asia/Tokyo')),
    (1500, dict(days_before=2, time_hhmm='23:00', timezone='Asia/Tokyo')),
])
def test_all_day_override_minute_conversion_and_deduplication(minutes, expected):
    reminders = dict(reminders=dict(overrides=[dict(method='popup', minutes=minutes),
        dict(method='email', minutes=minutes), dict(method='unsupported', minutes=20)]))
    assert json.loads(service.reminder_specs(reminders, [], True, 'Asia/Tokyo')) == [expected]
    assert json.loads(service.reminder_specs({'reminders': {}}, [], True, 'UTC')) == []


@pytest.mark.parametrize('started,expected', [(False, 1), (True, 0)])
def test_late_google_sync_catchup_only_before_start(google, started, expected):
    client, fake = google
    start = NOW - 1 if started else NOW + 600
    fake.items = [timed(start=start, end=start + 3600)]
    assert connect(google).status_code == 200
    manager = Mock(settings=client.app.state.settings)
    evaluate_and_dispatch(client.app.state.engine, manager, NOW, Mock())
    assert manager.broadcast_from_thread.call_count == expected
    evaluate_and_dispatch(client.app.state.engine, manager, NOW + 1, Mock())
    assert manager.broadcast_from_thread.call_count == expected


def test_disconnect_device_timezone_sets_all_day_started_boundary(google):
    client, fake = google
    fake.items = [all_day('jan5'), all_day('jan6', '2027-01-06', '2027-01-07'),
                  all_day('jan7', '2027-01-07', '2027-01-08')]
    assert connect(google).status_code == 200
    with immediate_transaction(client.app.state.engine) as db:
        service.disconnect_google_account(db, user_id(client), device_timezone='Asia/Tokyo',
                                          now_utc=MIDNIGHT + 15 * 3600 + 1800)
    assert {r.external_event_id for r in events(client)} == {'jan5', 'jan6'}


def test_next_day_reconnect_updates_boundary_and_clips_deleted_cross_midnight(google, monkeypatch):
    client, fake = google
    fake.items = [timed('cross', NOW - 3600, NOW + 15 * 3600)]
    primary = connect(google).json()['calendars'][0]
    original, = events(client)
    assert client.post(BASE + '/disconnect').status_code == 200
    monkeypatch.setattr(service, 'now_seconds', lambda: NOW + 86400)
    fake.items = []
    assert connect(google).status_code == 200
    saved, = events(client)
    assert saved.id == original.id and saved.end_at == MIDNIGHT + 86400
    with read_session(client.app.state.engine) as db:
        state = db.get(GoogleSyncState, primary['id'])
        assert state.sync_start_at == MIDNIGHT + 86400 and state.sync_start_date == '2027-01-06'


def test_user_isolation(google):
    client, _ = google
    assert connect(google).status_code == 200
    with immediate_transaction(client.app.state.engine) as db:
        other = User(id=new_id(), username='other', password_hash='unused', created_at=1, updated_at=1)
        db.add(other)
        db.flush()
        result = service.status(db, other.id, client.app.state.settings)
        assert not result['connected'] and result['calendars'] == []
        with pytest.raises(HTTPException) as error:
            service.sync_user_calendars(db, other.id, client.app.state.settings, client.app.state.google_client)
        assert error.value.status_code == 404


def test_stdlib_client_rejects_malformed_response(monkeypatch):
    for payload in (b'invalid json', b'[]'):
        monkeypatch.setattr(service.request, 'urlopen', lambda *args, **kwargs: io.BytesIO(payload))
        with pytest.raises(service.GoogleApiError):
            service.GoogleCalendarClient().list_events('token', 'calendar')


@pytest.mark.parametrize('entrypoint', ['manual', 'scheduled', 'callback'])
def test_google_http_does_not_block_todo_writes(google, entrypoint):
    client, fake = google
    assert connect(google).status_code == 200
    blocked, release = Event(), Event()
    original = fake.list_events
    def list_events(*args, **kwargs):
        blocked.set()
        assert release.wait(timeout=10), 'test did not release Google HTTP request'
        return original(*args, **kwargs)
    fake.list_events = list_events
    def synchronize():
        if entrypoint == 'callback':
            return connect(google)
        if entrypoint == 'scheduled':
            return service.sync_due_google_calendars(client.app.state.engine, Mock(),
                client.app.state.settings, fake, NOW + 300)
        return client.post(BASE + '/sync')
    with ThreadPoolExecutor(max_workers=2) as pool:
        syncing = pool.submit(synchronize)
        try:
            assert blocked.wait(timeout=5)
            writing = pool.submit(client.post, '/api/v1/todos', json={'title': 'Write during Google HTTP'})
            response = writing.result(timeout=2)
            assert response.status_code == 201, response.text
            assert not syncing.done(), 'Google request should remain blocked while the todo commits'
        finally:
            release.set()
        result = syncing.result(timeout=5)
    if entrypoint != 'scheduled':
        assert result.status_code == 200, result.text


@pytest.mark.parametrize('entrypoint', ['manual', 'scheduled', 'callback'])
def test_all_google_http_runs_after_read_sessions_close(google, entrypoint):
    client, fake = google
    assert connect(google).status_code == 200
    engine = client.app.state.engine
    with immediate_transaction(engine) as db:
        db.scalar(select(GoogleAccount)).token_expires_at = NOW
    checked_out = set()
    calls = []
    def checkout(connection, record, proxy):
        checked_out.add(id(connection))
    def checkin(connection, record):
        checked_out.discard(id(connection))
    for name in ('exchange_code', 'list_calendars', 'refresh_access_token', 'list_events'):
        original = getattr(fake, name)
        def checked(*args, _name=name, _original=original, **kwargs):
            assert not checked_out, f'{_name} ran with an open SQLite connection'
            calls.append(_name)
            return _original(*args, **kwargs)
        setattr(fake, name, checked)
    sql_event.listen(engine, 'checkout', checkout)
    sql_event.listen(engine, 'checkin', checkin)
    try:
        if entrypoint == 'callback':
            assert connect(google).status_code == 200
            assert 'exchange_code' in calls
        elif entrypoint == 'scheduled':
            service.sync_due_google_calendars(engine, Mock(), client.app.state.settings, fake, NOW + 300)
        else:
            assert sync(client)['synced_calendars'] == 1
        assert 'list_calendars' in calls and 'list_events' in calls
        if entrypoint != 'callback':
            assert 'refresh_access_token' in calls
    finally:
        sql_event.remove(engine, 'checkout', checkout)
        sql_event.remove(engine, 'checkin', checkin)


@pytest.mark.parametrize('change', ['disconnect', 'deselect', 'sync_state'])
def test_sync_discards_google_results_after_concurrent_state_change(google, change):
    client, fake = google
    primary = connect(google).json()['calendars'][0]
    fake.items = [timed(summary='Stale network result')]
    original = fake.list_events
    def changing(*args, **kwargs):
        with immediate_transaction(client.app.state.engine) as db:
            if change == 'disconnect':
                service.disconnect_google_account(db, user_id(client), now_utc=NOW + 1)
            elif change == 'deselect':
                service.apply_google_calendar_selection(db, user_id(client),
                    db.get(Calendar, primary['id']), False, now_utc=NOW + 1)
            else:
                db.get(GoogleSyncState, primary['id']).sync_token = 'newer-token'
        return original(*args, **kwargs)
    fake.list_events = changing
    assert sync(client)['synced_calendars'] == 0
    assert all(r.title != 'Stale network result' for r in events(client))
    if change == 'sync_state':
        with read_session(client.app.state.engine) as db:
            assert db.get(GoogleSyncState, primary['id']).sync_token == 'newer-token'


def test_google_shortened_meeting_skips_snooze_after_new_end(google, monkeypatch):
    client, fake = google
    fake.items = [timed(end=NOW + 4 * 3600)]  # 14:00 to 16:00
    assert connect(google).status_code == 200
    manager = Mock(settings=client.app.state.settings)
    evaluate_and_dispatch(client.app.state.engine, manager, NOW + 5400, Mock())
    first = manager.broadcast_from_thread.call_args.args[1]
    monkeypatch.setattr('app.services.calendar_reminder_service.now_seconds', lambda: NOW + 5400)
    response = client.post('/api/v1/calendar/reminders/' + first['reminder_id'] + '/snooze',
        json={'snooze_until': service.timestamp(NOW + 3 * 3600)})
    assert response.status_code == 201, response.text
    snoozed = response.json()
    fake.items = [timed(end=NOW + 9000)]  # 14:30
    assert sync(client)['synced_calendars'] == 1
    with read_session(client.app.state.engine) as db:
        assert db.get(CalendarReminder, snoozed['id']).occurrence_end_at == NOW + 9000
    evaluate_and_dispatch(client.app.state.engine, manager, NOW + 3 * 3600, Mock())
    assert manager.broadcast_from_thread.call_count == 1
    with read_session(client.app.state.engine) as db:
        assert db.get(CalendarReminder, snoozed['id']).status == 'skipped'


@pytest.mark.parametrize('timezone_source', ['calendar_list', 'event_list'])
def test_import_all_day_reminders_use_google_calendar_timezone(google, timezone_source):
    client, fake = google
    fake.items = [all_day()]
    if timezone_source == 'calendar_list':
        fake.calendars[0]['timeZone'] = 'America/New_York'
    else:
        original = fake.list_events
        def in_new_york(*args, **kwargs):
            return dict(**original(*args, **kwargs), timeZone='America/New_York')
        fake.list_events = in_new_york
    assert connect(google, 'Asia/Hong_Kong').status_code == 200
    row, = events(client)
    assert row.event_timezone == 'America/New_York'
    assert json.loads(row.reminders_json) == [dict(days_before=1, time_hhmm='18:00', timezone='America/New_York')]


def test_google_all_day_shortened_end_updates_pending_reminders(google):
    client, fake = google
    fake.calendars[0]['timeZone'] = 'America/New_York'
    fake.items = [all_day(end='2027-01-08')]
    assert connect(google, 'Asia/Hong_Kong').status_code == 200
    row, = events(client)
    reminder_id = add_pending(client, row)
    fake.items = [all_day(end='2027-01-06')]
    assert sync(client)['synced_calendars'] == 1
    expected_end = service.parse_instant('2027-01-06T00:00:00-05:00')
    with read_session(client.app.state.engine) as db:
        reminder = db.get(CalendarReminder, reminder_id)
        assert reminder.status == 'pending'
        assert reminder.occurrence_end_at == expected_end



def test_oauth_does_not_overwrite_disconnect_during_http(google):
    client, fake = google
    assert connect(google).status_code == 200
    original = fake.exchange_code
    def disconnect_during_exchange(*args):
        with immediate_transaction(client.app.state.engine) as db:
            service.disconnect_google_account(db, user_id(client), now_utc=NOW + 1)
        return original(*args)
    fake.exchange_code = disconnect_during_exchange
    response = connect(google)
    assert response.status_code == 409, response.text
    assert not client.get(BASE + '/status').json()['connected']
    assert client.app.state.google_oauth_states == {}


def test_google_broadcasts_after_commit(google):
    client, fake = google
    observed = []
    def broadcast(user, payload):
        with read_session(client.app.state.engine) as db:
            account = db.scalar(select(GoogleAccount))
            state = db.scalar(select(GoogleSyncState).where(GoogleSyncState.sync_token.is_not(None)))
            assert account.disconnected_at is None
            assert state.sync_token == 'next-token'
            assert db.scalar(select(CalendarEvent.title)) == fake.items[0]['summary']
        observed.append(payload['reason'])
    client.app.state.ws_manager.broadcast_from_thread.side_effect = broadcast
    assert connect(google).status_code == 200
    fake.items[0]['summary'] = 'Committed sync'
    assert sync(client)['synced_calendars'] == 1
    assert observed == ['google.connected', 'google.synced']
