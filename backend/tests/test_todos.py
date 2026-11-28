import pytest
from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from app.db.session import immediate_transaction
from app.models import TodoItem, User
from app.services.todo_service import TodoService

BASE = '/api/v1/todos'
DUPLICATE = {'code': 'TODO_DUPLICATE_TITLE', 'message': '已有同名的未完成待办'}
DELETED = {'code': 'TODO_DELETED', 'message': '该待办已删除'}


@pytest.fixture
def clock(monkeypatch):
    value = [1800000000]
    monkeypatch.setattr('app.services.todo_service.now_seconds', lambda: value[0])
    return value


def create(client, title='Task'):
    response = client.post(BASE, json={'title': title})
    assert response.status_code == 201, response.text
    return response.json()


def action(client, row, verb):
    return client.post(f"{BASE}/{row['id']}/{verb}")


def snapshot(client, id):
    with immediate_transaction(client.app.state.engine) as db:
        row = db.get(TodoItem, id)
        return {column.name: getattr(row, column.name) for column in TodoItem.__table__.columns}


@pytest.mark.parametrize('title', ['', '   ', '\t\n', 'x' * 201, None, 123])
@pytest.mark.parametrize('method', ['POST', 'PATCH'])
def test_title_validation(logged_in, title, method):
    row = create(logged_in)
    path = BASE if method == 'POST' else f"{BASE}/{row['id']}"
    assert logged_in.request(method, path, json={'title': title}).status_code == 422
    assert snapshot(logged_in, row['id'])['title'] == 'Task'


def test_trim_and_timestamp_contract(logged_in, clock):
    row = create(logged_in, '  Read PDF  ')
    assert row['title'] == 'Read PDF'
    assert row['normalized_title'] == 'read pdf'
    assert row['created_at'] == row['incomplete_since'] == row['updated_at'] == '2027-01-15T08:00:00Z'
    assert row['completed_at'] is row['deleted_at'] is None
    assert row['version'] == 1
    assert len(create(logged_in, ' ' + '中' * 200 + ' ')['title']) == 200


@pytest.mark.parametrize('title', ['Read PDF', ' read pdf ', 'READ PDF'])
@pytest.mark.parametrize('operation', ['create', 'rename', 'uncomplete', 'restore'])
def test_duplicate_conflicts_are_atomic(logged_in, title, operation, clock):
    client = logged_in
    target = create(client, 'original')
    if operation == 'uncomplete':
        action(client, target, 'complete')
    if operation in {'uncomplete', 'restore'}:
        assert client.patch(f"{BASE}/{target['id']}", json={'title': title}).status_code == 200
    if operation == 'restore':
        assert client.delete(f"{BASE}/{target['id']}").status_code == 204
    create(client, 'Read PDF')
    before = snapshot(client, target['id'])
    clock[0] += 100
    if operation == 'create':
        response = client.post(BASE, json={'title': title})
    elif operation == 'rename':
        response = client.patch(f"{BASE}/{target['id']}", json={'title': title})
    else:
        response = action(client, target, operation)
    assert response.status_code == 409
    assert response.json()['detail'] == DUPLICATE
    assert snapshot(client, target['id']) == before


@pytest.mark.parametrize('title', ['Read  PDF', 'Read-PDF', 'Read PDF!', 'Read.PDF'])
def test_internal_spaces_and_punctuation_are_significant(logged_in, title):
    create(logged_in, 'Read PDF')
    create(logged_in, title)


def test_completed_duplicates_and_rename_preserve_position(logged_in, clock):
    a = create(logged_in, 'same')
    clock[0] += 10
    completed = action(logged_in, a, 'complete').json()
    clock[0] += 10
    b = create(logged_in, 'same')
    before = snapshot(logged_in, a['id'])
    renamed = logged_in.patch(f"{BASE}/{a['id']}", json={'title': ' SAME '}).json()
    for key in ['created_at', 'incomplete_since', 'completed_at']:
        assert renamed[key] == completed[key]
    assert renamed['version'] == before['version'] + 1
    assert action(logged_in, a, 'complete').json() == renamed
    assert action(logged_in, b, 'uncomplete').json() == b
    assert action(logged_in, b, 'complete').status_code == 200
    assert action(logged_in, a, 'uncomplete').status_code == 200


