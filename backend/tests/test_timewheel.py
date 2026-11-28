from datetime import datetime, timezone
import pytest
from sqlalchemy import select
from app.db.session import immediate_transaction
from app.models import ActivityRecord, ActivityType, ActivityCategory, User, UserSettings

BASE = '/api/v1/timewheel'
T = 1795867200  # 2026-11-28 12:00 UTC

def iso(seconds):
    return datetime.fromtimestamp(seconds, timezone.utc).isoformat().replace('+00:00', 'Z')

@pytest.fixture
def wheel(logged_in, monkeypatch):
    clock = [T]
    monkeypatch.setattr('app.services.timewheel_service.now_seconds', lambda: clock[0])
    categories = logged_in.get(BASE + '/categories').json()
    types = categories['display_order']
    return logged_in, clock, types[0]['id'], types[1]['id']

def post(client, path, body=None, status=200):
    response = client.post(BASE + path, json=body)
    assert response.status_code == status, response.text
    return response.json() if response.content else None

def create(client, activity, start, end, note=''):
    return post(client, '/records', dict(activity_type_id=activity, is_unrecorded=activity is None, start_at=iso(start), end_at=iso(end), note=note), 201)

def query(client, start=T-100000, end=T+100000):
    response = client.get(BASE + '/records', params={'from': iso(start), 'to': iso(end)})
    assert response.status_code == 200, response.text
    return response.json()

def error(response, code, status=409):
    assert response.status_code == status, response.text
    assert response.json()['detail']['code'] == code
    return response.json()['detail']

def patch(client, id, body):
    response = client.patch(BASE + '/records/' + id, json=body)
    assert response.status_code == 200, response.text
    return response.json()


def test_categories_archive_restore_and_move(wheel):
    client, _, _, _ = wheel
    category = post(client, '/categories', {'name': '研究', 'color': '#AABBCC', 'sort_order': -1}, 201)
    other = post(client, '/categories', {'name': '其他', 'color': '#112233'}, 201)
    cat = category['id']
    a = post(client, '/types', {'name': '实验', 'category_id': cat, 'category_sort_order': 5, 'display_order': -2}, 201)
    b = post(client, '/types', {'name': '计算', 'category_id': cat, 'category_sort_order': 1, 'display_order': -1}, 201)
    response = client.patch(BASE + '/categories/' + cat, json={'name': '科研', 'color': '#445566', 'sort_order': -2})
    assert response.json()['name'] == '科研'
    post(client, '/types/' + a['id'] + '/archive')
    post(client, '/categories/' + cat + '/archive')
    post(client, '/categories/' + cat + '/archive')  # Repeated archive preserves provenance.
    hidden = client.get(BASE + '/categories').json()
    assert cat not in [c['id'] for c in hidden['categories']]
    all_categories = client.get(BASE + '/categories?include_archived=true').json()['categories']
    archived = next(c for c in all_categories if c['id'] == cat)
    flags = {t['id']: t['archived_with_category'] for t in archived['types']}
    assert flags == {a['id']: False, b['id']: True}
    error(client.post(BASE + '/types', json={'name': '禁止', 'category_id': cat}), 'CATEGORY_ARCHIVED')
    error(client.patch(BASE + '/types/' + a['id'], json={'category_id': cat}), 'CATEGORY_ARCHIVED')
    post(client, '/categories/' + cat + '/restore')
    restored = next(c for c in client.get(BASE + '/categories?include_archived=true').json()['categories'] if c['id'] == cat)
    assert [t['id'] for t in restored['types'] if t['archived_at'] is None] == [b['id']]
    post(client, '/categories/' + cat + '/archive')
    post(client, '/types/' + a['id'] + '/restore')
    restored = next(c for c in client.get(BASE + '/categories?include_archived=true').json()['categories'] if c['id'] == cat)
    assert restored['archived_at'] is None
    assert [t['id'] for t in restored['types'] if t['archived_at'] is None] == [a['id']]
    moved = client.patch(BASE + '/types/' + a['id'], json={'name': '实验二', 'category_id': other['id'], 'category_sort_order': 9}).json()
    assert moved['category_id'] == other['id'] and moved['category_sort_order'] == 9
    order = client.put(BASE + '/types/display-order', json={'items': [{'id': a['id'], 'display_order': -99}]})
    assert order.status_code == 200
    assert order.json()[0]['category_sort_order'] == 9
    assert client.get(BASE + '/categories').json()['display_order'][0]['id'] == a['id']


