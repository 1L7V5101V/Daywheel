"""Portable exchange integration and planning regression tests."""
import copy
import csv
import io
import json
from unittest.mock import patch
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select, event
from app.config import Settings
from app.main import create_app
from app.db.session import read_session, immediate_transaction
from app.models import User, UserSettings, ActivityCategory, ActivityType, ActivityRecord, TodoItem, JournalItem, JournalEntry, PersonalAccessToken
from app.services.seed_service import new_id
from app.services.import_export_service import ImportExportService

BASE = '/api/v1/data'
STAMP = '2020-01-01T00:00:00Z'


def exported(client):
    response = client.get(BASE + '/export/json')
    assert response.status_code == 200, response.text
    return response.json()


def row(**values):
    return dict(id=new_id(), created_at=STAMP, updated_at=STAMP, **values)


def payload(client):
    data = exported(client)
    typ = data['activity_types'][0]['id']
    item = data['journal_items'][0]['id']
    data['activity_records'] = [row(activity_type_id=typ, is_unrecorded=False, start_at=STAMP,
        end_at='2020-01-01T01:00:00Z', note='hello,\n世界', is_placeholder=False)]
    data['todo_items'] = [row(title='Read,\n书', completed_at=None, incomplete_since=STAMP),
                          row(title='Completed', completed_at=STAMP, incomplete_since=STAMP)]
    data['journal_entries'] = [row(item_id=item, entry_date='2020-01-01', count=8)]
    data['settings'].update(first_record_start_at=STAMP, primary_timezone='Asia/Hong_Kong', theme='dark',
        timewheel_reminder_enabled=True, timewheel_reminder_interval_min=37, dnd_enabled=True,
        dnd_start_hhmm='22:17', dnd_end_hhmm='06:13', journal_reminder_enabled=True,
        journal_reminder_time_hhmm='21:41')
    data['activity_categories'][0].update(archived_at=STAMP, sort_order=91)
    for typ in data['activity_types']:
        if typ['category_id'] == data['activity_categories'][0]['id']:
            typ.update(archived_at=STAMP, archived_with_category=True, display_order=99)
    data['journal_items'][0]['archived_at'] = STAMP
    return data


def preview(client, data, **kw):
    body = dict(format='json', content=json.dumps(data))
    body.update(kw)
    result = client.post(BASE + '/import/preview', json=body)
    assert result.status_code == 200, result.text
    return result.json()


def confirm(client, result):
    response = client.post(BASE + '/import/confirm', json={'preview_token': result['preview_token']})
    assert response.status_code == 200, response.text
    return response.json()


def canonical(data):
    data = copy.deepcopy(data)
    data.pop('exported_at')
    for key, value in data.items():
        if isinstance(value, list):
            value.sort(key=lambda r: r['id'])
    return data


def test_full_roundtrip_credentials_excluded(logged_in, tmp_path):
    source = logged_in
    data = payload(source)
    assert confirm(source, preview(source, data))['imported_count'] == 4
    source.post('/api/v1/tokens', json={'name': 'secret', 'scope': 'write'})
    out = exported(source)
    assert canonical(out) == canonical(data)
    text = json.dumps(out)
    for secret in ('password_hash', 'totp_secret', 'token_hash', 'sessions', 'personal_access_tokens', 'dw_pat_'):
        assert secret not in text
    response = source.get(BASE + '/export/json')
    assert response.headers['content-disposition'] == 'attachment; filename="daywheel-export.json"'
    with TestClient(create_app(Settings(db_path=tmp_path / 'target.db', cookie_secure=False, scheduler_enabled=False))) as target:
        target.post('/api/v1/auth/setup', json={'username': 'target', 'password': 'password123'})
        target.post('/api/v1/auth/login', json={'username': 'target', 'password': 'password123'})
        before = exported(target)
        p = preview(target, out)
        assert p['is_empty_instance'] and p['importable_count'] == 4 and p['conflict_count'] == 0
        assert canonical(exported(target)) == canonical(before)
        confirm(target, p)
        assert canonical(exported(target)) == canonical(out)


def test_empty_settings_roundtrip(logged_in):
    data = exported(logged_in)
    assert data['settings']['first_record_start_at'] is None
    confirm(logged_in, preview(logged_in, data))
    assert canonical(exported(logged_in)) == canonical(data)


