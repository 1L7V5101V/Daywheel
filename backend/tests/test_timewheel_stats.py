from datetime import datetime

import pytest
from sqlalchemy import select

from app.db.session import immediate_transaction
from app.models import ActivityCategory, ActivityRecord, ActivityType, User, UserSettings
from app.services.timewheel_stats import ALL_COLOR, UNRECORDED_COLOR

BASE = '/api/v1/timewheel'


def seconds(value):
    return int(datetime.fromisoformat(value.replace('Z', '+00:00')).timestamp())


@pytest.fixture
def stats(logged_in, monkeypatch):
    clock = [seconds('2026-11-28T12:00:00Z')]
    monkeypatch.setattr('app.services.timewheel_stats.now_seconds', lambda: clock[0])
    monkeypatch.setattr('app.services.timewheel_service.now_seconds', lambda: clock[0])
    categories = logged_in.get(BASE + '/categories').json()['categories']
    return logged_in, clock, categories


def create(client, type_id, start, end):
    response = client.post(BASE + '/records', json=dict(
        activity_type_id=type_id, is_unrecorded=type_id is None, start_at=start, end_at=end))
    assert response.status_code == 201, response.text
    return response.json()


def month(client, value='2026-11', tz='UTC'):
    response = client.get(BASE + '/stats/month', params=dict(month=value, tz=tz))
    assert response.status_code == 200, response.text
    return response.json()


def heatmap(client, start='2026-11-01', end='2026-11-30', **params):
    response = client.get(BASE + '/stats/heatmap', params={'from': start, 'to': end, **params})
    assert response.status_code == 200, response.text
    return response.json()


def test_timezone_resplits_without_changing_duration(stats):
    client, _, categories = stats
    activity = categories[0]['types'][0]['id']
    create(client, activity, '2026-11-02T14:30:00Z', '2026-11-02T17:30:00Z')
    for tz, expected in [('Asia/Hong_Kong', [5400, 5400]), ('Asia/Tokyo', [1800, 9000])]:
        result = month(client, tz=tz)
        assert result['tz'] == tz
        assert [d['recorded_seconds'] for d in result['days'][1:3]] == expected
        assert sum(d['recorded_seconds'] for d in result['days']) == 10800
        segments = [s for d in result['days'] for s in d['segments'] if s['kind'] == 'activity']
        assert segments[0]['end_offset_seconds'] == 86400
        assert segments[1]['start_offset_seconds'] == 0
        h = heatmap(client, tz=tz)
        assert [d['duration_seconds'] for d in h['days'][1:3]] == expected
        assert h['summary']['total_seconds'] == 10800


@pytest.mark.parametrize('day,duration', [('2026-03-08', 23*3600), ('2026-11-01', 25*3600)])
def test_dst_day_lengths_and_seconds_conservation(stats, day, duration):
    client, clock, categories = stats
    clock[0] = seconds('2026-12-01T00:00:00Z')
    from zoneinfo import ZoneInfo
    from datetime import date, time, timedelta
    local = date.fromisoformat(day)
    zone = ZoneInfo('America/New_York')
    a = datetime.combine(local, time.min, zone)
    b = datetime.combine(local+timedelta(days=1), time.min, zone)
    create(client, categories[0]['types'][0]['id'], a.isoformat(), b.isoformat())
    d = next(d for d in month(client, day[:7], 'America/New_York')['days'] if d['date'] == day)
    assert d['day_duration_seconds'] == d['recorded_seconds'] == duration
    assert d['segments'][0]['start_offset_seconds'] == 0
    assert d['segments'][0]['end_offset_seconds'] == duration
    h = heatmap(client, day, day, tz='America/New_York')
    assert h['summary']['total_seconds'] == duration


def test_grey_explicit_gaps_tail_and_future(stats):
    client, clock, categories = stats
    clock[0] = seconds('2026-11-03T12:00:00Z')
    activity = categories[0]['types'][0]['id']
    create(client, activity, '2026-11-02T10:00:00Z', '2026-11-02T11:00:00Z')
    create(client, None, '2026-11-02T12:00:00Z', '2026-11-02T13:00:00Z')
    create(client, activity, '2026-11-02T14:00:00Z', '2026-11-02T15:00:00Z')
    result = month(client)
    assert result['first_record_start_at'] == '2026-11-02T10:00:00Z'
    assert result['server_now'] == '2026-11-03T12:00:00Z'
    assert result['unrecorded_seconds'] == 24*3600
    assert result['category_totals'][0]['duration_seconds'] == 7200
    before, active, today, future = result['days'][:4]
    assert before['segments'] == future['segments'] == []
    assert active['recorded_seconds'] == 7200
    assert active['unrecorded_seconds'] == 12*3600
    assert today['unrecorded_seconds'] == 12*3600
    assert [(s['start_offset_seconds'], s['end_offset_seconds'], s['kind']) for s in active['segments']] == [
        (36000, 39600, 'activity'), (39600, 50400, 'unrecorded'),
        (50400, 54000, 'activity'), (54000, 86400, 'unrecorded')]
    for d in result['days']:
        assert sum(s['end_offset_seconds']-s['start_offset_seconds'] for s in d['segments']) == d['recorded_seconds']+d['unrecorded_seconds']
        for s in d['segments']:
            if s['kind'] == 'unrecorded':
                assert s['category_id'] is s['activity_type_id'] is None
                assert s['color'] == UNRECORDED_COLOR