def test_first_click_placeholder(wheel):
    client, clock, a, b = wheel
    first = post(client, '/records/quick', {'activity_type_id': a})
    assert first['start_at'] == iso(T) and first['end_at'] == iso(T+60) and first['is_placeholder']
    assert query(client)['first_record_start_at'] == iso(T)
    clock[0] += 20
    for path, body in [('/records/quick', {'activity_type_id': b}), ('/records/backfill', {'activity_type_id': a, 'end_at': iso(T+10)}), ('/records/backfill', {'is_unrecorded': True, 'end_at': iso(T+10)}), ('/records/mark-unrecorded', None)]:
        detail = error(client.post(BASE + path, json=body), 'PLACEHOLDER_ACTIVE')
        assert detail['available_at'] == iso(T+60)
    assert len(query(client)['records']) == 1
    clock[0] = T+120
    merged = post(client, '/records/quick', {'activity_type_id': a})
    assert merged['id'] == first['id'] and not merged['is_placeholder']
    assert merged['end_at'] == iso(T+120)

@pytest.mark.parametrize('unrecorded', [False, True])
def test_before_first_start(wheel, unrecorded):
    client, _, a, _ = wheel
    body = {'is_unrecorded': True} if unrecorded else {'activity_type_id': a}
    error(client.post(BASE + '/records/backfill', json=dict(body, end_at=iso(T-1))), 'FIRST_RECORD_NOT_STARTED')
    error(client.post(BASE + '/records/mark-unrecorded'), 'FIRST_RECORD_NOT_STARTED')
    assert query(client)['first_record_start_at'] is None


def test_quick_cross_midnight_backfill_and_no_cross_type_merge(wheel):
    client, clock, a, b = wheel
    # Hong Kong midnight occurs at UTC 16:00; this interval also spans UTC midnight.
    first = create(client, a, T-60000, T-50000)
    second = post(client, '/records/backfill', {'activity_type_id': a, 'end_at': iso(T-1000)})
    assert second['id'] == first['id'] and second['end_at'] == iso(T-1000)
    third = post(client, '/records/quick', {'activity_type_id': b})
    assert third['start_at'] == iso(T-1000)
    clock[0] += 100
    fourth = post(client, '/records/quick', {'activity_type_id': a})
    assert fourth['id'] != first['id'] and len(query(client)['records']) == 3
    clock[0] += 100
    assert post(client, '/records/quick', {'activity_type_id': a})['id'] == fourth['id']


def test_mark_all_gaps_and_idempotence(wheel):
    client, clock, a, _ = wheel
    create(client, a, T-100, T-90)
    middle = create(client, None, T-70, T-60)
    create(client, a, T-40, T-30)
    changes = post(client, '/records/mark-unrecorded')
    assert len(changes) == 2
    records = query(client)['records']
    assert [(r['start_at'], r['end_at']) for r in records] == [(iso(T-100), iso(T-90)), (iso(T-90), iso(T-40)), (iso(T-40), iso(T-30)), (iso(T-30), iso(T))]
    assert records[1]['id'] == middle['id']
    assert post(client, '/records/mark-unrecorded') == []
    clock[0] += 10
    again = post(client, '/records/mark-unrecorded')
    assert len(again) == 1 and again[0]['id'] == records[-1]['id']


def test_gap_insert_three_way_merge_notes_and_anchor(wheel):
    client, _, a, _ = wheel
    left = create(client, a, T-300, T-200, 'left')
    right = create(client, a, T-100, T, 'right')
    merged = create(client, a, T-200, T-100, 'middle')
    assert merged['id'] == left['id'] and merged['end_at'] == iso(T)
    assert merged['note'] == 'left\nmiddle\nright'
    with immediate_transaction(client.app.state.engine) as db:
        assert db.get(ActivityRecord, right['id']).deleted_at == T
    early = create(client, None, T-1000, T-900)
    assert query(client)['first_record_start_at'] == iso(T-1000)
    assert client.delete(BASE + '/records/' + early['id']).status_code == 204
    assert query(client)['first_record_start_at'] == iso(T-1000)
    assert client.delete(BASE + '/records/' + merged['id']).status_code == 204
    assert query(client)['latest_record_end_at'] is None

