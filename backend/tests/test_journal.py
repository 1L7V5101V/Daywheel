from datetime import datetime, timezone
from concurrent.futures import ThreadPoolExecutor
import pytest
from fastapi import HTTPException
from sqlalchemy import select
from app.db.session import immediate_transaction
from app.models import User, JournalEntry, JournalItem
from app.services.journal_service import JournalService
from app.services.journal_stats import summary
from datetime import date

BASE = '/api/v1/journal'


@pytest.fixture
def clock(monkeypatch):
    value = [int(datetime(2026, 11, 27, 5, tzinfo=timezone.utc).timestamp())]
    monkeypatch.setattr('app.services.journal_service.now_seconds', lambda: value[0])
    return value


def create(client, name='Water'):
    r = client.post(BASE+'/items', json=dict(name=name, icon='💧', color='#AABBcc'))
    assert r.status_code == 201, r.text
    return r.json()


def increment(client, id, day='2026-11-01'):
    return client.post(BASE+'/entries/increment', json=dict(item_id=id, entry_date=day))


def action(client, id, verb):
    return client.post(f'{BASE}/items/{id}/{verb}')


def test_item_lifecycle(logged_in, clock):
    c = logged_in
    a = create(c, '  Water  ')
    b = create(c, 'Other')
    assert a['name'] == 'Water' and a['normalized_name'] == 'water'
    assert a['created_at'] == a['updated_at'] == '2026-11-27T05:00:00Z'
    assert not a['has_entries']
    assert c.patch(f"{BASE}/items/{a['id']}", json={'icon':'🥛', 'color':'#123456'}).json()['icon'] == '🥛'
    r = c.put(BASE+'/items/display-order', json={'items':[{'id':b['id'],'display_order':-1},{'id':a['id'],'display_order':-2}]})
    assert r.status_code == 200 and [x['id'] for x in r.json()][:2] == [a['id'],b['id']]
    assert action(c,a['id'],'archive').json()['archived_at'].endswith('Z')
    assert a['id'] not in [x['id'] for x in c.get(BASE+'/items').json()]
    assert a['id'] in [x['id'] for x in c.get(BASE+'/items?include_archived=true').json()]
    assert action(c,a['id'],'restore').status_code == 200
    assert c.delete(f"{BASE}/items/{a['id']}").status_code == 204
    assert c.patch(f"{BASE}/items/{a['id']}",json={'name':'gone'}).status_code == 404
    increment(c,b['id'])
    assert c.delete(f"{BASE}/items/{b['id']}").json()['detail']['code'] == 'JOURNAL_ITEM_HAS_ENTRIES'
    assert next(x for x in c.get(BASE+'/items').json() if x['id']==b['id'])['has_entries']


@pytest.mark.parametrize('name',['Water',' water ','WATER'])
@pytest.mark.parametrize('operation',['create','rename','restore'])
def test_duplicates(logged_in, name, operation):
    c = logged_in
    a = create(c,'other')
    if operation == 'restore':
        action(c,a['id'],'archive')
        c.patch(f"{BASE}/items/{a['id']}",json={'name':name})
    create(c)
    if operation == 'create':
        r = c.post(BASE+'/items',json=dict(name=name,icon='x',color='#112233'))
    elif operation == 'rename':
        r = c.patch(f"{BASE}/items/{a['id']}",json={'name':name})
    else:
        r = action(c,a['id'],'restore')
    assert r.status_code == 409
    assert r.json()['detail'] == {'code':'JOURNAL_DUPLICATE_NAME','message':'已有同名的日志项'}


@pytest.mark.parametrize('field,value',[('name',''),('name','  '),('name','x'*101),('name',None),('icon',''),('icon','  '),('icon',None),('color','#12345'),('color','red'),('color',None)])
@pytest.mark.parametrize('method',['POST','PATCH'])
def test_item_validation(logged_in, field, value, method):
    a = create(logged_in)
    body = dict(name='other',icon='x',color='#123456') if method == 'POST' else {}
    body[field] = value
    path = BASE+'/items' + (f"/{a['id']}" if method=='PATCH' else '')
    assert logged_in.request(method,path,json=body).status_code == 422


def test_increment_clear_archive(logged_in, clock):
    c = logged_in
    id = create(c)['id']
    first = increment(c,id).json()
    assert first['count']==1 and first['version']==1
    assert first['entry_date']=='2026-11-01' and first['created_at'].endswith('Z')
    for i in range(2,102):
        r = increment(c,id)
        assert r.status_code==200 and r.json()['count']==min(i,99)
        assert r.json()['version']==i and r.json()['id']==first['id']
    entries = c.get(BASE+'/entries',params={'from_date':'2026-11-01','to_date':'2026-11-30'}).json()
    assert entries['recorded_dates']==['2026-11-01']
    assert entries['server_today']=='2026-11-27'
    action(c,id,'archive')
    assert increment(c,id).json()['detail']['code']=='JOURNAL_ITEM_ARCHIVED'
    for _ in range(2):
        assert c.delete(BASE+'/entries',params=dict(item_id=id,entry_date='2026-11-01')).json()==dict(item_id=id,entry_date='2026-11-01',count=0)
    assert c.get(BASE+'/entries?from_date=2026-11-01&to_date=2026-11-30').json()['recorded_dates']==[]


