"""Read-only planned/actual comparison, interval unions and local-day boundaries."""
from datetime import date, datetime, time, timedelta
from uuid import uuid4
from zoneinfo import ZoneInfo

import pytest
from fastapi import HTTPException
from sqlalchemy import select

from app.db.session import immediate_transaction, read_session
from app.models import ActivityCategory, ActivityRecord, ActivityType, Calendar, CalendarEvent, User
from app.services import calendar_comparison, google_calendar_service

BASE = '/api/v1/calendar'
METRICS = ('planned_seconds', 'actual_recorded_seconds', 'overlap_recorded_seconds',
           'unplanned_actual_seconds', 'elapsed_planned_seconds')


def seconds(value):
    return int(datetime.fromisoformat(value.replace('Z', '+00:00')).timestamp())


@pytest.fixture
def comparison(logged_in, monkeypatch):
    clock = [seconds('2026-01-05T13:00:00Z')]
    monkeypatch.setattr(calendar_comparison, 'now_seconds', lambda: clock[0])
    categories = logged_in.get('/api/v1/timewheel/categories').json()['categories']
    return logged_in, clock, categories


def event(client, start='2026-01-05T10:00:00Z', end='2026-01-05T11:00:00Z', **patch):
    response = client.post(BASE + '/events', json={
        'title': 'Meeting', 'start_at': start, 'end_at': end, 'event_timezone': 'UTC', **patch})
    assert response.status_code == 201, response.text
    return response.json()


def all_day(client, start='2026-01-05', end='2026-01-05', **patch):
    response = client.post(BASE + '/events', json=dict(
        title='Holiday', is_all_day=True, start_date=start, end_date=end, **patch))
    assert response.status_code == 201, response.text
    return response.json()


def actual(client, activity, start, end, **patch):
    with immediate_transaction(client.app.state.engine) as db:
        user_id = db.scalar(select(User.id))
        row = ActivityRecord(id=str(uuid4()), user_id=user_id, activity_type_id=activity,
                             start_at=seconds(start), end_at=seconds(end),
                             created_at=1, updated_at=1, **patch)
        db.add(row)
        return row.id


def compare(client, **params):
    params = {key: value for key, value in {'date': '2026-01-05', 'tz': 'UTC', **params}.items() if value is not None}
    response = client.get(BASE + '/comparison', params=params)
    assert response.status_code == 200, response.text
    return response.json()


def snapshot(client):
    with read_session(client.app.state.engine) as db:
        return {model.__tablename__: [tuple(getattr(row, col.name) for col in model.__table__.columns)
                                     for row in db.scalars(select(model).order_by(model.id))]
                for model in (ActivityRecord, CalendarEvent)}


def test_interval_helpers_merge_intersect_and_union_duration():
    left = [(30, 40), (10, 20), (15, 35), (50, 50), (60, 55)]
    original = list(left)
    assert calendar_comparison.merge_intervals(left) == [(10, 40)]
    assert left == original
    assert calendar_comparison.intersect_intervals([(0, 20), (10, 30)], [(5, 15), (25, 40)]) == [(5, 15), (25, 30)]
    assert calendar_comparison.intersect_intervals([(0, 10)], [(10, 20)]) == []
    assert calendar_comparison.interval_duration([(0, 20), (10, 30)]) == 30
    assert calendar_comparison.merge_intervals([]) == []
    assert calendar_comparison.interval_duration([]) == 0


def test_single_day_union_coverage_and_read_only(comparison):
    client, _, categories = comparison
    first = event(client)
    second = event(client, start='2026-01-05T10:30:00Z', end='2026-01-05T11:30:00Z')
    activity = categories[0]['types'][0]['id']
    actual(client, activity, '2026-01-05T10:00:00Z', '2026-01-05T11:30:00Z')
    actual(client, activity, '2026-01-05T12:00:00Z', '2026-01-05T12:30:00Z')
    before = snapshot(client)
    result = compare(client)
    assert snapshot(client) == before
    assert result['from_date'] == result['to_date'] == '2026-01-05'
    assert result['tz'] == 'UTC' and result['server_now'] == '2026-01-05T13:00:00Z'
    assert result['summary'] == dict(planned_event_count=2, all_day_event_count=0,
        planned_seconds=5400, actual_recorded_seconds=7200, overlap_recorded_seconds=5400,
        unplanned_actual_seconds=1800, elapsed_planned_seconds=5400, coverage_ratio=1.0)
    day = result['days'][0]
    for key in (*METRICS, 'coverage_ratio'):
        assert day[key] == result['summary'][key]
    assert day['all_day_events'] == []
    assert [item['event_id'] for item in day['timed_items']] == [first['id'], second['id']]
    assert all(item['recorded_during_seconds'] == 3600 and item['unrecorded_during_seconds'] == 0
               and item['status'] == 'completed_recorded' for item in day['timed_items'])
    assert day['coverage_ratio'] <= 1.0