@pytest.mark.parametrize('start,end,code,status', [(-101,-50,'RECORD_OVERLAP',409), (-250,-150,'RECORD_OVERLAP',409), (-150,-150,'INVALID_TIME_RANGE',400), (-1,1,'INVALID_TIME_RANGE',400), (0,-1,'INVALID_TIME_RANGE',400)])
def test_insert_invalid(wheel, start, end, code, status):
    client, _, a, _ = wheel
    create(client, a, T-200, T-100)
    error(client.post(BASE + '/records', json={'activity_type_id': a, 'start_at': iso(T+start), 'end_at': iso(T+end)}), code, status)
    assert len(query(client)['records']) == 1
    assert query(client)['first_record_start_at'] == iso(T-200)


def test_insert_no_merge_across_gap_and_right_only_merge(wheel):
    client, _, a, _ = wheel
    right = create(client, a, T-100, T-50)
    create(client, a, T-300, T-250)
    merged = create(client, a, T-150, T-100)
    assert merged['id'] == right['id'] and len(query(client)['records']) == 2


def test_popup_edits_leave_gap_and_never_merge(wheel):
    client, _, a, b = wheel
    left = create(client, a, T-300, T-200)
    right = create(client, b, T-200, T-100)
    assert patch(client, right['id'], {'note': '备注'})['note'] == '备注'
    assert patch(client, right['id'], {'activity_type_id': a})['activity_type_id'] == a
    assert len(query(client)['records']) == 2
    assert patch(client, right['id'], {'is_unrecorded': True})['activity_type_id'] is None
    assert patch(client, right['id'], {'activity_type_id': b})['is_unrecorded'] is False
    result = patch(client, right['id'], {'start_at': iso(T-180), 'end_at': iso(T-120)})
    assert result['start_at'] == iso(T-180)
    error(client.patch(BASE + '/records/' + right['id'], json={'start_at': iso(T-201)}), 'RECORD_OVERLAP')
    error(client.patch(BASE + '/records/' + left['id'], json={'start_at': iso(T-301)}), 'INVALID_TIME_RANGE', 400)
    error(client.patch(BASE + '/records/' + right['id'], json={'end_at': iso(T+1)}), 'INVALID_TIME_RANGE', 400)

@pytest.mark.parametrize('side', ['left', 'right'])
def test_boundary_single_side_gap_limits(wheel, side):
    client, _, a, b = wheel
    left = create(client, a, T-400, T-300)
    right = create(client, b, T-200, T-100)
    ids = {'left_record_id': left['id']} if side == 'left' else {'right_record_id': right['id']}
    result = post(client, '/records/adjust-boundary', dict(ids, new_boundary_at=iso(T-250)))
    assert result[0]['end_at' if side == 'left' else 'start_at'] == iso(T-250)
    invalid = T-150 if side == 'left' else T-350
    error(client.post(BASE + '/records/adjust-boundary', json=dict(ids, new_boundary_at=iso(invalid))), 'INVALID_TIME_RANGE', 400)

@pytest.mark.parametrize('squeeze', ['left', 'right'])
def test_boundary_shared_confirmation_and_atomicity(wheel, squeeze):
    client, _, a, b = wheel
    left = create(client, a, T-300, T-200)
    right = create(client, b, T-200, T-100)
    ids = {'left_record_id': left['id'], 'right_record_id': right['id']}
    result = post(client, '/records/adjust-boundary', dict(ids, new_boundary_at=iso(T-180)))
    assert result[0]['end_at'] == result[1]['start_at'] == iso(T-180)
    boundary, target = (T-300, left) if squeeze == 'left' else (T-100, right)
    before = query(client)['records']
    for confirm in [None, 'wrong-id']:
        detail = error(client.post(BASE + '/records/adjust-boundary', json=dict(ids, new_boundary_at=iso(boundary), confirm_delete_record_id=confirm)), 'SQUEEZE_DELETE_CONFIRM_REQUIRED')
        assert detail['target_record_id'] == target['id']
        assert query(client)['records'] == before
    post(client, '/records/adjust-boundary', dict(ids, new_boundary_at=iso(boundary), confirm_delete_record_id=target['id']))
    active = query(client)['records']
    assert len(active) == 1 and active[0]['start_at'] == iso(T-300) and active[0]['end_at'] == iso(T-100)
    with immediate_transaction(client.app.state.engine) as db:
        assert db.get(ActivityRecord, target['id']).deleted_at == T


