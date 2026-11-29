import pytest
from sqlalchemy import select

from app.db.session import immediate_transaction
from app.models import Calendar, CalendarEvent, User
from app.services.ics_export import escape_text, fold_line, future_rule, timezone_lines, zone_transitions
from app.services.seed_service import new_id

BASE = '/api/v1/calendar'
EXPORT = '/api/v1/data/export/ics'


def create(client, **changes):
    values = dict(title='Meeting', start_at='2027-01-05T10:00:00Z', end_at='2027-01-05T11:00:00Z',
                  event_timezone='UTC')
    values.update(changes)
    response = client.post(BASE + '/events', json=values)
    assert response.status_code == 201, response.text
    return response.json()


def export(client, **params):
    response = client.get(EXPORT, params=params)
    assert response.status_code == 200, response.text
    assert response.headers['content-type'] == 'text/calendar; charset=utf-8'
    assert response.headers['content-disposition'] == 'attachment; filename="daywheel-calendar.ics"'
    assert response.content.endswith(b'END:VCALENDAR\r\n')
    assert b'\n' not in response.content.replace(b'\r\n', b'')
    return response.text.replace('\r\n ', '')


def test_empty_and_timed_text_alarm(logged_in):
    content = export(logged_in)
    assert content == ('BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Daywheel//Calendar//EN\r\n'
                       'CALSCALE:GREGORIAN\r\nEND:VCALENDAR\r\n')
    row = create(logged_in, title='Meeting; one, two', description='Back\\slash\nNew line', location='Office, HK')
    content = export(logged_in)
    assert 'UID:' + row['id'] + '@daywheel\r\n' in content
    assert 'DTSTART:20270105T100000Z\r\nDTEND:20270105T110000Z' in content
    assert 'SUMMARY:Meeting\\; one\\, two' in content
    assert 'DESCRIPTION:Back\\\\slash\\nNew line' in content
    assert 'LOCATION:Office\\, HK' in content
    assert 'BEGIN:VALARM\r\nACTION:DISPLAY\r\nDESCRIPTION:Reminder\r\nTRIGGER:-PT30M\r\nEND:VALARM' in content
    assert 'DTSTAMP:' in content and 'LAST-MODIFIED:' in content


def test_all_day_exclusive_end_and_multiple_alarms(logged_in):
    create(logged_in, is_all_day=True, start_at=None, end_at=None, start_date='2027-01-05',
           end_date='2027-01-06', reminders=[dict(days_before=1, time_hhmm='18:00', timezone='UTC'),
                                          dict(days_before=0, time_hhmm='00:00', timezone='UTC')])
    content = export(logged_in)
    assert 'DTSTART;VALUE=DATE:20270105' in content
    assert 'DTEND;VALUE=DATE:20270107' in content
    assert 'TRIGGER:-PT360M' in content and 'TRIGGER:PT0S' in content
    assert content.count('BEGIN:VALARM') == 2


@pytest.mark.parametrize('freq', ['daily', 'weekly', 'monthly', 'yearly'])
@pytest.mark.parametrize('ending', ['never', 'count', 'until'])
def test_recurrence_rules(logged_in, freq, ending):
    rule = dict(freq=freq, interval=2, end_type=ending)
    if ending == 'count':
        rule['count'] = 4
    elif ending == 'until':
        rule['until_date'] = '2027-12-31'
    create(logged_in, recurrence=rule, reminders=[])
    content = export(logged_in)
    expected = f'RRULE:FREQ={freq.upper()};INTERVAL=2'
    if ending == 'count':
        expected += ';COUNT=4'
    elif ending == 'until':
        expected += ';UNTIL=20271231T235959Z'
    assert expected + '\r\n' in content
    assert 'VALARM' not in content


