"""Calendar contracts, recurrence, exceptions, permissions and synchronization."""
from datetime import datetime, date
from types import SimpleNamespace
from zoneinfo import ZoneInfo
import pytest
from fastapi import HTTPException
from sqlalchemy import select
from app.db.session import immediate_transaction
from app.models import Calendar, CalendarEvent, User
from app.services import calendar_service
from app.services.recurrence import (schedule_dates, occurrence_times, occurrence_ordinal,
    matches_rule, previous_occurrence_before, next_occurrence_on_or_after)

BASE = '/api/v1/calendar'
TIMED = dict(title=' Meeting ', start_at='2026-01-05T10:00:00Z', end_at='2026-01-05T11:00:00Z', event_timezone='UTC')
ALLDAY = dict(title='Holiday', is_all_day=True, start_date='2026-01-05', end_date='2026-01-06')


def create(client, all_day=False, **patch):
    response = client.post(BASE+'/events', json={**(ALLDAY if all_day else TIMED), **patch})
    assert response.status_code == 201, response.text
    return response.json()


def query(client, start='2026-01-01T00:00:00Z', end='2026-03-01T00:00:00Z', **params):
    response = client.get(BASE+'/events', params={'from': start, 'to': end, **params})
    assert response.status_code == 200, response.text
    return response.json()['occurrences']


def edit(client, row, slot, scope='single', **patch):
    response = client.patch(BASE+'/events/'+row['id'], json=dict(scope=scope, occurrence_date=slot, **patch))
    assert response.status_code == 200, response.text
    return response.json()


def remove(client, row, slot, scope='single'):
    response = client.delete(BASE+'/events/'+row['id'], params=dict(scope=scope, occurrence_date=slot))
    assert response.status_code == 204, response.text


def series(client, count=5, freq='weekly', **patch):
    return create(client, recurrence=dict(freq=freq, end_type='count', count=count), **patch)


def raw_rows(client):
    with immediate_transaction(client.app.state.engine) as db:
        return [{c.name: getattr(r, c.name) for c in CalendarEvent.__table__.columns}
                for r in db.scalars(select(CalendarEvent))]


def test_seed_calendar_and_settings(logged_in):
    client = logged_in
    calendars = client.get(BASE+'/calendars').json()
    assert len(calendars) == 1
    row = calendars[0]
    assert (row['name'], row['color'], row['source_type']) == ('个人日程', '#A3B8D1', 'local')
    assert row['is_primary_local'] is row['is_selected'] is True
    assert row['read_only'] is row['is_google_primary'] is False
    changed = client.patch(BASE+'/calendars/'+row['id'], json=dict(name=' Work ', color='#abcdef', is_selected=False))
    assert changed.status_code == 200
    assert changed.json()['name'] == 'Work' and changed.json()['version'] == 2
    create(client)
    assert query(client) == []
    assert len(query(client, include_unselected=True, calendar_id=row['id'])) == 1
    assert query(client, calendar_id='missing') == []
    for body in [dict(name=' '), dict(name='x'*101), dict(name=None), dict(color='red'), dict(color='#12345g'), dict(is_selected=None), dict(read_only=True)]:
        assert client.patch(BASE+'/calendars/'+row['id'], json=body).status_code == 422
    assert client.patch(BASE+'/calendars/missing', json={'name':'x'}).status_code == 404


@pytest.mark.parametrize('all_day', [False, True])
def test_crud(logged_in, all_day):
    row = create(logged_in, all_day, color='#123456')
    assert row['title'] == ('Holiday' if all_day else 'Meeting')
    assert row['reminders'] == ([dict(days_before=1,time_hhmm='18:00',timezone='UTC')] if all_day else [dict(minutes_before=30)])
    assert logged_in.get(BASE+'/events/'+row['id']).json() == row
    changed = logged_in.patch(BASE+'/events/'+row['id'], json=dict(title=' Changed ',color=None,description='Details',location='Room',reminders=[]))
    assert changed.status_code == 200, changed.text
    data = changed.json()
    assert (data['title'],data['color'],data['description'],data['location'],data['reminders']) == ('Changed',None,'Details','Room',[])
    assert data['version'] == 2 and query(logged_in)[0]['event_id'] == row['id']
    assert logged_in.delete(BASE+'/events/'+row['id']).status_code == 204
    assert query(logged_in) == []
    assert logged_in.get(BASE+'/events/'+row['id']).status_code == 404