def test_breakdown_aggregates_types_and_sorts_by_duration_then_name(comparison):
    client, _, categories = comparison
    row = event(client, end='2026-01-05T12:00:00Z')
    category = categories[0]
    with immediate_transaction(client.app.state.engine) as db:
        user_id = db.scalar(select(User.id))
        for name in ['Alpha', 'Beta', 'Gamma']:
            db.add(ActivityType(id=name, user_id=user_id, category_id=category['id'],
                                name=name, created_at=1, updated_at=1))
    for activity, start, end in [
        ('Beta', '10:00', '10:15'), ('Alpha', '10:15', '10:45'),
        ('Beta', '10:45', '11:00'), ('Gamma', '11:00', '12:00')]:
        actual(client, activity, f'2026-01-05T{start}:00Z', f'2026-01-05T{end}:00Z')
    item = compare(client)['days'][0]['timed_items'][0]
    assert item['event_id'] == row['id']
    assert item['recorded_during_seconds'] == sum(part['seconds'] for part in item['breakdown']) == 7200
    assert item['breakdown'] == [dict(activity_type_id=name, activity_type_name=name,
        category_id=category['id'], category_name=category['name'], color=category['color'], seconds=duration)
        for name, duration in [('Gamma', 3600), ('Alpha', 1800), ('Beta', 1800)]]


def test_one_actual_spans_two_events_and_unplanned_actual(comparison):
    client, clock, categories = comparison
    clock[0] = seconds('2026-01-05T15:00:00Z')
    event(client)
    event(client, start='2026-01-05T11:00:00Z', end='2026-01-05T12:00:00Z')
    activity = categories[0]['types'][0]['id']
    actual(client, activity, '2026-01-05T10:30:00Z', '2026-01-05T11:30:00Z')
    actual(client, activity, '2026-01-05T13:00:00Z', '2026-01-05T14:00:00Z')
    result = compare(client)
    assert [item['recorded_during_seconds'] for item in result['days'][0]['timed_items']] == [1800, 1800]
    assert result['summary'] == dict(planned_event_count=2, all_day_event_count=0,
        planned_seconds=7200, actual_recorded_seconds=7200, overlap_recorded_seconds=3600,
        unplanned_actual_seconds=3600, elapsed_planned_seconds=7200, coverage_ratio=0.5)


def test_actual_union_prevents_double_counting_event_coverage(comparison):
    client, _, categories = comparison
    event(client)
    activity = categories[0]['types'][0]['id']
    # Even if overlapping rows enter through older data, coverage is an interval union.
    actual(client, activity, '2026-01-05T10:00:00Z', '2026-01-05T10:45:00Z')
    actual(client, activity, '2026-01-05T10:30:00Z', '2026-01-05T11:00:00Z')
    result = compare(client)
    summary = result['summary']
    assert summary['actual_recorded_seconds'] == 4500
    assert summary['overlap_recorded_seconds'] == summary['planned_seconds'] == 3600
    assert summary['unplanned_actual_seconds'] == 900 and summary['coverage_ratio'] == 1.0
    assert result['days'][0]['timed_items'][0]['recorded_during_seconds'] == 3600