@pytest.mark.parametrize('completed', [False, True])
def test_delete_restore_preserves_state_and_order(logged_in, clock, completed):
    a = create(logged_in, 'a')
    if completed:
        a = action(logged_in, a, 'complete').json()
    clock[0] += 10
    b = create(logged_in, 'b')
    if completed:
        action(logged_in, b, 'complete')
    before = logged_in.get(BASE).json()
    clock[0] += 10
    assert logged_in.delete(f"{BASE}/{a['id']}").status_code == 204
    deleted = snapshot(logged_in, a['id'])
    assert deleted['version'] == a['version'] + 1
    assert logged_in.delete(f"{BASE}/{a['id']}").status_code == 204
    assert snapshot(logged_in, a['id']) == deleted
    assert all(r['id'] != a['id'] for r in logged_in.get(BASE).json()['completed' if completed else 'incomplete'])
    for method, suffix, body in [('PATCH', '', {'title': 'rename'}), ('POST', '/complete', None), ('POST', '/uncomplete', None)]:
        response = logged_in.request(method, f"{BASE}/{a['id']}{suffix}", json=body)
        assert response.status_code == 410
        assert response.json()['detail'] == DELETED
    clock[0] += 10
    restored = action(logged_in, a, 'restore').json()
    for key in ['created_at', 'completed_at', 'incomplete_since']:
        assert restored[key] == a[key]
    assert restored['version'] == a['version'] + 2
    assert restored['deleted_at'] is None
    assert action(logged_in, a, 'restore').json() == restored
    key = 'completed' if completed else 'incomplete'
    assert [r['id'] for r in logged_in.get(BASE).json()[key]] == [r['id'] for r in before[key]]


def test_completed_restore_allows_active_duplicate(logged_in):
    a = create(logged_in)
    action(logged_in, a, 'complete')
    logged_in.delete(f"{BASE}/{a['id']}")
    create(logged_in)
    assert action(logged_in, a, 'restore').status_code == 200


def test_sorting_pagination_and_reopening(logged_in, clock):
    rows = []
    for i in range(5):
        clock[0] += 10
        rows.append(create(logged_in, str(i)))
    assert [r['id'] for r in logged_in.get(BASE).json()['incomplete']] == [r['id'] for r in reversed(rows)]
    renamed = logged_in.patch(f"{BASE}/{rows[0]['id']}", json={'title': 'renamed'}).json()
    assert renamed['incomplete_since'] == rows[0]['incomplete_since']
    assert renamed['created_at'] == rows[0]['created_at']
    assert logged_in.get(BASE).json()['incomplete'][-1]['id'] == rows[0]['id']
    for i in [2, 0, 4, 1, 3]:
        clock[0] += 10
        action(logged_in, rows[i], 'complete')
    expected = [rows[i]['id'] for i in [3, 1, 4, 0, 2]]
    for offset, limit in [(0, 2), (2, 2), (4, 2), (5, 2), (20, 1)]:
        data = logged_in.get(BASE, params={'completed_offset': offset, 'completed_limit': limit}).json()
        assert data['completed_total'] == 5
        assert data['has_more_completed'] == (offset + limit < 5)
        assert [r['id'] for r in data['completed']] == expected[offset:offset + limit]
    clock[0] += 10
    reopened = action(logged_in, rows[0], 'uncomplete').json()
    assert reopened['incomplete_since'] == reopened['updated_at']
    assert reopened['incomplete_since'] > rows[0]['incomplete_since']
    assert reopened['completed_at'] is None
    assert logged_in.get(BASE).json()['incomplete'][0]['id'] == rows[0]['id']


def test_default_completed_page(logged_in):
    for i in range(51):
        action(logged_in, create(logged_in, str(i)), 'complete')
    data = logged_in.get(BASE).json()
    assert len(data['completed']) == 50
    assert data['completed_total'] == 51
    assert data['has_more_completed'] is True


@pytest.mark.parametrize('params', [{'completed_limit': 0}, {'completed_limit': 201}, {'completed_offset': -1}])
def test_pagination_validation(logged_in, params):
    assert logged_in.get(BASE, params=params).status_code == 422