@pytest.mark.parametrize('patch', [
    {'title':' '},{'title':'x'*201},{'title':None},{'color':'#xyzxyz'},
    {'start_at':'2026-01-05T10:00:00'},{'start_at':123},{'end_at':'2026-01-05T10:00:00Z'},
    {'event_timezone':'Invalid/Zone'},{'start_date':'2026-01-05'},{'is_all_day':True},
    {'recurrence':{'freq':'hourly'}},{'recurrence':{'freq':'daily','interval':0}},
    {'recurrence':{'freq':'daily','end_type':'until'}},{'recurrence':{'freq':'daily','end_type':'count'}},
    {'recurrence':{'freq':'daily','end_type':'count','count':0}},
    {'recurrence':{'freq':'daily','end_type':'count','count':2,'until_date':'2026-02-01'}},
    {'recurrence':{'freq':'daily','end_type':'never','count':2}},
    {'recurrence':{'freq':'daily','end_type':'until','until_date':'2026-02-01','count':2}},
    {'reminders':[{'minutes_before':-1}]},{'reminders':[{'minutes_before':True}]},
    {'reminders':[{'minutes_before':2,'days_before':1}]},
    {'reminders':[{'days_before':1,'time_hhmm':'18:00','timezone':'UTC'}]},
])
def test_timed_validation(logged_in, patch):
    assert logged_in.post(BASE+'/events',json={**TIMED,**patch}).status_code == 422
    assert query(logged_in) == []


@pytest.mark.parametrize('patch', [
    {'start_date':'2026-02-30'},{'end_date':'2026-01-04'},{'start_date':'2026-1-5'},
    {'start_at':'2026-01-05T10:00:00Z'},{'reminders':[{'minutes_before':30}]},
    {'reminders':[{'days_before':1,'time_hhmm':'24:00','timezone':'UTC'}]},
    {'reminders':[{'days_before':1,'time_hhmm':'18:00','timezone':'Bad/Zone'}]},
    {'reminders':[{'days_before':1,'time_hhmm':'18:00'}]},
])
def test_all_day_validation(logged_in, patch):
    assert logged_in.post(BASE+'/events',json={**ALLDAY,**patch}).status_code == 422


def test_partial_validation_and_type_conversion(logged_in):
    row = create(logged_in)
    for patch in [dict(title=None),dict(start_at=None),dict(end_at='2026-01-05T09:00:00Z'),dict(start_date='2026-01-01')]:
        assert logged_in.patch(BASE+'/events/'+row['id'],json=patch).status_code == 422
    response = logged_in.patch(BASE+'/events/'+row['id'],json=dict(is_all_day=True,start_date='2026-01-05',end_date='2026-01-05'))
    assert response.status_code == 200, response.text
    assert response.json()['start_at'] is None and response.json()['reminders'][0]['days_before'] == 1


def test_timezone_fallback_and_boundaries(logged_in):
    client = logged_in
    assert client.patch('/api/v1/settings',json={'primary_timezone':'Asia/Hong_Kong'}).status_code == 200
    row = create(client,event_timezone=None)
    assert row['event_timezone'] == 'Asia/Hong_Kong'
    day = create(client,True,start_date='2026-01-05',end_date='2026-01-05')
    assert day['reminders'][0]['timezone'] == 'Asia/Hong_Kong'
    for tz in ['Asia/Hong_Kong','America/New_York']:
        results = query(client,tz=tz)
        assert next(r for r in results if r['id']==row['id'])['start_at'] == row['start_at']
        assert next(r for r in results if r['id']==day['id'])['start_date'] == '2026-01-05'
    assert len(query(client,'2026-01-04T16:00:00Z','2026-01-05T00:00:00Z',tz='Asia/Hong_Kong')) == 1
    assert query(client,'2026-01-05T16:00:00Z','2026-01-06T00:00:00Z',tz='Asia/Hong_Kong') == []
    for params in [dict(tz='Bad/Zone'),{'from':'2026-01-01T00:00:00'},{'to':'2025-01-01T00:00:00Z'}]:
        assert client.get(BASE+'/events',params={'from':'2026-01-01T00:00:00Z','to':'2026-03-01T00:00:00Z',**params}).status_code == 422