def test_primary_timezone(logged_in, clock):
    c = logged_in
    id = create(c)['id']
    for tz, today, future in [('Pacific/Honolulu','2026-11-26','2026-11-27'),('Asia/Tokyo','2026-11-27','2026-11-28')]:
        assert c.patch('/api/v1/settings',json={'primary_timezone':tz}).status_code==200
        data=c.get(BASE+'/entries?from_date=2026-11-01&to_date=2026-11-30').json()
        assert data['server_today']==today and data['primary_timezone']==tz
        assert increment(c,id,today).status_code==200
        for r in [increment(c,id,future),c.delete(BASE+'/entries',params=dict(item_id=id,entry_date=future))]:
            assert r.status_code==400 and r.json()['detail']['code']=='FUTURE_DATE_NOT_ALLOWED'
    assert c.get(BASE+'/entries?from_date=2026-11-01&to_date=2026-11-30').json()['recorded_dates']==['2026-11-26','2026-11-27']


@pytest.mark.parametrize('params',[{'from_date':'20261101','to_date':'2026-11-30'},{'from_date':'2026-02-30','to_date':'2026-11-30'},{'from_date':'2026-11-30','to_date':'2026-11-01'},{'from_date':'2026-1-01','to_date':'2026-11-30'}])
def test_entry_query_validation(logged_in,params):
    assert logged_in.get(BASE+'/entries',params=params).status_code==422


@pytest.mark.parametrize('day',['20261101','2026-02-30','2026-1-01','2026-11-01T00:00:00Z',None])
def test_entry_body_validation(logged_in,day):
    assert increment(logged_in,create(logged_in)['id'],day).status_code==422


def test_statistics(logged_in,clock):
    c=logged_in
    a,b=create(c)['id'],create(c,'Read')['id']
    for i in range(1,19):
        increment(c,a,f'2026-11-{i:02d}')
    for day in [2,3,5]:
        increment(c,b,f'2026-11-{day:02d}')
    params=[('item_ids',a),('item_ids',b),('month','2026-11'),('year','2026')]
    data=c.get(BASE+'/stats',params=params).json()
    assert len(data['month_days'])==30 and len(data['year_series'][0]['days'])==365
    assert data['month_max_counts']=={a:1,b:1}
    s=data['month_summary']
    assert s['elapsed_days']==27 and s['items'][0]['recorded_days']==18
    assert s['items'][0]['ratio']==18/27 and s['items'][0]['longest_streak']==18
    assert s['items'][1]['longest_streak']==2 and s['co_occurrence']==dict(days=3,ratio=3/27)
    increment(c,a)
    action(c,a,'archive')
    c.patch(f'{BASE}/items/{a}',json={'name':'Renamed','color':'#112233'})
    data=c.get(BASE+'/stats',params={'item_ids':a}).json()
    assert data['items'][0]['archived'] and data['items'][0]['name']=='Renamed'
    assert data['month_max_counts'][a]==2 and data['year_series'][0]['max_count']==2
    assert data['month_summary']['co_occurrence'] is None
    data=c.get(BASE+'/stats',params={'item_ids':f'{a},{b},{a}','month':'2027-01','year':'2027'}).json()
    assert len(data['items'])==2
    for s in [data['month_summary'],data['year_summary']]:
        assert s['elapsed_days']==0 and s['items'][0]['ratio']==0 and s['co_occurrence']==dict(days=0,ratio=0.0)
    assert c.get(BASE+'/stats?item_ids=missing').status_code==404
    assert c.get(BASE+'/stats').json()['items']==[]


@pytest.mark.parametrize('params',[{'month':'2026-13'},{'month':'202611'},{'month':'0000-01'},{'year':'0000'},{'year':'26'},{'year':'10000'},{'month':''}])
def test_stats_validation(logged_in,params):
    assert logged_in.get(BASE+'/stats',params=params).status_code==422


@pytest.mark.parametrize('scope',['read','write'])
def test_pat(logged_in,clock,scope):
    c=logged_in
    id=create(c)['id']
    token=c.post('/api/v1/tokens',json={'name':'journal','scope':scope}).json()['token']
    c.cookies.clear()
    h={'Authorization':'Bearer '+token}
    for path in ['/items','/entries?from_date=2026-11-01&to_date=2026-11-30','/stats?item_ids='+id]:
        assert c.get(BASE+path,headers=h).status_code==200
    requests=[('POST','/items',dict(name='new',icon='x',color='#112233'),201),
        ('PATCH','/items/'+id,{'name':'rename'},200),
        ('PUT','/items/display-order',{'items':[{'id':id,'display_order':0}]},200),
        ('POST','/entries/increment',dict(item_id=id,entry_date='2026-11-01'),200),
        ('DELETE',f'/entries?item_id={id}&entry_date=2026-11-01',None,200),
        ('POST',f'/items/{id}/archive',None,200),('POST',f'/items/{id}/restore',None,200),
        ('DELETE','/items/'+id,None,204)]
    for method,path,body,status in requests:
        assert c.request(method,BASE+path,headers=h,json=body).status_code==(status if scope=='write' else 403)