def test_json_merge_conflicts_and_origin(logged_in):
    client = logged_in
    data = payload(client)
    confirm(client, preview(client, data))
    before = exported(client)
    incoming = copy.deepcopy(before)
    incoming['activity_records'] += [row(**{k:v for k,v in before['activity_records'][0].items() if k not in ('id','created_at','updated_at')})]
    template = before['activity_records'][0]
    def record(start, end):
        return row(activity_type_id=template['activity_type_id'], is_unrecorded=False, start_at=start, end_at=end, note='', is_placeholder=False)
    incoming['activity_records'] += [record('2019-01-01T00:00:00Z', '2019-01-01T01:00:00Z'),
        record('2019-01-01T00:30:00Z', '2019-01-01T02:00:00Z'),
        record('2099-01-01T00:00:00Z', '2099-01-01T01:00:00Z'), record(STAMP, STAMP)]
    incoming['todo_items'] = [row(title='  READ,\n书  ', completed_at=None, incomplete_since=STAMP),
        row(title='new', completed_at=None, incomplete_since=STAMP), row(title=' NEW ', completed_at=None, incomplete_since=STAMP),
        row(title='', completed_at=None, incomplete_since=STAMP), row(title='a'*199+'  ', completed_at=None, incomplete_since=STAMP)]
    item = before['journal_items'][0]['id']
    incoming['journal_entries'] += [row(item_id=item, entry_date='2019-01-01', count=2),
        row(item_id=item, entry_date='2019-01-01', count=7), row(item_id=item, entry_date='2099-01-01', count=1),
        row(item_id=item, entry_date='2019-02-01', count=0), row(item_id=item, entry_date='2019-03-01', count=100)]
    p = preview(client, incoming)
    assert not p['is_empty_instance']
    assert p['importable_count'] == 3 and p['conflict_count'] == 14
    assert {c['reason'] for c in p['conflicts']} == {'overlap','future_time','invalid_interval','duplicate_title','invalid_title','duplicate_entry','future_date','invalid_count'}
    assert all(c['row_index'] >= 1 and c['detail'] for c in p['conflicts'])
    assert canonical(exported(client)) == canonical(before)
    result = confirm(client, p)
    assert result['imported_count'] == 3
    assert result['skipped_conflict_count'] == p['conflict_count']
    after = exported(client)
    assert after['settings']['first_record_start_at'] == '2019-01-01T00:00:00Z'
    assert sorted(r['count'] for r in after['journal_entries']) == [2, 8]
    assert after['activity_categories'] == before['activity_categories']


@pytest.mark.parametrize('module', ['timewheel', 'todo', 'journal'])
def test_csv_exchange(logged_in, tmp_path, module):
    client = logged_in
    confirm(client, preview(client, payload(client)))
    response = client.get(BASE + '/export/csv', params={'module': module})
    assert response.status_code == 200
    assert response.headers['content-type'] == 'text/csv; charset=utf-8'
    assert 'attachment' in response.headers['content-disposition']
    with TestClient(create_app(Settings(db_path=tmp_path / 'csv.db', cookie_secure=False, scheduler_enabled=False))) as target:
        target.post('/api/v1/auth/setup', json={'username':'target','password':'password123'})
        target.post('/api/v1/auth/login', json={'username':'target','password':'password123'})
        before = exported(target)
        p = preview(target, None, format='csv', module=module, content=response.text)
        assert canonical(exported(target)) == canonical(before)
        assert p['conflict_count'] == 0
        assert confirm(target,p)['imported_count'] == (2 if module == 'todo' else 1)
        out = target.get(BASE + '/export/csv', params={'module':module})
        assert sorted(list(csv.reader(io.StringIO(out.text)))[1:]) == sorted(list(csv.reader(io.StringIO(response.text)))[1:])
        p = preview(target, None, format='csv', module=module, content=response.text)
        # Completed todos may be imported repeatedly; unfinished ones cannot.
        assert p['conflict_count'] == 1