@pytest.mark.parametrize('all_day', [False, True])
def test_cancelled_exception_and_override_share_master_uid(logged_in, all_day):
    extra = dict(is_all_day=True, start_at=None, end_at=None, start_date='2027-01-05',
                 end_date='2027-01-05') if all_day else {}
    master = create(logged_in, recurrence=dict(freq='daily', end_type='count', count=4), **extra)
    assert logged_in.delete(BASE + '/events/' + master['id'], params=dict(scope='single',
        occurrence_date='2027-01-06')).status_code == 204
    moved = dict(start_date='2027-01-08', end_date='2027-01-08') if all_day else dict(
        start_at='2027-01-07T15:00:00Z', end_at='2027-01-07T16:00:00Z')
    response = logged_in.patch(BASE + '/events/' + master['id'], json=dict(scope='single',
        occurrence_date='2027-01-07', title='Moved', **moved))
    assert response.status_code == 200, response.text
    content = export(logged_in)
    assert content.count('BEGIN:VEVENT') == 2
    assert content.count('UID:' + master['id'] + '@daywheel') == 2
    if all_day:
        assert 'EXDATE;VALUE=DATE:20270106' in content
        assert 'RECURRENCE-ID;VALUE=DATE:20270107' in content
    else:
        assert 'EXDATE:20270106T100000Z' in content
        assert 'RECURRENCE-ID:20270107T100000Z' in content
    assert 'SUMMARY:Moved' in content


def test_all_day_until_and_timed_timezone_until(logged_in):
    create(logged_in, is_all_day=True, start_at=None, end_at=None, start_date='2027-01-05',
           end_date='2027-01-05', recurrence=dict(freq='daily', end_type='until', until_date='2027-01-31'))
    create(logged_in, event_timezone='Asia/Tokyo', recurrence=dict(freq='weekly',
        end_type='until', until_date='2027-01-31'))
    content = export(logged_in)
    assert 'UNTIL=20270131\r\n' in content
    assert 'UNTIL=20270131T145959Z\r\n' in content


def test_filters_deleted_unselected_and_user_isolation(logged_in):
    first = create(logged_in, title='First')
    second = create(logged_in, title='Second', start_at='2027-01-06T10:00:00Z', end_at='2027-01-06T11:00:00Z')
    content = export(logged_in, **{'from': '2027-01-05', 'to': '2027-01-05'})
    assert 'SUMMARY:First' in content and 'SUMMARY:Second' not in content
    assert 'SUMMARY:First' in export(logged_in, calendar_id=first['calendar_id'])
    assert 'VEVENT' not in export(logged_in, calendar_id='other-user-calendar')
    assert logged_in.patch(BASE + '/calendars/' + first['calendar_id'], json={'is_selected': False}).status_code == 200
    assert 'VEVENT' not in export(logged_in)
    assert export(logged_in, include_unselected=True).count('BEGIN:VEVENT') == 2
    assert logged_in.delete(BASE + '/events/' + first['id']).status_code == 204
    assert export(logged_in, include_unselected=True).count('BEGIN:VEVENT') == 1
    with immediate_transaction(logged_in.app.state.engine) as db:
        other = User(id=new_id(), username='other', password_hash='unused', created_at=1, updated_at=1)
        db.add(other)
        db.flush()
        db.get(CalendarEvent, second['id']).user_id = other.id
    assert 'VEVENT' not in export(logged_in, include_unselected=True)


def test_range_overlap_inclusive_dates_and_half_open_times(logged_in):
    create(logged_in, title='Across', start_at='2027-01-04T23:00:00Z', end_at='2027-01-05T02:00:00Z')
    create(logged_in, title='Before', start_at='2027-01-04T23:00:00Z', end_at='2027-01-05T00:00:00Z')
    create(logged_in, title='After', start_at='2027-01-06T00:00:00Z', end_at='2027-01-06T01:00:00Z')
    create(logged_in, title='Holiday', is_all_day=True, start_at=None, end_at=None,
           start_date='2027-01-04', end_date='2027-01-05')
    content = export(logged_in, **{'from': '2027-01-05', 'to': '2027-01-05'})
    assert 'SUMMARY:Across' in content and 'SUMMARY:Holiday' in content
    assert 'SUMMARY:Before' not in content and 'SUMMARY:After' not in content
    assert 'SUMMARY:Across' in export(logged_in, **{'from': '2027-01-05'})
    assert 'SUMMARY:After' not in export(logged_in, **{'to': '2027-01-05'})
    assert logged_in.get(EXPORT, params={'from': 'bad'}).status_code == 400
    assert logged_in.get(EXPORT, params={'from': '2027-02-01', 'to': '2027-01-01'}).status_code == 422