def test_multi_day_clips_records_and_events_and_counts_all_day_per_day(comparison):
    client, clock, categories = comparison
    clock[0] = seconds('2026-01-07T12:00:00Z')
    planned = event(client, start='2026-01-05T23:00:00Z', end='2026-01-06T01:00:00Z')
    holiday = all_day(client, end='2026-01-06')
    actual(client, categories[0]['types'][0]['id'], '2026-01-05T23:30:00Z', '2026-01-06T00:30:00Z')
    result = compare(client, date=None, from_date='2026-01-05', to_date='2026-01-06')
    assert [day['date'] for day in result['days']] == ['2026-01-05', '2026-01-06']
    for day in result['days']:
        assert day['planned_seconds'] == day['elapsed_planned_seconds'] == 3600
        assert day['actual_recorded_seconds'] == day['overlap_recorded_seconds'] == 1800
        assert day['unplanned_actual_seconds'] == 0 and day['coverage_ratio'] == 0.5
        item = day['timed_items'][0]
        assert item['event_id'] == planned['id'] and item['occurrence_date'] == '2026-01-05'
        assert item['start_at'] == '2026-01-05T23:00:00Z' and item['end_at'] == '2026-01-06T01:00:00Z'
        assert day['all_day_events'][0]['event_id'] == holiday['id']
        assert day['all_day_events'][0]['start_date'] == '2026-01-05'
        assert day['all_day_events'][0]['end_date'] == '2026-01-06'
    assert result['days'][0]['timed_items'][0]['clipped_end_at'] == '2026-01-06T00:00:00Z'
    assert result['days'][1]['timed_items'][0]['clipped_start_at'] == '2026-01-06T00:00:00Z'
    assert result['summary']['planned_event_count'] == result['summary']['all_day_event_count'] == 2
    for key in METRICS:
        assert result['summary'][key] == sum(day[key] for day in result['days'])


def test_default_today_uses_primary_timezone_and_server_clock(comparison):
    client, clock, _ = comparison
    clock[0] = seconds('2026-01-05T18:00:00Z')
    assert client.patch('/api/v1/settings', json={'primary_timezone': 'Asia/Hong_Kong'}).status_code == 200
    event(client, start='2026-01-05T17:00:00Z', end='2026-01-05T18:00:00Z')
    response = client.get(BASE + '/comparison')
    assert response.status_code == 200, response.text
    result = response.json()
    assert result['from_date'] == result['to_date'] == result['days'][0]['date'] == '2026-01-06'
    assert result['tz'] == 'Asia/Hong_Kong'
    assert result['summary']['planned_seconds'] == 3600
    assert result['summary']['coverage_ratio'] == 0.0


@pytest.mark.parametrize('now,status,elapsed', [
    ('2026-01-05T09:59:59Z', 'upcoming', 0),
    ('2026-01-05T10:00:00Z', 'in_progress', 0),
    ('2026-01-05T10:30:00Z', 'in_progress', 1800),
    ('2026-01-05T11:00:00Z', 'completed_unrecorded', 3600),
])
def test_status_and_elapsed_boundaries(comparison, now, status, elapsed):
    client, clock, _ = comparison
    clock[0] = seconds(now)
    event(client)
    result = compare(client)
    item = result['days'][0]['timed_items'][0]
    assert item['status'] == status and item['elapsed_seconds'] == elapsed
    assert item['unrecorded_during_seconds'] == elapsed and item['breakdown'] == []
    assert result['summary']['elapsed_planned_seconds'] == elapsed
    assert result['summary']['coverage_ratio'] == (0.0 if elapsed else None)


@pytest.mark.parametrize('now,recorded', [
    ('2026-01-05T09:59:59Z', 0), ('2026-01-05T10:00:00Z', 0), ('2026-01-05T10:30:00Z', 1800),
    ('2026-01-05T12:30:00Z', 3600),
])
def test_placeholder_truncation_unrecorded_and_deleted_rows(comparison, now, recorded):
    client, clock, categories = comparison
    clock[0] = seconds(now)
    event(client, end='2026-01-05T12:00:00Z')
    activity = categories[0]['types'][0]['id']
    actual(client, activity, '2026-01-05T10:00:00Z', '2026-01-05T11:00:00Z', is_placeholder=1)
    actual(client, None, '2026-01-05T11:00:00Z', '2026-01-05T12:00:00Z', is_unrecorded=1)
    actual(client, activity, '2026-01-05T09:00:00Z', '2026-01-05T10:00:00Z', deleted_at=1)
    actual(client, activity, '2026-01-05T14:00:00Z', '2026-01-05T14:01:00Z', is_placeholder=1)
    before = snapshot(client)
    result = compare(client)
    assert snapshot(client) == before
    assert result['summary']['actual_recorded_seconds'] == recorded
    item = result['days'][0]['timed_items'][0]
    assert item['recorded_during_seconds'] == recorded
    assert sum(part['seconds'] for part in item['breakdown']) == recorded
    assert item['unrecorded_during_seconds'] == max(0, item['elapsed_seconds'] - recorded)