def test_boundary_rejects_unshared_and_future(wheel):
    client, _, a, b = wheel
    left = create(client, a, T-300, T-200)
    right = create(client, b, T-100, T)
    for body in [dict(left_record_id=left['id'], right_record_id=right['id'], new_boundary_at=iso(T-150)), dict(left_record_id=right['id'], new_boundary_at=iso(T+1)), dict(new_boundary_at=iso(T))]:
        error(client.post(BASE + '/records/adjust-boundary', json=body), 'INVALID_TIME_RANGE', 400)


def test_query_intersection_and_timezone_input(wheel):
    client, _, a, _ = wheel
    record = create(client, a, T-100, T)
    assert query(client, T-50, T+50)['records'][0]['id'] == record['id']
    assert query(client, T, T+50)['records'] == []
    assert query(client, T-200, T-100)['records'] == []
    assert query(client)['server_now'] == iso(T)
    offset = datetime.fromtimestamp(T-200, timezone.utc).isoformat().replace('+00:00', '+00:00')
    response = client.post(BASE + '/records', json={'is_unrecorded': True, 'start_at': offset, 'end_at': iso(T-150)})
    assert response.status_code == 201 and response.json()['start_at'] == iso(T-200)

@pytest.mark.parametrize('value', ['2026-11-28T10:00:00', 123, 'bad', '2026-11-28T10:00:00.123Z', None])
def test_invalid_timestamp_input(wheel, value):
    client, _, a, _ = wheel
    assert client.post(BASE + '/records', json={'activity_type_id': a, 'start_at': value, 'end_at': iso(T)}).status_code == 422

@pytest.mark.parametrize('scope', ['read', 'write'])
def test_pat_read_write(wheel, scope):
    client, _, a, _ = wheel
    token = client.post('/api/v1/tokens', json={'name': 'timewheel', 'scope': scope}).json()['token']
    headers = {'authorization': 'Bearer ' + token}
    assert client.get(BASE + '/categories', headers=headers).status_code == 200
    assert client.get(BASE + '/records', params={'from': iso(T-100), 'to': iso(T+100)}, headers=headers).status_code == 200
    calls = [
        ('POST', '/categories', {'name': 'new', 'color': '#AABBCC'}),
        ('POST', '/records', {'activity_type_id': a, 'start_at': iso(T-100), 'end_at': iso(T-50)}),
        ('POST', '/records/quick', {'activity_type_id': a}),
    ]
    for method, path, body in calls:
        response = client.request(method, BASE + path, json=body, headers=headers)
        assert response.status_code == (403 if scope == 'read' else 201 if path in ['/records', '/categories'] else 200), response.text


def test_resource_ownership(wheel):
    client, _, a, _ = wheel
    with immediate_transaction(client.app.state.engine) as db:
        db.add(User(id='other', username='other', password_hash='unused', created_at=T, updated_at=T))
        db.flush()
        db.add(ActivityCategory(id='foreign-cat', user_id='other', name='private', color='#000000', created_at=T, updated_at=T))
        db.flush()
        db.add(ActivityType(id='foreign-type', user_id='other', category_id='foreign-cat', name='private', created_at=T, updated_at=T))
        db.flush()
        db.add(ActivityRecord(id='foreign-record', user_id='other', activity_type_id='foreign-type', start_at=T-100, end_at=T, created_at=T, updated_at=T))
    for path, body in [('/categories/foreign-cat/restore', None), ('/types/foreign-type/restore', None), ('/records/quick', {'activity_type_id': 'foreign-type'})]:
        error(client.post(BASE + path, json=body), 'NOT_FOUND', 404)
    error(client.patch(BASE + '/records/foreign-record', json={'note': 'x'}), 'NOT_FOUND', 404)
    assert query(client)['records'] == []