def test_concurrent_atomic_increment(logged_in,clock):
    c=logged_in
    id=create(c)['id']
    with immediate_transaction(c.app.state.engine) as db:
        uid=db.scalar(select(User.id))
    def work(_):
        with immediate_transaction(c.app.state.engine) as db:
            return JournalService(db,uid).increment(id,'2026-11-01')['count']
    with ThreadPoolExecutor(max_workers=4) as pool:
        assert sorted(pool.map(work,range(12)))==list(range(1,13))


def test_user_isolation(logged_in,clock):
    c=logged_in
    id=create(c)['id']
    increment(c,id)
    with immediate_transaction(c.app.state.engine) as db:
        svc=JournalService(db,'other')
        assert svc.list(True)==[]
        assert not svc.has_entries(id)
        for key in [id,'missing']:
            with pytest.raises(HTTPException) as error:
                svc.get(key)
            assert error.value.status_code==404
        assert db.scalar(select(JournalEntry.count).where(JournalEntry.item_id==id))==1


def test_order_rollback(logged_in):
    c=logged_in
    id=create(c)['id']
    before=c.get(BASE+'/items').json()
    assert c.put(BASE+'/items/display-order',json={'items':[{'id':id,'display_order':-10},{'id':'missing','display_order':0}]}).status_code==404
    assert c.get(BASE+'/items').json()==before
    assert c.put(BASE+'/items/display-order',json={'items':[{'id':id,'display_order':1},{'id':id,'display_order':2}]}).status_code==422


def test_summary_boundaries():
    class Item:
        id='a'; name='A'; icon='x'; color='#112233'; archived_at=None
    item=Item()
    counts={('a','2024-02-28'):1,('a','2024-02-29'):2,('a','2024-03-01'):1}
    s=summary(date(2024,2,1),date(2024,2,29),date(2026,11,27),[item],counts)
    assert s['elapsed_days']==29 and s['items'][0]['longest_streak']==2
    s=summary(date(2024,1,1),date(2024,12,31),date(2024,2,28),[item],counts)
    assert s['elapsed_days']==59 and s['items'][0]['recorded_days']==1


def test_auth_required(client):
    assert client.get(BASE+'/items').status_code==401
    assert client.post(BASE+'/entries/increment',json=dict(item_id='missing',entry_date='2026-11-01')).status_code==401


@pytest.mark.parametrize('operation',['patch','archive','restore','delete','increment','clear','stats'])
def test_missing_resources(logged_in,clock,operation):
    c=logged_in
    if operation=='patch':
        r=c.patch(BASE+'/items/missing',json={'name':'new'})
    elif operation in {'archive','restore'}:
        r=action(c,'missing',operation)
    elif operation=='delete':
        r=c.delete(BASE+'/items/missing')
    elif operation=='increment':
        r=increment(c,'missing')
    elif operation=='clear':
        r=c.delete(BASE+'/entries?item_id=missing&entry_date=2026-11-01')
    else:
        r=c.get(BASE+'/stats?item_ids=missing')
    assert r.status_code==404


def test_unique_index_fallback(logged_in,monkeypatch):
    create(logged_in)
    with pytest.raises(HTTPException) as error:
        with immediate_transaction(logged_in.app.state.engine) as db:
            svc=JournalService(db,db.scalar(select(User.id)))
            monkeypatch.setattr(svc,'check_name',lambda *args: None)
            svc.create(dict(name='WATER',icon='x',color='#112233'))
    assert error.value.status_code==409 and error.value.detail['code']=='JOURNAL_DUPLICATE_NAME'


def test_stats_past_leap_year_and_future_records(logged_in,clock):
    c=logged_in
    id=create(c)['id']
    increment(c,id,'2024-02-29')
    with immediate_transaction(c.app.state.engine) as db:
        uid=db.scalar(select(User.id))
        db.add(JournalEntry(id='future-entry',user_id=uid,item_id=id,entry_date='2026-11-30',count=3,created_at=1,updated_at=1,version=1))
    d=c.get(BASE+'/stats',params=dict(item_ids=id,month='2024-02',year='2024')).json()
    assert d['month_summary']['elapsed_days']==29 and d['year_summary']['elapsed_days']==366
    assert len(d['year_series'][0]['days'])==366
    d=c.get(BASE+'/stats',params=dict(item_ids=id)).json()
    assert d['month_max_counts'][id]==3
    assert d['month_summary']['items'][0]['recorded_days']==0
    assert d['year_summary']['items'][0]['recorded_days']==0


def test_archive_restore_idempotency(logged_in,clock):
    c=logged_in
    id=create(c)['id']
    a=action(c,id,'archive').json()
    assert action(c,id,'archive').json()==a
    r=action(c,id,'restore').json()
    assert action(c,id,'restore').json()==r
    assert r['version']==a['version']+1 and r['created_at']==a['created_at']