@pytest.mark.parametrize('module,content,count', [
    ('timewheel', 'category,activity_type,is_unrecorded,start_at,end_at,note\nWork,Code,false,2020-01-01T00:00:00Z,2020-01-01T01:00:00Z,x\nWork,Code,false,2020-01-01T00:30:00Z,2020-01-01T02:00:00Z,x\n,,,2099-01-01T00:00:00Z,2099-01-01T01:00:00Z,x', 0),
    ('todo', 'title,created_at,completed_at,incomplete_since\nx,2020-01-01T00:00:00Z,,2020-01-01T00:00:00Z\n X ,2020-01-01T00:00:00Z,,2020-01-01T00:00:00Z\n,2020-01-01T00:00:00Z,,2020-01-01T00:00:00Z', 2),
    ('journal', 'item_name,icon,color,entry_date,count\nTest,🌱,#123456,2020-01-01,3\n test ,🌱,#123456,2020-01-01,5\nTest,🌱,#123456,2099-01-01,1\nTest,🌱,#123456,2020-01-02,100', 3),
])
def test_csv_conflicts(logged_in, module, content, count):
    if module == 'timewheel':
        content = content.replace(',,,2099', ',,true,2099')
        count = 2
    p = preview(logged_in, None, format='csv', module=module, content=content)
    assert p['importable_count'] == 1 and p['conflict_count'] == count
    assert confirm(logged_in,p)['imported_count'] == 1


def test_confirm_rechecks_concurrent_writes(logged_in):
    client = logged_in
    data = payload(client)
    p = preview(client,data)
    client.post('/api/v1/todos',json={'title':data['todo_items'][0]['title']})
    result = confirm(client,p)
    assert result['imported_count'] == 3 and result['skipped_conflict_count'] == 1
    assert len(exported(client)['todo_items']) == 2
    # Target ceased being empty: settings must no longer be replaced.
    assert exported(client)['settings']['theme'] == 'system'


def test_tokens_expiry_ownership_and_consumption(logged_in):
    client = logged_in
    p = preview(client, exported(client))
    token = p['preview_token']
    value = client.app.state.import_previews[token]
    value['user_id'] = 'another-user'
    assert client.post(BASE+'/import/confirm',json={'preview_token':token}).status_code == 404
    assert token in client.app.state.import_previews
    with read_session(client.app.state.engine) as db:
        value['user_id'] = db.scalar(select(User.id))
    value['expires_at'] = 0
    assert client.post(BASE+'/import/confirm',json={'preview_token':token}).status_code == 400
    p = preview(client,exported(client))
    confirm(client,p)
    assert client.post(BASE+'/import/confirm',json={'preview_token':p['preview_token']}).status_code == 404


@pytest.mark.parametrize('scope', ['read','write'])
def test_pat_and_preview_no_database_writes(logged_in, scope):
    client = logged_in
    created = client.post('/api/v1/tokens',json={'name':'test','scope':scope}).json()
    headers = {'Authorization':'Bearer '+created['token']}
    data = exported(client)
    client.cookies.clear()
    assert client.get(BASE+'/export/json',headers=headers).status_code == 200
    assert client.get(BASE+'/export/csv?module=todo',headers=headers).status_code == 200
    result = client.post(BASE+'/import/preview',headers=headers,json={'format':'json','content':json.dumps(data)})
    assert result.status_code == (200 if scope == 'write' else 403), result.text
    with read_session(client.app.state.engine) as db:
        assert db.get(PersonalAccessToken,created['id']).last_used_at is None
    if scope == 'write':
        assert client.post(BASE+'/import/confirm',headers=headers,json={'preview_token':result.json()['preview_token']}).status_code == 200
    else:
        assert client.post(BASE+'/import/confirm',headers=headers,json={'preview_token':'missing'}).status_code == 403