@pytest.mark.parametrize('unrecorded', [True, False])
def test_backfill_contiguous_selection(wheel, unrecorded):
    client, _, a, _ = wheel
    first = create(client, None if unrecorded else a, T-300, T-200)
    selection = {'is_unrecorded': True} if unrecorded else {'activity_type_id': a}
    result = post(client, '/records/backfill', dict(selection, end_at=iso(T-100)))
    assert result['id'] == first['id'] and result['end_at'] == iso(T-100)
    assert len(query(client)['records']) == 1


def test_delete_all_then_quick_uses_saved_anchor(wheel):
    client, _, a, _ = wheel
    first = create(client, a, T-300, T-200)
    assert client.delete(BASE + '/records/' + first['id']).status_code == 204
    result = post(client, '/records/quick', {'activity_type_id': a})
    assert result['start_at'] == iso(T-300) and result['end_at'] == iso(T)
    assert not result['is_placeholder']


def test_display_order_batch_rolls_back(wheel):
    client, _, a, b = wheel
    before = client.get(BASE + '/categories').json()
    error(client.put(BASE + '/types/display-order', json={'items': [{'id': a, 'display_order': -100}, {'id': 'missing', 'display_order': 1}]}), 'NOT_FOUND', 404)
    assert client.get(BASE + '/categories').json() == before
    error(client.put(BASE + '/types/display-order', json={'items': [{'id': a, 'display_order': -100}, {'id': a, 'display_order': 1}]}), 'INVALID_DISPLAY_ORDER', 400)
    assert client.get(BASE + '/categories').json() == before


@pytest.mark.parametrize('method,path,body', [
    ('PATCH', '/categories/missing', {'name': 'x'}),
    ('POST', '/categories/missing/archive', None),
    ('POST', '/categories/missing/restore', None),
    ('POST', '/types', {'name': 'x', 'category_id': 'missing'}),
    ('PATCH', '/types/missing', {'name': 'x'}),
    ('POST', '/types/missing/archive', None),
    ('POST', '/types/missing/restore', None),
    ('PUT', '/types/display-order', {'items': []}),
    ('POST', '/records/backfill', {'is_unrecorded': True, 'end_at': iso(T)}),
    ('POST', '/records/mark-unrecorded', None),
    ('PATCH', '/records/missing', {'note': 'x'}),
    ('POST', '/records/adjust-boundary', {'new_boundary_at': iso(T)}),
    ('DELETE', '/records/missing', None),
])
def test_read_pat_blocks_all_other_writes(wheel, method, path, body):
    client, _, _, _ = wheel
    token = client.post('/api/v1/tokens', json={'name': 'read-only', 'scope': 'read'}).json()['token']
    assert client.request(method, BASE + path, json=body, headers={'authorization': 'Bearer ' + token}).status_code == 403


def test_timezone_offset_and_query_validation(wheel):
    client, _, a, _ = wheel
    # 12:00 UTC and 20:00 Hong Kong are the same instant.
    end = datetime.fromtimestamp(T, timezone.utc).isoformat().replace('12:00:00+00:00', '20:00:00+08:00')
    result = post(client, '/records', {'activity_type_id': a, 'start_at': iso(T-10), 'end_at': end}, 201)
    assert result['end_at'] == iso(T)
    assert client.get(BASE + '/records', params={'from': 'invalid', 'to': iso(T)}).status_code == 422
    error(client.get(BASE + '/records', params={'from': iso(T), 'to': iso(T-1)}), 'INVALID_TIME_RANGE', 400)


@pytest.mark.parametrize('method,path,body', [
    ('PATCH', '/categories/missing', {'name': None}),
    ('PATCH', '/types/missing', {'category_id': None}),
    ('PATCH', '/records/missing', {'note': None}),
    ('PATCH', '/records/missing', {'is_unrecorded': None}),
])
def test_patch_rejects_null_required_values(wheel, method, path, body):
    client, _, _, _ = wheel
    assert client.request(method, BASE + path, json=body).status_code == 422