@pytest.mark.parametrize('freq,start,end,expected', [
    ('daily','2026-01-05','2026-01-09',['2026-01-05','2026-01-06','2026-01-07']),
    ('weekly','2026-01-05','2026-02-01',['2026-01-05','2026-01-12','2026-01-19']),
    ('monthly','2026-01-31','2026-08-01',['2026-01-31','2026-03-31','2026-05-31']),
    ('yearly','2024-02-29','2033-01-01',['2024-02-29','2028-02-29','2032-02-29']),
])
@pytest.mark.parametrize('all_day',[False,True])
def test_recurrence_dates(logged_in,freq,start,end,expected,all_day):
    recurrence = dict(freq=freq,end_type='count',count=3)
    patch = dict(start_date=start,end_date=start) if all_day else dict(start_at=start+'T10:00:00Z',end_at=start+'T11:00:00Z')
    create(logged_in,all_day,recurrence=recurrence,**patch)
    results = query(logged_in,start+'T00:00:00Z',end+'T00:00:00Z')
    assert [r['occurrence_date'] for r in results] == expected
    assert all(r['is_recurring'] and not r['is_exception'] for r in results)


def test_helpers():
    master = SimpleNamespace(is_all_day=True,start_date='2026-01-31',end_date='2026-02-02',recurrence_freq='monthly',recurrence_interval=1,recurrence_end_type='count',recurrence_count=3,recurrence_until_date=None)
    assert occurrence_ordinal(master,'2026-05-31') == 3
    assert occurrence_ordinal(master,'2026-02-28') is None
    assert previous_occurrence_before(master,'2026-04-01') == date(2026,3,31)
    assert next_occurrence_on_or_after(master,'2026-02-01') == date(2026,3,31)
    assert next_occurrence_on_or_after(master,'2027-01-01') is None
    assert occurrence_times(master,'2026-03-31')['end_date'] == '2026-04-02'
    master.recurrence_freq='daily'; master.recurrence_interval=2
    master.recurrence_end_type='until'; master.recurrence_until_date='2026-02-04'
    assert [d.isoformat() for d in schedule_dates(master)] == ['2026-01-31','2026-02-02','2026-02-04']
    assert matches_rule(master,'2026-02-04') and not matches_rule(master,'2026-02-06')


@pytest.mark.parametrize('start,end,range_end,hours,utc_starts', [
    ('2026-03-07T14:00:00Z','2026-03-07T15:00:00Z','2026-03-11T00:00:00Z',[9,9,9],['14:00','13:00','13:00']),
    ('2026-10-31T13:00:00Z','2026-10-31T14:00:00Z','2026-11-04T00:00:00Z',[9,9,9],['13:00','14:00','14:00']),
    ('2026-03-07T07:30:00Z','2026-03-07T08:30:00Z','2026-03-11T00:00:00Z',[2,3,2],['07:30','07:30','06:30']),
    ('2026-10-31T05:30:00Z','2026-10-31T06:30:00Z','2026-11-04T00:00:00Z',[1,1,1],['05:30','05:30','06:30']),
])
def test_dst(logged_in,start,end,range_end,hours,utc_starts):
    series(logged_in,count=3,freq='daily',start_at=start,end_at=end,event_timezone='America/New_York')
    results = query(logged_in,start[:10]+'T00:00:00Z',range_end)
    starts = [datetime.fromisoformat(r['start_at'].replace('Z','+00:00')) for r in results]
    assert [s.astimezone(ZoneInfo('America/New_York')).hour for s in starts] == hours
    assert [s.strftime('%H:%M') for s in starts] == utc_starts
    assert all((datetime.fromisoformat(r['end_at'].replace('Z','+00:00'))-s).total_seconds()==3600 for r,s in zip(results,starts))