def test_recurring_range_includes_moved_override_and_excludes_cancelled_only(logged_in):
    master = create(logged_in, recurrence=dict(freq='daily', end_type='count', count=2))
    assert logged_in.delete(BASE + '/events/' + master['id'], params=dict(scope='single',
        occurrence_date='2027-01-06')).status_code == 204
    assert 'VEVENT' not in export(logged_in, **{'from': '2027-01-06', 'to': '2027-01-06'})
    assert logged_in.patch(BASE + '/events/' + master['id'], json=dict(scope='single',
        occurrence_date='2027-01-05', start_at='2027-02-01T10:00:00Z',
        end_at='2027-02-01T11:00:00Z')).status_code == 200
    assert export(logged_in, **{'from': '2027-02-01', 'to': '2027-02-01'}).count('BEGIN:VEVENT') == 2


@pytest.mark.parametrize('scope', ['read', 'write'])
def test_pat_export_and_unauthenticated_rejection(logged_in, scope):
    create(logged_in)
    token = logged_in.post('/api/v1/tokens', json={'name': 'export', 'scope': scope}).json()['token']
    logged_in.cookies.clear()
    assert logged_in.get(EXPORT, headers={'Authorization': 'Bearer ' + token}).status_code == 200
    assert logged_in.get(EXPORT).status_code == 401


def test_utf8_folding_and_newline_injection(logged_in):
    title = '日程' * 60
    create(logged_in, title=title, description='line\r\nBEGIN:VEVENT\rend')
    response = logged_in.get(EXPORT)
    assert response.status_code == 200
    for line in response.content.split(b'\r\n'):
        assert len(line) <= 75
        line.decode('utf-8')
    assert 'SUMMARY:' + title in response.text.replace('\r\n ', '')
    assert response.text.count('\r\nBEGIN:VEVENT\r\n') == 1
    assert escape_text('a\\b;c,d\r\ne\rf') == 'a\\\\b\\;c\\,d\\ne\\nf'
    assert fold_line('x' * 76) == 'x' * 75 + '\r\n x'


def test_display_boundary_excludes_hidden_history(logged_in):
    row = create(logged_in, start_at='2027-01-04T23:00:00Z', end_at='2027-01-05T02:00:00Z')
    with immediate_transaction(logged_in.app.state.engine) as db:
        from datetime import datetime
        db.get(CalendarEvent, row['id']).display_from_at = int(datetime.fromisoformat('2027-01-05T00:00:00+00:00').timestamp())
    assert 'VEVENT' not in export(logged_in, **{'from': '2027-01-04', 'to': '2027-01-04'})
    assert 'VEVENT' in export(logged_in, **{'from': '2027-01-05', 'to': '2027-01-05'})


@pytest.mark.parametrize('ending', [dict(end_type='count', count=5),
    dict(end_type='until', until_date='2026-03-11')])
def test_new_york_recurrence_export_preserves_nine_am_across_dst(logged_in, ending):
    master = create(logged_in, start_at='2026-03-07T14:00:00Z', end_at='2026-03-07T15:00:00Z',
        event_timezone='America/New_York', recurrence=dict(freq='daily', **ending))
    assert logged_in.delete(BASE + '/events/' + master['id'], params=dict(scope='single',
        occurrence_date='2026-03-08')).status_code == 204
    response = logged_in.patch(BASE + '/events/' + master['id'], json=dict(scope='single',
        occurrence_date='2026-03-09', title='Moved', start_at='2026-03-09T15:00:00Z',
        end_at='2026-03-09T16:00:00Z'))
    assert response.status_code == 200, response.text
    content = export(logged_in)
    assert content.count('BEGIN:VTIMEZONE') == content.count('END:VTIMEZONE') == 1
    assert 'TZID:America/New_York' in content
    assert 'DTSTART;TZID=America/New_York:20260307T090000' in content
    assert 'DTEND;TZID=America/New_York:20260307T100000' in content
    assert 'EXDATE;TZID=America/New_York:20260308T090000' in content
    assert 'RECURRENCE-ID;TZID=America/New_York:20260309T090000' in content
    assert 'DTSTART;TZID=America/New_York:20260309T110000' in content
    assert 'BEGIN:DAYLIGHT' in content and 'BEGIN:STANDARD' in content
    assert '20260308T020000' in content
    assert 'TZOFFSETFROM:-0500' in content and 'TZOFFSETTO:-0400' in content
    assert 'TZOFFSETFROM:-0400' in content and 'TZOFFSETTO:-0500' in content
    if ending['end_type'] == 'until':
        assert 'UNTIL=20260312T035959Z' in content