@pytest.mark.parametrize('q,expected', [(' PDF ', ['Read PDF']), ('买奶', []), ('牛奶', ['买牛奶']), ('%', ['100%']), ('_', ['a_b']), ('   ', ['Read PDF', '买牛奶', '100%', 'a_b'])])
def test_search_literal_incomplete_only(logged_in, q, expected):
    for title in ['Read PDF', '买牛奶', '100%', 'a_b']:
        create(logged_in, title)
    action(logged_in, create(logged_in, 'completed PDF 牛奶'), 'complete')
    deleted = create(logged_in, 'deleted PDF 牛奶')
    logged_in.delete(f"{BASE}/{deleted['id']}")
    data = logged_in.get(BASE, params={'q': q}).json()
    assert sorted(r['title'] for r in data['incomplete']) == sorted(expected)
    assert len(data['completed']) == 1


@pytest.mark.parametrize('scope', ['read', 'write'])
def test_pat_all_endpoints(logged_in, scope):
    row = create(logged_in)
    token = logged_in.post('/api/v1/tokens', json={'name': 'todos', 'scope': scope}).json()['token']
    logged_in.cookies.clear()
    headers = {'Authorization': 'Bearer ' + token}
    assert logged_in.get(BASE, headers=headers).status_code == 200
    requests = [('POST', BASE, {'title': 'new'}, 201),
                ('PATCH', f"{BASE}/{row['id']}", {'title': 'renamed'}, 200),
                ('POST', f"{BASE}/{row['id']}/complete", None, 200),
                ('POST', f"{BASE}/{row['id']}/uncomplete", None, 200),
                ('DELETE', f"{BASE}/{row['id']}", None, 204),
                ('POST', f"{BASE}/{row['id']}/restore", None, 200)]
    for method, path, body, status in requests:
        assert logged_in.request(method, path, headers=headers, json=body).status_code == (status if scope == 'write' else 403)


@pytest.mark.parametrize('operation', ['rename', 'complete', 'uncomplete', 'delete', 'restore'])
def test_service_user_isolation_and_missing(logged_in, operation):
    row = create(logged_in)
    with immediate_transaction(logged_in.app.state.engine) as db:
        svc = TodoService(db, 'another-user')
        assert svc.list()['incomplete'] == []
        for id in [row['id'], 'missing']:
            with pytest.raises(HTTPException) as error:
                getattr(svc, operation)(id, 'new') if operation == 'rename' else getattr(svc, operation)(id)
            assert error.value.status_code == 404


def test_index_fallback(logged_in, monkeypatch):
    create(logged_in)
    with pytest.raises(HTTPException) as error:
        with immediate_transaction(logged_in.app.state.engine) as db:
            svc = TodoService(db, db.scalar(select(User.id)))
            monkeypatch.setattr(svc, 'check_title', lambda *args: None)
            svc.create('Task')
    assert error.value.status_code == 409
    assert error.value.detail == DUPLICATE
    assert len(logged_in.get(BASE).json()['incomplete']) == 1


def test_unrelated_integrity_error_is_not_duplicate(logged_in):
    with pytest.raises(IntegrityError):
        with immediate_transaction(logged_in.app.state.engine) as db:
            TodoService(db, 'missing-user').create('Task')


def test_deterministic_ties(logged_in):
    rows = [create(logged_in, str(i)) for i in range(3)]
    with immediate_transaction(logged_in.app.state.engine) as db:
        for i, item in enumerate(rows):
            row = db.get(TodoItem, item['id'])
            row.incomplete_since = 100
            row.created_at = 200 if i == 0 else 100
    data = logged_in.get(BASE).json()['incomplete']
    assert [r['id'] for r in data] == [rows[0]['id']] + sorted([r['id'] for r in rows[1:]], reverse=True)
    with immediate_transaction(logged_in.app.state.engine) as db:
        for row in db.scalars(select(TodoItem)):
            row.completed_at = 300
    assert [r['id'] for r in logged_in.get(BASE).json()['completed']] == sorted([r['id'] for r in rows], reverse=True)


def test_authentication_required(client):
    assert client.get(BASE).status_code == 401
    assert client.post(BASE, json={'title': 'task'}).status_code == 401