@pytest.mark.parametrize('mutation', ['version','reference','duplicate_id','timestamp','timezone','color','extra','date','boolean'])
def test_invalid_json_rejected_without_writes(logged_in, mutation):
    data = payload(logged_in)
    if mutation == 'version': data['format_version'] = 2
    if mutation == 'reference': data['activity_types'][0]['category_id'] = 'missing'
    if mutation == 'duplicate_id': data['todo_items'][1]['id'] = data['todo_items'][0]['id']
    if mutation == 'timestamp': data['activity_records'][0]['start_at'] = '2020-01-01T00:00:00'
    if mutation == 'timezone': data['settings']['primary_timezone'] = 'Mars/Olympus'
    if mutation == 'color': data['activity_categories'][0]['color'] = 'red'
    if mutation == 'extra': data['password_hash'] = 'no'
    if mutation == 'date': data['journal_entries'][0]['entry_date'] = '2020-1-1'
    if mutation == 'boolean': data['activity_records'][0]['is_unrecorded'] = 'false'
    before = exported(logged_in)
    result = logged_in.post(BASE+'/import/preview',json={'format':'json','content':json.dumps(data)})
    assert result.status_code == 400, result.text
    assert canonical(exported(logged_in)) == canonical(before)


@pytest.mark.parametrize('body', [
    {'format':'json','content':'{'}, {'format':'json','content':'null'},
    {'format':'csv','content':'title'}, {'format':'csv','module':'todo','content':'bad\nheader'},
    {'format':'csv','module':'todo','content':'title,created_at,completed_at,incomplete_since\nx,x'},
])
def test_bad_files(logged_in,body):
    assert logged_in.post(BASE+'/import/preview',json=body).status_code == 400


@pytest.mark.parametrize('module', ['', 'unknown'])
def test_bad_csv_module(logged_in,module):
    assert logged_in.get(BASE+'/export/csv?module='+module).status_code == 400
    assert logged_in.get(BASE+'/export/csv').status_code == 400


def test_size_limit(logged_in):
    assert logged_in.post(BASE+'/import/preview',json={'format':'json','content':'界'*(4*1024*1024)}).status_code == 413


def test_date_filters_and_deleted_rows(logged_in):
    client = logged_in
    confirm(client,preview(client,payload(client)))
    assert client.get(BASE+'/export/json?from=2020-01-01&to=2020-01-01').json()['activity_records']
    filtered = client.get(BASE+'/export/json?from=2020-01-02').json()
    assert not filtered['activity_records'] and not filtered['todo_items'] and not filtered['journal_entries']
    assert filtered['activity_types']
    assert client.get(BASE+'/export/json?from=2020-02-01&to=2020-01-01').status_code == 400
    with immediate_transaction(client.app.state.engine) as db:
        db.scalar(select(ActivityRecord)).deleted_at = 1
        for todo in db.scalars(select(TodoItem)): todo.deleted_at = 1
    data = exported(client)
    assert not data['activity_records'] and not data['todo_items'] and data['journal_entries']


def test_atomic_rollback(logged_in):
    client = logged_in
    before = exported(client)
    p = preview(client,payload(client))
    def fail(conn,cursor,statement,parameters,context,executemany):
        if statement.startswith('INSERT INTO journal_entries'):
            raise RuntimeError('simulated failure')
    event.listen(client.app.state.engine,'before_cursor_execute',fail)
    try:
        with pytest.raises(RuntimeError,match='simulated failure'):
            confirm(client,p)
    finally:
        event.remove(client.app.state.engine,'before_cursor_execute',fail)
    assert canonical(exported(client)) == canonical(before)


def test_broadcast_after_commit(logged_in):
    client = logged_in
    observed = []
    def capture(user_id,event):
        assert len(exported(client)['todo_items']) == 2
        observed.append(event['module'])
    with patch.object(client.app.state.ws_manager,'broadcast_from_thread',side_effect=capture):
        p = preview(client,payload(client))
        assert not observed
        confirm(client,p)
    assert set(observed) == {'timewheel','todo','journal','settings'}


@pytest.mark.parametrize('path', ['/export/json', '/export/csv?module=todo', '/import/preview', '/import/confirm'])
def test_auth_required(client, path):
    response = client.get(BASE+path) if '/export/' in path else client.post(BASE+path,json={})
    assert response.status_code == 401


@pytest.mark.parametrize('date_value', ['20200101','2020-1-1','2020-02-30','yesterday'])
def test_export_date_validation(logged_in,date_value):
    assert logged_in.get(BASE+'/export/json',params={'from':date_value}).status_code == 400
    assert logged_in.get(BASE+'/export/csv',params={'module':'todo','to':date_value}).status_code == 400