def test_single_edit_delete_count(logged_in):
    row = series(logged_in,count=3)
    override = edit(logged_in,row,'2026-01-12',title='Changed',start_at='2026-02-10T10:00:00Z',end_at='2026-02-10T11:00:00Z')
    edit(logged_in,row,'2026-01-12',title='Changed again')
    assert len([r for r in raw_rows(logged_in) if r['recurring_master_id']]) == 1
    outside = query(logged_in,'2026-02-10T00:00:00Z','2026-02-11T00:00:00Z')
    assert len(outside)==1 and outside[0]['occurrence_date']=='2026-01-12'
    assert outside[0]['event_id']==override['id'] and outside[0]['is_exception']
    remove(logged_in,row,'2026-01-12')
    assert [r['occurrence_date'] for r in query(logged_in)] == ['2026-01-05','2026-01-19']
    assert logged_in.get(BASE+'/events/'+row['id']).json()['recurrence']['count']==3
    edit(logged_in,row,'2026-01-12',title='Restored')
    assert len(query(logged_in))==3
    assert logged_in.patch(BASE+'/events/'+override['id'],json={'title':'Direct'}).status_code==200


@pytest.mark.parametrize('method',['PATCH','DELETE'])
def test_required_scope_and_valid_slot(logged_in,method):
    row = series(logged_in)
    for fields in [{},{'scope':'single'},{'occurrence_date':'2026-01-12'}]:
        response = (logged_in.patch(BASE+'/events/'+row['id'],json={**fields,'title':'new'}) if method=='PATCH' else logged_in.delete(BASE+'/events/'+row['id'],params=fields))
        assert response.status_code==400 and response.json()['detail']['code']=='RECURRENCE_SCOPE_REQUIRED'
    for slot in ['2025-12-29','2026-01-06','2026-02-09']:
        fields=dict(scope='single',occurrence_date=slot)
        response = (logged_in.patch(BASE+'/events/'+row['id'],json={**fields,'title':'new'}) if method=='PATCH' else logged_in.delete(BASE+'/events/'+row['id'],params=fields))
        assert response.status_code==400 and response.json()['detail']['code']=='INVALID_OCCURRENCE'


@pytest.mark.parametrize('first',[False,True])
@pytest.mark.parametrize('change_weekday',[False,True])
def test_split_exception_reconciliation(logged_in,first,change_weekday):
    row=series(logged_in)
    override=edit(logged_in,row,'2026-01-19',title='Custom')
    remove(logged_in,row,'2026-01-26')
    slot='2026-01-05' if first else '2026-01-12'
    day=('2026-01-06' if first else '2026-01-13') if change_weekday else slot
    new=edit(logged_in,row,slot,'this_and_following',title='New',start_at=day+'T12:00:00Z',end_at=day+'T13:00:00Z')
    assert (new['id']==row['id'])==first
    assert new['recurrence']['count']==(5 if first else 4)
    rows=raw_rows(logged_in)
    custom=next(r for r in rows if r['id']==override['id'])
    cancelled=next(r for r in rows if r['is_cancelled_exception'])
    if change_weekday:
        assert custom['recurring_master_id'] is custom['original_occurrence_date'] is None
        assert cancelled['deleted_at'] is not None and len(query(logged_in))==6
    else:
        assert custom['recurring_master_id']==cancelled['recurring_master_id']==new['id']
        assert cancelled['deleted_at'] is None and len(query(logged_in))==4
    if not first:
        assert logged_in.get(BASE+'/events/'+row['id']).json()['recurrence']['count']==1
        assert query(logged_in)[0]['title']=='Meeting'


@pytest.mark.parametrize('recurrence,expected',[
    (None,4),({'freq':'daily'},4),({'freq':'daily','end_type':'count','count':2},2),
    ({'freq':'daily','end_type':'until','until_date':'2026-01-14'},3),
])
def test_split_remaining_count(logged_in,recurrence,expected):
    row=series(logged_in)
    new=edit(logged_in,row,'2026-01-12','this_and_following',**({'recurrence':recurrence} if recurrence else {}))
    results=query(logged_in)
    assert len([r for r in results if r['master_id']==new['id']])==expected
    assert len(results)==expected+1


def test_explicit_clear(logged_in):
    row=series(logged_in,color='#123456')
    new=edit(logged_in,row,'2026-01-12','this_and_following',recurrence=None,color=None)
    assert new['recurrence'] is new['color'] is None
    results=query(logged_in)
    assert len(results)==2 and results[1]['is_recurring'] is False