@pytest.mark.parametrize('elapsed,expected', [(0, 0), (20, 20), (60, 60), (90, 60), (-10, 0)])
def test_placeholder_clipped_to_now(stats, elapsed, expected):
    client, clock, categories = stats
    start = clock[0]
    response = client.post(BASE + '/records/quick', json={'activity_type_id': categories[0]['types'][0]['id']})
    assert response.status_code == 200
    assert response.json()['is_placeholder']
    clock[0] = start+elapsed
    m = month(client)
    assert sum(d['recorded_seconds'] for d in m['days']) == expected
    h = heatmap(client)
    assert h['summary']['total_seconds'] == expected
    assert h['summary']['average_denominator_days'] == int(expected > 0)
    assert m['unrecorded_seconds'] == max(0, elapsed-60)


def test_design_seven_day_average(stats):
    client, clock, categories = stats
    clock[0] = seconds('2026-11-08T00:00:00Z')
    research = categories[0]['types'][0]['id']
    other = categories[1]['types'][0]['id']
    for day, hours in [(1, 2), (2, 4), (4, 4), (5, 4)]:
        create(client, research, f'2026-11-{day:02d}T00:00:00Z', f'2026-11-{day:02d}T{hours:02d}:00:00Z')
    create(client, None, '2026-11-03T00:00:00Z', '2026-11-04T00:00:00Z')
    create(client, other, '2026-11-06T00:00:00Z', '2026-11-06T01:00:00Z')
    # November 7 is entirely an untreated gap.
    for selection in [dict(type_id=research), dict(category_id=categories[0]['id'])]:
        h = heatmap(client, '2026-11-01', '2026-11-07', **selection)
        assert h['summary'] == dict(total_seconds=14*3600, recorded_days=4,
                                    average_denominator_days=5, daily_average_seconds=2.8*3600)
        assert h['days'][5]['duration_seconds'] == h['days'][6]['duration_seconds'] == 0
        assert h['selection']['color'] == categories[0]['color']
    h = heatmap(client, '2026-10-31', '2026-11-10', type_id=research)
    assert h['summary']['average_denominator_days'] == 5
    assert h['selection']['name'] == categories[0]['types'][0]['name']
    h = heatmap(client)
    assert h['selection'] == dict(kind='all', id=None, name='全部活动', color=ALL_COLOR)
    assert h['summary']['total_seconds'] == 15*3600


def test_archives_and_current_category_join(stats):
    client, _, categories = stats
    old, new = categories[:2]
    activity = old['types'][0]['id']
    create(client, activity, '2026-11-02T00:00:00Z', '2026-11-02T01:00:00Z')
    assert client.post(BASE + '/types/' + activity + '/archive').status_code == 200
    assert month(client)['category_totals'][0]['duration_seconds'] == 3600
    assert client.patch(BASE + '/types/' + activity, json={'category_id': new['id'], 'name': '新活动名'}).status_code == 200
    assert client.patch(BASE + '/categories/' + new['id'], json={'name': '新大类名', 'color': '#112233'}).status_code == 200
    assert client.post(BASE + '/categories/' + new['id'] + '/archive').status_code == 200
    result = month(client)
    assert result['category_totals'] == [dict(category_id=new['id'], name='新大类名', color='#112233', archived=True, duration_seconds=3600)]
    segment = result['days'][1]['segments'][0]
    assert segment['category_id'] == new['id'] and segment['color'] == '#112233'
    assert heatmap(client, category_id=old['id'])['summary']['total_seconds'] == 0
    assert heatmap(client, category_id=new['id'])['summary']['total_seconds'] == 3600
    assert heatmap(client, type_id=activity)['selection'] == dict(kind='type', id=activity, name='新活动名', color='#112233')


def test_category_sort_duration_then_sort_order(stats):
    client, _, categories = stats
    for i, cat in enumerate(categories[:3]):
        create(client, cat['types'][0]['id'], f'2026-11-02T0{i}:00:00Z', f'2026-11-02T0{i}:30:00Z')
        assert client.patch(BASE + '/categories/' + cat['id'], json={'sort_order': -i}).status_code == 200
    create(client, categories[0]['types'][0]['id'], '2026-11-03T00:00:00Z', '2026-11-03T01:00:00Z')
    assert [c['category_id'] for c in month(client)['category_totals']] == [categories[i]['id'] for i in (0, 2, 1)]