def test_cross_user_token_and_original_ids(logged_in):
    client = logged_in
    data = exported(client)
    p = preview(client,data)
    with immediate_transaction(client.app.state.engine) as db:
        source = db.scalar(select(User))
        user = User(id=new_id(),username='other',password_hash=source.password_hash,created_at=1,updated_at=1)
        db.add(user)
        db.flush()
        db.add(UserSettings(user_id=user.id,primary_timezone='UTC',updated_at=1))
    client.post('/api/v1/auth/logout')
    assert client.post('/api/v1/auth/login',json={'username':'other','password':'password123'}).status_code == 200
    assert client.post(BASE+'/import/confirm',json={'preview_token':p['preview_token']}).status_code == 404
    result = client.post(BASE+'/import/preview',json={'format':'json','content':json.dumps(data)})
    assert result.status_code == 400
    assert not exported(client)['activity_categories']


def test_concurrent_record_and_journal_conflicts(logged_in):
    client = logged_in
    data = payload(client)
    p = preview(client,data)
    # The second confirmation observes the rows committed by the first one.
    other = preview(client,data)
    confirm(client,other)
    result = confirm(client,p)
    assert result['imported_count'] == 1  # Completed todos have no duplicate-title restriction.
    assert result['skipped_conflict_count'] == 3
    assert len(exported(client)['activity_records']) == 1
    assert exported(client)['journal_entries'][0]['count'] == 8


def test_primary_timezone_filter_and_future_date(logged_in,monkeypatch):
    client = logged_in
    data = payload(client)
    data['activity_records'][0].update(start_at='2019-12-31T16:00:00Z',end_at='2019-12-31T17:00:00Z')
    data['todo_items'][0]['created_at'] = '2019-12-31T16:00:00Z'
    data['todo_items'][1]['created_at'] = '2019-12-31T15:59:59Z'
    data['settings']['first_record_start_at'] = '2019-12-31T16:00:00Z'
    confirm(client,preview(client,data))
    filtered = client.get(BASE+'/export/json?from=2020-01-01&to=2020-01-01').json()
    assert len(filtered['activity_records']) == 1 and len(filtered['todo_items']) == 1
    assert len(filtered['journal_entries']) == 1
    import app.services.import_export_service as svc
    # UTC is still Jan 1, but Hong Kong has already reached Jan 2.
    monkeypatch.setattr(svc,'now_seconds',lambda:1577898000)
    data = exported(client)
    data['activity_records'] = []
    data['todo_items'] = []
    data['journal_entries'] = [row(item_id=data['journal_items'][0]['id'],entry_date='2020-01-02',count=1),
        row(item_id=data['journal_items'][0]['id'],entry_date='2020-01-03',count=1)]
    p = preview(client,data)
    assert p['importable_count'] == 1 and p['conflict_count'] == 1
    assert p['conflicts'][0]['reason'] == 'future_date'


def test_empty_instance_with_soft_deleted_history(logged_in):
    client = logged_in
    data = payload(client)
    confirm(client,preview(client,data))
    with immediate_transaction(client.app.state.engine) as db:
        db.scalar(select(ActivityRecord)).deleted_at = 1
        for todo in db.scalars(select(TodoItem)): todo.deleted_at = 1
        from sqlalchemy import delete
        db.execute(delete(JournalEntry))
    p = preview(client,data)
    assert p['is_empty_instance']
    confirm(client,p)
    assert canonical(exported(client)) == canonical(data)


def test_plan_is_read_only_unit(logged_in):
    client = logged_in
    with read_session(client.app.state.engine) as db:
        user_id = db.scalar(select(User.id))
        service = ImportExportService(db,user_id)
        from app.schemas.data import ImportPreviewRequest
        data = service.parse(ImportPreviewRequest(format='json',content=json.dumps(payload(client))))
        inserts, conflicts, summary, accepted = service.plan(data,restore=True)
        assert not db.new and not db.dirty and not db.deleted
        assert not conflicts and summary['records'] == 1
        assert inserts['activity_records'][0]['id'] == accepted['activity_records'][0]['id']


def test_expired_preview_cleanup(logged_in):
    client = logged_in
    p = preview(client,exported(client))
    client.app.state.import_previews[p['preview_token']]['expires_at'] = 0
    preview(client,exported(client))
    assert p['preview_token'] not in client.app.state.import_previews