@pytest.mark.parametrize('first',[True,False])
def test_delete_following(logged_in,first):
    row=series(logged_in)
    edit(logged_in,row,'2026-01-19',title='custom')
    remove(logged_in,row,'2026-01-26')
    remove(logged_in,row,'2026-01-05' if first else '2026-01-12','this_and_following')
    assert [r['occurrence_date'] for r in query(logged_in)]==([] if first else ['2026-01-05'])
    assert all(r['deleted_at'] is not None for r in raw_rows(logged_in) if r['recurring_master_id'])


def test_split_via_override_until(logged_in):
    row=create(logged_in,recurrence=dict(freq='weekly',end_type='until',until_date='2026-02-02'))
    override=edit(logged_in,row,'2026-01-12',title='custom')
    new=edit(logged_in,override,'2026-01-12','this_and_following',title='new')
    assert new['id']!=row['id']
    assert logged_in.get(BASE+'/events/'+row['id']).json()['recurrence']['until_date']=='2026-01-11'
    assert len(query(logged_in))==5


def test_all_day_split_clipping(logged_in):
    row=create(logged_in,True,recurrence=dict(freq='weekly',end_type='count',count=4))
    edit(logged_in,row,'2026-01-12','this_and_following',start_date='2026-01-13',end_date='2026-01-14')
    assert [r['start_date'] for r in query(logged_in)]==['2026-01-05','2026-01-13','2026-01-20','2026-01-27']
    with immediate_transaction(logged_in.app.state.engine) as db:
        db.get(CalendarEvent,row['id']).display_from_date='2026-01-06'
    assert query(logged_in,'2026-01-05T00:00:00Z','2026-01-06T00:00:00Z')==[]
    visible=query(logged_in,'2026-01-06T00:00:00Z','2026-01-07T00:00:00Z')[0]
    assert visible['start_date']=='2026-01-05' and visible['display_from_date']=='2026-01-06'


def test_google_guard_clipping(logged_in):
    row=create(logged_in,start_at='2026-01-04T22:00:00Z',end_at='2026-01-05T02:00:00Z')
    with immediate_transaction(logged_in.app.state.engine) as db:
        user=db.scalar(select(User))
        db.add(Calendar(id='google',user_id=user.id,source_type='google',name='Google',color='#000000',external_id='g',read_only=1,created_at=1,updated_at=1))
        db.flush()
        event=db.get(CalendarEvent,row['id']); event.calendar_id='google'
        event.display_from_at=int(datetime.fromisoformat('2026-01-05T00:00:00+00:00').timestamp())
    assert query(logged_in,'2026-01-04T00:00:00Z','2026-01-05T00:00:00Z')==[]
    visible=query(logged_in,'2026-01-05T00:00:00Z','2026-01-06T00:00:00Z')[0]
    assert visible['start_at']=='2026-01-04T22:00:00Z' and visible['display_from_at']=='2026-01-05T00:00:00Z'
    assert visible['read_only'] and visible['calendar_source_type']=='google'
    for method,path,body in [('POST',BASE+'/events',{**TIMED,'calendar_id':'google'}),('PATCH',BASE+'/events/'+row['id'],{'title':'x'}),('DELETE',BASE+'/events/'+row['id'],None),('PATCH',BASE+'/calendars/google',{'name':'x'})]:
        response=logged_in.request(method,path,json=body)
        assert response.status_code==403 and response.json()['detail']['code']=='CALENDAR_READ_ONLY'
    assert logged_in.patch(BASE+'/calendars/google',json={'is_selected':False}).status_code==200
    # Started Google history remains visible even while its calendar is unselected.
    assert len(query(logged_in)) == len(query(logged_in, include_unselected=True)) == 1