def test_display_visibility_clips_timed_and_all_day_without_changing_originals(comparison):
    client, clock, categories = comparison
    clock[0] = seconds('2026-01-07T12:00:00Z')
    timed = event(client, start='2026-01-04T22:00:00Z', end='2026-01-06T02:00:00Z')
    holiday = all_day(client, start='2026-01-04', end='2026-01-06')
    with immediate_transaction(client.app.state.engine) as db:
        row = db.get(CalendarEvent, timed['id'])
        row.display_from_at = seconds('2026-01-05T10:30:00Z')
        row.display_from_date = '2026-01-05'
        db.get(CalendarEvent, holiday['id']).display_from_date = '2026-01-05'
    actual(client, categories[0]['types'][0]['id'], '2026-01-05T10:00:00Z', '2026-01-05T11:00:00Z')
    result = compare(client, date=None, from_date='2026-01-04', to_date='2026-01-06')
    assert result['days'][0]['timed_items'] == result['days'][0]['all_day_events'] == []
    first, second = result['days'][1:]
    item = first['timed_items'][0]
    assert item['start_at'] == '2026-01-04T22:00:00Z' and item['end_at'] == '2026-01-06T02:00:00Z'
    assert item['clipped_start_at'] == '2026-01-05T10:30:00Z'
    assert item['clipped_end_at'] == '2026-01-06T00:00:00Z'
    assert item['planned_seconds'] == 13.5 * 3600
    assert item['recorded_during_seconds'] == 1800
    assert first['actual_recorded_seconds'] == 3600 and first['unplanned_actual_seconds'] == 1800
    assert second['timed_items'][0]['planned_seconds'] == 7200
    assert len(first['all_day_events']) == len(second['all_day_events']) == 1


def test_timed_display_from_date_alone_hides_previous_days(comparison):
    client, clock, _ = comparison
    clock[0] = seconds('2026-01-07T12:00:00Z')
    row = event(client, start='2026-01-04T22:00:00Z', end='2026-01-05T02:00:00Z')
    with immediate_transaction(client.app.state.engine) as db:
        db.get(CalendarEvent, row['id']).display_from_date = '2026-01-05'
    result = compare(client, date=None, from_date='2026-01-04', to_date='2026-01-05')
    assert result['days'][0]['timed_items'] == []
    assert result['days'][1]['planned_seconds'] == 7200


def test_calendar_selection_filter_and_imported_metadata(comparison, monkeypatch):
    client, clock, categories = comparison
    clock[0] = seconds('2026-01-05T12:00:00Z')
    monkeypatch.setattr(google_calendar_service, 'now_seconds', lambda: clock[0])
    local = event(client, start='2026-01-05T09:00:00Z', end='2026-01-05T11:00:00Z')
    local_extra = event(client, title='Local Extra', start='2026-01-05T13:00:00Z', end='2026-01-05T14:00:00Z')
    imported = event(client, title='Imported', color='#112233',
                     start='2026-01-05T09:00:00Z', end='2026-01-05T11:00:00Z')
    future_google = event(client, title='Future Google', color='#223344',
                          start='2026-01-05T15:00:00Z', end='2026-01-05T16:00:00Z')
    with immediate_transaction(client.app.state.engine) as db:
        user_id = db.scalar(select(User.id))
        db.add(Calendar(id='local-2', user_id=user_id, source_type='local', name='Local Secondary',
                        color='#778899', is_selected=1, read_only=0, external_id=None,
                        created_at=1, updated_at=1))
        db.add(Calendar(id='google', user_id=user_id, source_type='google', name='Google Work',
                        color='#445566', is_selected=1, read_only=1, external_id='google-work',
                        created_at=1, updated_at=1))
        db.flush()
        db.get(CalendarEvent, local_extra['id']).calendar_id = 'local-2'
        db.get(CalendarEvent, imported['id']).calendar_id = 'google'
        db.get(CalendarEvent, future_google['id']).calendar_id = 'google'
    actual(client, categories[0]['types'][0]['id'], '2026-01-05T10:00:00Z', '2026-01-05T11:00:00Z')
    result = compare(client, calendar_id='google')
    item = result['days'][0]['timed_items'][0]
    assert item['event_id'] == imported['id'] and item['calendar_id'] == 'google'
    assert item['calendar_name'] == 'Google Work' and item['color'] == '#112233'
    assert item['read_only'] is True and item['is_recurring'] is False
    assert result['summary']['planned_event_count'] == 2
    assert len(compare(client)['days'][0]['timed_items']) == 4
    assert client.patch(BASE + '/calendars/google', json={'is_selected': False}).status_code == 200
    assert [row['event_id'] for row in compare(client)['days'][0]['timed_items']] == [
        imported['id'], local['id'], local_extra['id']]
    retained = compare(client, calendar_id='google')
    assert [row['event_id'] for row in retained['days'][0]['timed_items']] == [imported['id']]
    assert client.patch(BASE + '/calendars/local-2', json={'is_selected': False}).status_code == 200
    assert [row['event_id'] for row in compare(client)['days'][0]['timed_items']] == [imported['id'], local['id']]
    for calendar_id in ['local-2', 'missing']:
        filtered = compare(client, calendar_id=calendar_id)
        assert filtered['days'][0]['timed_items'] == []
        assert filtered['summary']['planned_seconds'] == filtered['summary']['overlap_recorded_seconds'] == 0
        assert filtered['summary']['actual_recorded_seconds'] == filtered['summary']['unplanned_actual_seconds'] == 3600