def test_timezone_definitions_are_distinct_and_fixed_offsets_are_standard(logged_in):
    for tz in ('America/New_York', 'America/New_York', 'Asia/Tokyo'):
        create(logged_in, event_timezone=tz, recurrence=dict(freq='daily', end_type='count', count=2))
    content = export(logged_in)
    assert content.count('BEGIN:VTIMEZONE') == 2
    tokyo = content.split('TZID:Asia/Tokyo', 1)[1].split('END:VTIMEZONE', 1)[0]
    assert 'BEGIN:STANDARD' in tokyo
    assert 'TZOFFSETFROM:+0900' in tokyo and 'TZOFFSETTO:+0900' in tokyo
    assert 'DAYLIGHT' not in tokyo


def test_unselected_google_history_is_exported_but_deleted_future_is_not(logged_in):
    history = create(logged_in, title='Retained Google history')
    future = create(logged_in, title='Removed Google future')
    with immediate_transaction(logged_in.app.state.engine) as db:
        calendar = Calendar(id=new_id(), user_id=history['user_id'], source_type='google',
            name='Google', color='#123456', external_id='google-history', read_only=1,
            is_selected=0, created_at=1, updated_at=1)
        db.add(calendar)
        db.flush()
        db.get(CalendarEvent, history['id']).calendar_id = calendar.id
        row = db.get(CalendarEvent, future['id'])
        row.calendar_id, row.deleted_at = calendar.id, 1
        calendar_id = calendar.id
    content = export(logged_in, calendar_id=calendar_id)
    assert 'SUMMARY:Retained Google history' in content
    assert 'SUMMARY:Removed Google future' not in content



def test_vtimezone_uses_exact_dst_transition_offsets():
    from datetime import datetime, timedelta
    from zoneinfo import ZoneInfo
    changes = list(zone_transitions(ZoneInfo('America/New_York'), 2026, 2026))
    spring = next(change for change in changes if change[0].month == 3)
    assert spring[0] == datetime(2026, 3, 8, 2)
    assert spring[1] == timedelta(hours=-5) and spring[2][0] == timedelta(hours=-4)
    half_hour = '\n'.join(timezone_lines('Australia/Lord_Howe', 2026, 2026))
    assert 'TZOFFSETFROM:+1030' in half_hour and 'TZOFFSETTO:+1100' in half_hour
    assert 'TZOFFSETFROM:+1100' in half_hour and 'TZOFFSETTO:+1030' in half_hour


def test_unbounded_vtimezone_has_future_rules_and_utc_needs_no_definition(logged_in):
    create(logged_in, event_timezone='America/New_York', recurrence=dict(freq='daily'))
    create(logged_in, event_timezone='UTC', recurrence=dict(freq='daily'))
    content = export(logged_in)
    assert content.count('BEGIN:VTIMEZONE') == 1
    assert 'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU' in content
    assert 'RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU' in content


def test_future_timezone_rule_handles_twenty_four_hour_transition():
    from zoneinfo import ZoneInfo
    samples = [wall for wall, _, _ in zone_transitions(ZoneInfo('America/Santiago'), 2100, 2128)
        if wall.month == 9]
    rule = future_rule(samples)
    assert rule is not None
    # A transition after the first Saturday is Sunday on dates 2 through 8.
    assert 'BYDAY=SU;BYMONTHDAY=2,3,4,5,6,7,8' in rule