@pytest.mark.parametrize('scope',['read','write'])
def test_pat_permissions(logged_in,scope):
    row=create(logged_in)
    calendar=logged_in.get(BASE+'/calendars').json()[0]
    token=logged_in.post('/api/v1/tokens',json={'name':'calendar','scope':scope}).json()['token']
    logged_in.cookies.clear()
    headers={'Authorization':'Bearer '+token}
    for path in [BASE+'/calendars',BASE+'/events/'+row['id'],BASE+'/events?from=2026-01-01T00:00:00Z&to=2026-03-01T00:00:00Z']:
        assert logged_in.get(path,headers=headers).status_code==200
    for method,path,body,status in [('POST',BASE+'/events',TIMED,201),('PATCH',BASE+'/events/'+row['id'],{'title':'new'},200),('PATCH',BASE+'/calendars/'+calendar['id'],{'is_selected':True},200),('DELETE',BASE+'/events/'+row['id'],None,204)]:
        assert logged_in.request(method,path,json=body,headers=headers).status_code==(status if scope=='write' else 403)


def test_websocket_broadcast(logged_in):
    with logged_in.websocket_connect('/api/v1/ws') as ws:
        row=create(logged_in)
        message=ws.receive_json()
        assert message['type']=='sync.changed' and message['module']=='calendar' and message['reason']=='calendar.event_created'
        logged_in.patch(BASE+'/events/'+row['id'],json={'title':'new'})
        assert ws.receive_json()['module']=='calendar'
        logged_in.delete(BASE+'/events/'+row['id'])
        assert ws.receive_json()['reason']=='calendar.event_deleted'
        calendar=logged_in.get(BASE+'/calendars').json()[0]
        logged_in.patch(BASE+'/calendars/'+calendar['id'],json={'name':'new'})
        assert ws.receive_json()['reason']=='calendar.updated'


def test_isolation(logged_in):
    row=create(logged_in)
    with immediate_transaction(logged_in.app.state.engine) as db:
        assert calendar_service.list_calendars(db,'other')==[]
        for function,args in [(calendar_service.get_event,(row['id'],)),(calendar_service.calendar_row,(row['calendar_id'],))]:
            with pytest.raises(HTTPException) as error:
                function(db,'other',*args)
            assert error.value.status_code==404


def test_authentication(client):
    assert client.get(BASE+'/calendars').status_code==401
    assert client.post(BASE+'/events',json=TIMED).status_code==401


@pytest.mark.parametrize('via_override', [False, True])
def test_following_edit_replaces_split_slot_override(logged_in, via_override):
    master = series(logged_in, count=5)
    second = edit(logged_in, master, '2026-01-12', title='Single second',
        start_at='2026-01-12T15:00:00Z', end_at='2026-01-12T16:00:00Z')
    fourth = edit(logged_in, master, '2026-01-26', title='Independent fourth')
    new = edit(logged_in, second if via_override else master, '2026-01-12',
        'this_and_following', title='Following', start_at='2026-01-12T12:00:00Z',
        end_at='2026-01-12T13:00:00Z')
    occurrences = query(logged_in)
    assert [r['title'] for r in occurrences] == ['Meeting', 'Following', 'Following', 'Independent fourth', 'Following']
    assert [r['start_at'][11:16] for r in occurrences] == ['10:00', '12:00', '12:00', '10:00', '12:00']
    assert [r['end_at'][11:16] for r in occurrences] == ['11:00', '13:00', '13:00', '11:00', '13:00']
    stored = {r['id']: r for r in raw_rows(logged_in)}
    assert stored[second['id']]['deleted_at'] is not None
    assert stored[fourth['id']]['recurring_master_id'] == new['id']


@pytest.mark.parametrize('end_rule', [dict(end_type='count', count=5),
    dict(end_type='until', until_date='2026-02-02')])
@pytest.mark.parametrize('rule', [dict(freq='daily'), dict(freq='weekly', interval=2)])
def test_following_frequency_edit_preserves_original_end(logged_in, end_rule, rule):
    master = create(logged_in, recurrence=dict(freq='weekly', **end_rule))
    new = edit(logged_in, master, '2026-01-12', 'this_and_following', recurrence=rule)
    assert new['recurrence']['end_type'] == end_rule['end_type']
    if end_rule['end_type'] == 'count':
        assert new['recurrence']['count'] == 4
        assert len([r for r in query(logged_in, end='2026-04-01T00:00:00Z') if r['master_id'] == new['id']]) == 4
    else:
        assert new['recurrence']['until_date'] == '2026-02-02'
        assert all(r['occurrence_date'] <= '2026-02-02' for r in query(logged_in))