def test_empty_deleted_and_persistent_anchor(stats):
    client, _, categories = stats
    result = month(client, '2024-02')
    assert len(result['days']) == 29
    assert result['first_record_start_at'] is None
    assert result['unrecorded_seconds'] == 0 and result['category_totals'] == []
    assert all(not d['segments'] for d in result['days'])
    assert heatmap(client)['summary'] == dict(total_seconds=0, recorded_days=0, average_denominator_days=0, daily_average_seconds=0.0)
    record = create(client, categories[0]['types'][0]['id'], '2026-11-28T10:00:00Z', '2026-11-28T11:00:00Z')
    assert client.delete(BASE + '/records/' + record['id']).status_code == 204
    result = month(client)
    assert result['category_totals'] == [] and result['unrecorded_seconds'] == 7200
    assert heatmap(client)['summary']['average_denominator_days'] == 0
    # Even explicit unrecorded rows cannot create grey time without an anchor.
    with immediate_transaction(client.app.state.engine) as db:
        settings = db.scalar(select(UserSettings))
        settings.first_record_start_at = None
        db.add(ActivityRecord(id='grey', user_id=settings.user_id, is_unrecorded=1,
                              start_at=0, end_at=1795867200, created_at=0, updated_at=0))
    assert month(client)['unrecorded_seconds'] == 0


@pytest.mark.parametrize('scope', ['read', 'write'])
def test_pat_stats_and_unauthenticated(stats, scope):
    client, _, _ = stats
    token = client.post('/api/v1/tokens', json={'name': 'stats', 'scope': scope}).json()['token']
    client.cookies.clear()
    for path, params in [('/stats/month', {'month': '2026-11'}),
                         ('/stats/heatmap', {'from': '2026-11-01', 'to': '2026-11-30'})]:
        assert client.get(BASE + path, params=params).status_code == 401
        response = client.get(BASE + path, params=params, headers={'Authorization': 'Bearer ' + token})
        assert response.status_code == 200, response.text


@pytest.mark.parametrize('value', ['2026-1', '2026-00', '2026-13', '0000-01', '2026-02-01', '9999-12', 'abcd-ef'])
def test_invalid_month(stats, value):
    assert stats[0].get(BASE + '/stats/month', params={'month': value}).status_code == 400


@pytest.mark.parametrize('tz', ['Invalid/Timezone', '', '../UTC'])
def test_invalid_timezone(stats, tz):
    client, _, _ = stats
    assert client.get(BASE + '/stats/month', params={'month': '2026-11', 'tz': tz}).status_code == 400
    assert client.get(BASE + '/stats/heatmap', params={'from': '2026-11-01', 'to': '2026-11-02', 'tz': tz}).status_code == 400


@pytest.mark.parametrize('start,end', [('2026-02-30', '2026-03-01'), ('2026-1-01', '2026-11-01'),
                                       ('2026-11-03', '2026-11-02'), ('2026-11-01', 'bad'),
                                       ('2020-01-01', '2040-01-01'), ('9999-12-31', '9999-12-31')])
def test_invalid_heatmap_range(stats, start, end):
    assert stats[0].get(BASE + '/stats/heatmap', params={'from': start, 'to': end}).status_code == 400


def test_selection_validation_and_user_isolation(stats):
    client, _, categories = stats
    params = {'from': '2026-11-01', 'to': '2026-11-30'}
    assert client.get(BASE + '/stats/heatmap', params={**params, 'category_id': categories[0]['id'], 'type_id': categories[0]['types'][0]['id']}).status_code == 400
    with immediate_transaction(client.app.state.engine) as db:
        db.add(User(id='other', username='other', password_hash='unused', created_at=0, updated_at=0))
        db.flush()
        db.add(ActivityCategory(id='foreign-cat', user_id='other', name='private', color='#123456', created_at=0, updated_at=0))
        db.flush()
        db.add(ActivityType(id='foreign-type', user_id='other', category_id='foreign-cat', name='private', created_at=0, updated_at=0))
        db.flush()
        db.add(ActivityRecord(id='foreign-record', user_id='other', activity_type_id='foreign-type',
                              start_at=seconds('2026-11-01T00:00:00Z'), end_at=seconds('2026-11-02T00:00:00Z'), created_at=0, updated_at=0))
    for key, value in [('category_id', 'missing'), ('type_id', 'missing'), ('category_id', 'foreign-cat'), ('type_id', 'foreign-type')]:
        assert client.get(BASE + '/stats/heatmap', params={**params, key: value}).status_code == 404
    assert month(client)['category_totals'] == []
    assert heatmap(client)['summary']['total_seconds'] == 0