def test_recurrence_expansion_and_exception_reuse(comparison):
    client, clock, _ = comparison
    clock[0] = seconds('2026-01-09T12:00:00Z')
    master = event(client, recurrence={'freq': 'daily', 'end_type': 'count', 'count': 3})
    changed = client.patch(BASE + '/events/' + master['id'], json={
        'scope': 'single', 'occurrence_date': '2026-01-06', 'title': 'Moved',
        'start_at': '2026-01-06T12:00:00Z', 'end_at': '2026-01-06T13:00:00Z'})
    assert changed.status_code == 200, changed.text
    result = compare(client, date=None, from_date='2026-01-05', to_date='2026-01-07')
    items = [day['timed_items'][0] for day in result['days']]
    assert [item['occurrence_date'] for item in items] == ['2026-01-05', '2026-01-06', '2026-01-07']
    assert all(item['is_recurring'] for item in items)
    assert items[1]['title'] == 'Moved' and items[1]['event_id'] == changed.json()['id']
    assert result['summary']['planned_event_count'] == 3 and result['summary']['planned_seconds'] == 10800


@pytest.mark.parametrize('day,duration', [('2026-03-08', 23*3600), ('2026-11-01', 25*3600)])
def test_dst_local_days_partition_exact_utc_seconds(comparison, day, duration):
    client, clock, categories = comparison
    clock[0] = seconds('2026-12-01T00:00:00Z')
    local = date.fromisoformat(day)
    zone = ZoneInfo('America/New_York')
    start = datetime.combine(local, time.min, zone).isoformat()
    end = datetime.combine(local + timedelta(days=1), time.min, zone).isoformat()
    event(client, start=start, end=end, event_timezone='America/New_York')
    actual(client, categories[0]['types'][0]['id'], start, end)
    result = compare(client, date=None, from_date=(local-timedelta(days=1)).isoformat(),
                     to_date=(local+timedelta(days=1)).isoformat(), tz='America/New_York')
    assert result['days'][0]['timed_items'] == result['days'][2]['timed_items'] == []
    middle = result['days'][1]
    assert middle['planned_seconds'] == middle['actual_recorded_seconds'] == duration
    assert middle['overlap_recorded_seconds'] == middle['elapsed_planned_seconds'] == duration
    assert middle['coverage_ratio'] == 1.0
    for key in METRICS:
        assert result['summary'][key] == sum(day[key] for day in result['days'])


def test_timezone_resplits_cross_midnight_and_rounds_coverage(comparison):
    client, clock, categories = comparison
    clock[0] = seconds('2026-01-07T12:00:00Z')
    event(client, start='2026-01-05T15:00:00Z', end='2026-01-05T18:00:00Z')
    actual(client, categories[0]['types'][0]['id'], '2026-01-05T15:30:00Z', '2026-01-05T16:30:00Z')
    result = compare(client, date=None, from_date='2026-01-05', to_date='2026-01-06', tz='Asia/Hong_Kong')
    assert [day['planned_seconds'] for day in result['days']] == [3600, 7200]
    assert [day['overlap_recorded_seconds'] for day in result['days']] == [1800, 1800]
    assert result['summary']['coverage_ratio'] == 0.3333


@pytest.mark.parametrize('params,detail', [
    ({'date': '2026-01-05', 'from_date': '2026-01-05'}, 'Cannot combine date with from_date/to_date'),
    ({'date': '2026-01-05', 'to_date': '2026-01-05'}, 'Cannot combine date with from_date/to_date'),
    ({'from_date': '2026-01-05'}, 'Both from_date and to_date are required'),
    ({'to_date': '2026-01-05'}, 'Both from_date and to_date are required'),
    ({'from_date': '2026-01-06', 'to_date': '2026-01-05'}, None),
    ({'from_date': '2026-01-01', 'to_date': '2026-04-01'}, None),
    ({'tz': 'Invalid/Zone'}, None), ({'tz': ''}, None),
    ({'date': '2026-02-30'}, None), ({'date': '2026-1-05'}, None),
])
def test_invalid_parameters_return_422(comparison, params, detail):
    response = comparison[0].get(BASE + '/comparison', params=params)
    assert response.status_code == 422, response.text
    if detail is not None:
        assert response.json()['detail'] == detail


def test_exact_90_day_range_is_allowed(comparison):
    result = compare(comparison[0], date=None, from_date='2026-01-01', to_date='2026-03-31')
    assert len(result['days']) == 90
    assert result['summary']['coverage_ratio'] is None
    assert result['summary']['planned_event_count'] == result['summary']['actual_recorded_seconds'] == 0


@pytest.mark.parametrize('scope', ['read', 'write'])
def test_pat_read_and_write_scopes_and_authentication(comparison, scope):
    client, _, _ = comparison
    row = event(client)
    token = client.post('/api/v1/tokens', json={'name': 'comparison', 'scope': scope}).json()['token']
    client.cookies.clear()
    assert client.get(BASE + '/comparison', params={'date': '2026-01-05'}).status_code == 401
    response = client.get(BASE + '/comparison', params={'date': '2026-01-05', 'tz': 'UTC'},
                          headers={'Authorization': 'Bearer ' + token})
    assert response.status_code == 200, response.text
    assert response.json()['days'][0]['timed_items'][0]['event_id'] == row['id']


def test_service_validates_timezone_and_uses_injected_now_without_writes(comparison):
    client, _, _ = comparison
    event(client)
    before = snapshot(client)
    with read_session(client.app.state.engine) as db:
        user_id = db.scalar(select(User.id))
        result = calendar_comparison.compare_planned_and_actual(db, user_id,
            now_utc=datetime.fromisoformat('2026-01-05T10:30:00+00:00'), tz='UTC')
        assert result['days'][0]['timed_items'][0]['elapsed_seconds'] == 1800
        assert not db.new and not db.dirty and not db.deleted
        with pytest.raises(HTTPException) as error:
            calendar_comparison.compare_planned_and_actual(db, user_id, tz='Invalid/Zone')
        assert error.value.status_code == 422
    assert snapshot(client) == before


def test_foreign_user_data_is_excluded(comparison):
    client, _, _ = comparison
    with immediate_transaction(client.app.state.engine) as db:
        db.add(User(id='other', username='other', password_hash='unused', created_at=0, updated_at=0))
        db.flush()
        db.add(ActivityCategory(id='foreign-category', user_id='other', name='Private', color='#112233', created_at=0, updated_at=0))
        db.add(Calendar(id='foreign-calendar', user_id='other', source_type='local', name='Private', color='#112233', created_at=0, updated_at=0))
        db.flush()
        db.add(ActivityType(id='foreign-type', user_id='other', category_id='foreign-category', name='Private', created_at=0, updated_at=0))
        db.add(CalendarEvent(id='foreign-event', user_id='other', calendar_id='foreign-calendar', title='Private',
                             start_at=seconds('2026-01-05T10:00:00Z'), end_at=seconds('2026-01-05T11:00:00Z'),
                             created_at=0, updated_at=0))
        db.flush()
        db.add(ActivityRecord(id='foreign-record', user_id='other', activity_type_id='foreign-type',
                              start_at=seconds('2026-01-05T10:00:00Z'), end_at=seconds('2026-01-05T11:00:00Z'),
                              created_at=0, updated_at=0))
    result = compare(client)
    assert result['summary']['planned_event_count'] == result['summary']['actual_recorded_seconds'] == 0
    assert compare(client, calendar_id='foreign-calendar')['days'][0]['timed_items'] == []
