"""Read-only Google imports, with per-calendar atomic sync and fixed local-day boundaries."""
import json
import re
import secrets
from datetime import date, datetime, time, timedelta, timezone
from urllib import request, parse, error
from zoneinfo import ZoneInfo

from fastapi import HTTPException
from sqlalchemy import or_, select, update

from app.api.serialization import timestamp
from app.config import Settings
from app.db.session import immediate_transaction, read_session
from app.models import Calendar, CalendarEvent, CalendarReminder, GoogleAccount, GoogleSyncState
from app.schemas.calendar import valid_timezone
from app.services.auth_service import now_seconds
from app.services.calendar_reminder_service import cancel_pending_reminders
from app.services.calendar_service import primary_timezone
from app.services.seed_service import new_id


class GoogleApiError(Exception):
    pass


class GoogleSyncTokenExpired(GoogleApiError):
    pass


class GoogleCalendarClient:
    """Small injectable HTTP adapter. No Google SDK or additional dependencies."""

    def _request(self, url, *, access_token=None, form=None):
        headers = {'Accept': 'application/json'}
        if access_token:
            headers['Authorization'] = 'Bearer ' + access_token
        data = None
        if form is not None:
            data = parse.urlencode(form).encode('ascii')
            headers['Content-Type'] = 'application/x-www-form-urlencoded'
        req = request.Request(url, data=data, headers=headers)
        try:
            with request.urlopen(req, timeout=30) as response:
                result = json.load(response)
            if not isinstance(result, dict):
                raise GoogleApiError('Invalid Google response')
            return result
        except error.HTTPError as exc:
            if exc.code == 410:
                raise GoogleSyncTokenExpired('Google sync token expired') from None
            # Never include response bodies or URLs, which may contain credentials.
            raise GoogleApiError(f'Google API returned HTTP {exc.code}') from None
        except (error.URLError, OSError, ValueError) as exc:
            raise GoogleApiError('Google API request failed') from exc

    def build_auth_url(self, client_id, redirect_uri, state):
        return 'https://accounts.google.com/o/oauth2/v2/auth?' + parse.urlencode(dict(
            client_id=client_id, redirect_uri=redirect_uri, state=state, response_type='code',
            scope='https://www.googleapis.com/auth/calendar.readonly openid email',
            access_type='offline', prompt='consent'))

    def exchange_code(self, client_id, client_secret, redirect_uri, code):
        tokens = self._request('https://oauth2.googleapis.com/token', form=dict(
            client_id=client_id, client_secret=client_secret, redirect_uri=redirect_uri,
            code=code, grant_type='authorization_code'))
        if not tokens.get('access_token'):
            raise GoogleApiError('Google did not return an access token')
        user = self._request('https://openidconnect.googleapis.com/v1/userinfo',
                             access_token=tokens['access_token'])
        if not user.get('email'):
            raise GoogleApiError('Google did not return an account email')
        tokens['account_email'] = user['email']
        return tokens

    def refresh_access_token(self, client_id, client_secret, refresh_token):
        tokens = self._request('https://oauth2.googleapis.com/token', form=dict(
            client_id=client_id, client_secret=client_secret, refresh_token=refresh_token,
            grant_type='refresh_token'))
        if not tokens.get('access_token'):
            raise GoogleApiError('Google did not return an access token')
        return tokens

    def list_calendars(self, access_token):
        calendars, page_token = [], None
        while True:
            query = {'maxResults': 250}
            if page_token:
                query['pageToken'] = page_token
            result = self._request('https://www.googleapis.com/calendar/v3/users/me/calendarList?'
                                   + parse.urlencode(query), access_token=access_token)
            calendars.extend(result.get('items', []))
            page_token = result.get('nextPageToken')
            if not page_token:
                return calendars

    def list_events(self, access_token, external_calendar_id, *, sync_token=None,
                    time_min=None, page_token=None):
        query = {'singleEvents': 'true', 'showDeleted': 'true', 'maxResults': 2500}
        if sync_token:
            query['syncToken'] = sync_token
        elif time_min:
            query['timeMin'] = time_min
        if page_token:
            query['pageToken'] = page_token
        url = ('https://www.googleapis.com/calendar/v3/calendars/'
               + parse.quote(external_calendar_id, safe='') + '/events?' + parse.urlencode(query))
        result = self._request(url, access_token=access_token)
        return dict(items=result.get('items', []), next_page_token=result.get('nextPageToken'),
                    next_sync_token=result.get('nextSyncToken'),
                    default_reminders=result.get('defaultReminders', []), timeZone=result.get('timeZone'))


def utc_now(now_utc=None):
    if isinstance(now_utc, datetime):
        return int(now_utc.timestamp())
    return now_seconds() if now_utc is None else int(now_utc)


def checked_timezone(value):
    try:
        return valid_timezone(value)
    except ValueError:
        raise HTTPException(422, 'Invalid IANA timezone') from None


def boundary(tz, now):
    zone = ZoneInfo(checked_timezone(tz))
    today = datetime.fromtimestamp(now, zone).date()
    return today.isoformat(), int(datetime.combine(today, time.min, zone).timestamp())


def google_calendars(db, user_id, selected_only=False):
    query = select(Calendar).where(Calendar.user_id == user_id, Calendar.source_type == 'google')
    if selected_only:
        query = query.where(Calendar.is_selected == 1)
    return list(db.scalars(query.order_by(Calendar.is_google_primary.desc(), Calendar.name, Calendar.id)))


def status(db, user_id, settings=None):
    account = db.scalar(select(GoogleAccount).where(GoogleAccount.user_id == user_id))
    rows = db.execute(select(Calendar, GoogleSyncState).outerjoin(
        GoogleSyncState, GoogleSyncState.calendar_id == Calendar.id).where(
        Calendar.user_id == user_id, Calendar.source_type == 'google').order_by(
        Calendar.is_google_primary.desc(), Calendar.name, Calendar.id))
    calendars = []
    for calendar, state in rows:
        calendars.append(dict(id=calendar.id, name=calendar.name, color=calendar.color,
            external_id=calendar.external_id, is_google_primary=bool(calendar.is_google_primary),
            is_selected=bool(calendar.is_selected), sync_status=state.sync_status if state else 'idle',
            last_synced_at=timestamp(state.last_synced_at) if state else None,
            last_success_at=timestamp(state.last_success_at) if state else None,
            last_error=state.last_error if state else None))
    return dict(configured=(settings or Settings()).google_oauth_configured,
        connected=account is not None and account.disconnected_at is None,
        account_email=account.account_email if account else None,
        connected_at=timestamp(account.connected_at) if account else None,
        disconnected_at=timestamp(account.disconnected_at) if account else None,
        sync_timezone=account.sync_timezone if account else None, calendars=calendars)


def create_auth_url(user_id, settings, states_store, client, device_timezone):
    if not settings.google_oauth_configured:
        raise HTTPException(503, dict(code='GOOGLE_OAUTH_NOT_CONFIGURED',
                                     message='Google OAuth is not configured'))
    tz = checked_timezone(device_timezone or settings.primary_timezone)
    now = utc_now()
    for key, entry in list(states_store.items()):
        if entry['expires_at'] <= now:
            states_store.pop(key, None)
    state = secrets.token_urlsafe(32)
    states_store[state] = dict(user_id=user_id, device_timezone=tz, expires_at=now + 900)
    return dict(auth_url=client.build_auth_url(settings.google_client_id, settings.google_redirect_uri, state),
                state=state)


def sync_state(db, calendar, tz, now):
    state = db.get(GoogleSyncState, calendar.id)
    if state is None:
        day, start = boundary(tz, now)
        state = GoogleSyncState(calendar_id=calendar.id, user_id=calendar.user_id,
            sync_timezone=tz, sync_start_at=start, sync_start_date=day, sync_status='idle', updated_at=now)
        db.add(state)
    elif state.sync_start_at is None or state.sync_start_date is None:
        day, start = boundary(state.sync_timezone or tz, now)
        state.sync_start_at, state.sync_start_date, state.sync_token = start, day, None
        state.updated_at = now
    return state


def retain_started(db, user_id, calendar, tz, now):
    today, _ = boundary(tz, now)
    for event in db.scalars(select(CalendarEvent).where(CalendarEvent.calendar_id == calendar.id,
            CalendarEvent.user_id == user_id, CalendarEvent.deleted_at.is_(None))):
        future = event.start_date > today if event.is_all_day else event.start_at > now
        if future:
            event.deleted_at, event.updated_at = now, now
            event.version += 1
    cancel_pending_reminders(db, user_id, calendar_id=calendar.id, now=now)
    state = db.get(GoogleSyncState, calendar.id)
    if state:
        state.sync_token, state.updated_at = None, now


def apply_google_calendar_selection(db, user_id, calendar, is_selected, device_timezone=None, now_utc=None):
    now = utc_now(now_utc)
    tz = checked_timezone(device_timezone or primary_timezone(db, user_id))
    if is_selected:
        day, start = boundary(tz, now)
        state = sync_state(db, calendar, tz, now)
        state.sync_timezone, state.sync_start_date, state.sync_start_at = tz, day, start
        state.sync_token, state.sync_status, state.last_synced_at = None, 'idle', None
        state.updated_at, state.last_error = now, None
    else:
        retain_started(db, user_id, calendar, tz, now)
    calendar.is_selected, calendar.updated_at = int(is_selected), now


def disconnect_google_account(db, user_id, device_timezone=None, now_utc=None, settings=None):
    account = db.scalar(select(GoogleAccount).where(GoogleAccount.user_id == user_id))
    if account is None:
        raise HTTPException(404, 'Google account not found')
    if account.disconnected_at is not None:
        return status(db, user_id, settings)
    now = utc_now(now_utc)
    tz = checked_timezone(device_timezone or account.sync_timezone or primary_timezone(db, user_id))
    for calendar in google_calendars(db, user_id):
        retain_started(db, user_id, calendar, tz, now)
        calendar.is_selected, calendar.updated_at = 0, now
        calendar.version += 1
    account.disconnected_at, account.updated_at = now, now
    account.access_token, account.refresh_token, account.token_expires_at = '', '', None
    db.flush()
    return status(db, user_id, settings)


def parse_instant(value):
    parsed = datetime.fromisoformat(value.replace('Z', '+00:00'))
    if parsed.tzinfo is None:
        raise ValueError('Google event time must have an offset')
    return int(parsed.timestamp())


def remove_in_scope(db, row, state, now):
    """Remove only the new import window, retaining earlier visible history."""
    if row.is_all_day:
        start = state.sync_start_date
        if row.start_date < start and (row.display_from_date is None or row.display_from_date < start):
            row.end_date = min(row.end_date, (date.fromisoformat(start) - timedelta(days=1)).isoformat())
        else:
            row.deleted_at = now
    else:
        start = state.sync_start_at
        if row.start_at < start and (row.display_from_at is None or row.display_from_at < start):
            row.end_at = min(row.end_at, start)
        else:
            row.deleted_at = now
    row.updated_at, row.version = now, row.version + 1
    cancel_pending_reminders(db, row.user_id, event_id=row.id, now=now)


def reminder_specs(item, defaults, all_day, tz):
    settings = item.get('reminders', {})
    reminders = defaults if settings.get('useDefault', False) else settings.get('overrides', [])
    specs = []
    for reminder in reminders:
        minutes = reminder.get('minutes')
        if reminder.get('method') not in ('popup', 'email') or not isinstance(minutes, int) or minutes < 0:
            continue
        if all_day:
            days, minute = divmod(-minutes, 1440)
            spec = dict(days_before=-days, time_hhmm=f'{minute // 60:02d}:{minute % 60:02d}', timezone=tz)
        else:
            spec = dict(minutes_before=minutes)
        if spec not in specs:
            specs.append(spec)
    return json.dumps(specs, ensure_ascii=False, sort_keys=True)


def upsert_event(db, calendar, state, item, defaults, now, calendar_tz=None):
    calendar_tz = checked_timezone(calendar_tz or state.sync_timezone)
    event_tz = checked_timezone(item.get('start', {}).get('timeZone') or calendar_tz)
    row = db.scalar(select(CalendarEvent).where(CalendarEvent.calendar_id == calendar.id,
        CalendarEvent.external_event_id == item['id'], CalendarEvent.deleted_at.is_(None)))
    if item.get('status') == 'cancelled':
        if row:
            remove_in_scope(db, row, state, now)
        return
    start, end = item.get('start', {}), item.get('end', {})
    all_day = 'date' in start
    if all_day:
        first = date.fromisoformat(start['date']).isoformat()
        last = (date.fromisoformat(end['date']) - timedelta(days=1)).isoformat()
        if last < first:
            raise ValueError('Invalid all-day Google event range')
        values = dict(is_all_day=1, start_at=None, end_at=None, start_date=first, end_date=last,
            display_from_at=None, display_from_date=state.sync_start_date if first < state.sync_start_date else None)
        outside = last < state.sync_start_date
    else:
        first, last = parse_instant(start['dateTime']), parse_instant(end['dateTime'])
        if last <= first:
            raise ValueError('Invalid timed Google event range')
        values = dict(is_all_day=0, start_at=first, end_at=last, start_date=None, end_date=None,
            display_from_date=None, display_from_at=state.sync_start_at if first < state.sync_start_at else None)
        outside = last <= state.sync_start_at
    if outside:
        if row:
            remove_in_scope(db, row, state, now)
        return
    reminders = reminder_specs(item, defaults, all_day, calendar_tz)
    if row is None:
        row = CalendarEvent(id=new_id(), user_id=calendar.user_id, calendar_id=calendar.id,
            external_event_id=item['id'], created_at=now, updated_at=now, version=1)
        db.add(row)
    else:
        if row.start_at != values['start_at'] or row.start_date != values['start_date'] or row.reminders_json != reminders:
            cancel_pending_reminders(db, calendar.user_id, event_id=row.id, now=now)
        if row.end_at != values['end_at'] or row.end_date != values['end_date']:
            new_end = (int(datetime.combine(date.fromisoformat(values['end_date']) + timedelta(days=1),
                time.min, ZoneInfo(event_tz)).timestamp()) if all_day else values['end_at'])
            db.execute(update(CalendarReminder).where(CalendarReminder.event_id == row.id,
                CalendarReminder.status == 'pending').values(occurrence_end_at=new_end, updated_at=now))
        # An existing visible pre-boundary segment must survive reconnection.
        field = 'display_from_date' if all_day else 'display_from_at'
        old = getattr(row, field)
        if bool(row.is_all_day) == all_day:
            values[field] = None if old is None else min(old, values[field]) if values[field] is not None else None
        row.version += 1
    for key, value in values.items():
        setattr(row, key, value)
    row.title = (item.get('summary') or '(Untitled)').strip()[:200] or '(Untitled)'
    row.description, row.location = item.get('description') or '', item.get('location') or ''
    row.event_timezone = event_tz
    row.reminders_json, row.external_etag = reminders, item.get('etag')
    row.external_updated_at = parse_instant(item['updated']) if item.get('updated') else None
    row.external_html_link, row.updated_at = item.get('htmlLink'), now
    db.flush()


def fetch_events(client, account, calendar, state, calendar_tz=None):
    def fetch(token):
        items, defaults, page, pages_seen = [], [], None, set()
        next_sync, tz = None, calendar_tz
        while True:
            result = client.list_events(account['access_token'], calendar['external_id'], sync_token=token,
                time_min=None if token else timestamp(state['sync_start_at']), page_token=page)
            items.extend(result.get('items', []))
            if result.get('default_reminders') is not None:
                defaults = result['default_reminders']
            tz = result.get('timeZone') or tz
            next_sync = result.get('next_sync_token') or next_sync
            page = result.get('next_page_token')
            if not page:
                return dict(items=items, defaults=defaults, next_sync=next_sync,
                            calendar_tz=tz or state['sync_timezone'])
            if page in pages_seen:
                raise GoogleApiError('Google returned a repeated page token')
            pages_seen.add(page)
    token = state['sync_token']
    try:
        return dict(**fetch(token), full=not bool(token))
    except GoogleSyncTokenExpired:
        return dict(**fetch(None), full=True)


def record_error(state, exc, now):
    state.sync_status, state.last_synced_at = 'error', now
    state.last_error, state.updated_at = str(exc)[:500], now


def row_data(row):
    return {c.name: getattr(row, c.name) for c in row.__table__.columns} if row is not None else None


def sync_snapshot(db, user_id):
    """Copy all values before closing the read session; no ORM objects cross HTTP I/O."""
    calendars = [row_data(r) for r in google_calendars(db, user_id)]
    return dict(account=row_data(db.scalar(select(GoogleAccount).where(GoogleAccount.user_id == user_id))),
        calendars=calendars, states={r['id']: row_data(db.get(GoogleSyncState, r['id'])) for r in calendars})


def planned_state(calendar, state, tz, now):
    values = dict(state) if state else {c.name: None for c in GoogleSyncState.__table__.columns}
    if not state:
        values.update(calendar_id=calendar['id'], user_id=calendar['user_id'], sync_timezone=tz,
                      sync_status='idle', updated_at=now)
    if values['sync_start_at'] is None or values['sync_start_date'] is None:
        day, start = boundary(values['sync_timezone'] or tz, now)
        values.update(sync_start_at=start, sync_start_date=day, sync_token=None, updated_at=now)
    return values


def fetch_sync_data(snapshot, settings, client, now, remote=None):
    """Network phase. The caller must close its SQLite session before entering."""
    account = dict(snapshot['account'] or {})
    if not account or account['disconnected_at'] is not None:
        raise HTTPException(404, 'Google account is not connected')
    calendars = [r for r in snapshot['calendars'] if r['is_selected']]
    fetched = dict(tokens=None, calendars={})
    try:
        if account['token_expires_at'] is not None and account['token_expires_at'] <= now + 60 and account['refresh_token']:
            tokens = client.refresh_access_token(settings.google_client_id, settings.google_client_secret,
                                                 account['refresh_token'])
            fetched['tokens'] = tokens
            account['access_token'] = tokens['access_token']
        remote = client.list_calendars(account['access_token']) if remote is None else remote
    except GoogleApiError as exc:
        fetched['calendars'] = {r['id']: dict(error=str(exc)) for r in calendars}
        return fetched
    metadata = {r['id']: r for r in remote}
    for calendar in calendars:
        state = planned_state(calendar, snapshot['states'][calendar['id']], account['sync_timezone'], now)
        try:
            fetched['calendars'][calendar['id']] = fetch_events(client, account, calendar, state,
                metadata.get(calendar['external_id'], {}).get('timeZone'))
        except GoogleApiError as exc:
            fetched['calendars'][calendar['id']] = dict(error=str(exc))
    return fetched


def apply_sync_data(db, user_id, snapshot, fetched, settings, now, recheck=True):
    account = db.scalar(select(GoogleAccount).where(GoogleAccount.user_id == user_id))
    if account is None or account.disconnected_at is not None or (recheck and row_data(account) != snapshot['account']):
        return dict(synced_calendars=0, failed_calendars=0, status=status(db, user_id, settings))
    if fetched['tokens']:
        tokens = fetched['tokens']
        account.access_token = tokens['access_token']
        account.refresh_token = tokens.get('refresh_token') or account.refresh_token
        account.token_expires_at = now + int(tokens.get('expires_in', 3600))
        account.updated_at = now
    synced = failed = 0
    for original in snapshot['calendars']:
        result = fetched['calendars'].get(original['id'])
        if result is None:
            continue
        calendar = db.get(Calendar, original['id'])
        state = db.get(GoogleSyncState, original['id'])
        # A concurrent disconnect, deselection/reselection or newer sync invalidates this response.
        if calendar is None or not calendar.is_selected or (recheck and (
                row_data(calendar) != original or row_data(state) != snapshot['states'][original['id']])):
            continue
        state = sync_state(db, calendar, account.sync_timezone, now)
        if 'error' in result:
            record_error(state, result['error'], now)
            failed += 1
            continue
        try:
            # Roll back event changes and reminder cancellations together on parse/upsert failure.
            with db.begin_nested():
                seen = set()
                for item in result['items']:
                    seen.add(item['id'])
                    upsert_event(db, calendar, state, item, result['defaults'], now, result['calendar_tz'])
                if result['full']:
                    for row in db.scalars(select(CalendarEvent).where(CalendarEvent.calendar_id == calendar.id,
                            CalendarEvent.deleted_at.is_(None), CalendarEvent.external_event_id.is_not(None))):
                        if row.external_event_id not in seen:
                            remove_in_scope(db, row, state, now)
                state.sync_token, state.sync_status = result['next_sync'], 'idle'
                state.last_synced_at, state.last_success_at, state.updated_at = now, now, now
                state.last_error = None
                db.flush()
            synced += 1
        except (GoogleApiError, KeyError, ValueError, TypeError, OverflowError, AttributeError, HTTPException) as exc:
            record_error(state, exc, now)
            failed += 1
    db.flush()
    return dict(synced_calendars=synced, failed_calendars=failed, status=status(db, user_id, settings))


def sync_user_calendars(db, user_id, settings, client, now_utc=None):
    """Compatibility entry point for callers that explicitly own a session."""
    now = utc_now(now_utc)
    snapshot = sync_snapshot(db, user_id)
    fetched = fetch_sync_data(snapshot, settings, client, now)
    return apply_sync_data(db, user_id, snapshot, fetched, settings, now)


def sync_google_calendars(engine, user_id, settings, client, now_utc=None):
    now = utc_now(now_utc)
    with read_session(engine) as db:
        snapshot = sync_snapshot(db, user_id)
    fetched = fetch_sync_data(snapshot, settings, client, now)
    with immediate_transaction(engine) as db:
        return apply_sync_data(db, user_id, snapshot, fetched, settings, now)


def fetch_oauth_data(snapshot, user_id, settings, states_store, client, code, state, now):
    entry = states_store.pop(state, None)
    if entry is None or entry['expires_at'] <= now or entry['user_id'] != user_id:
        raise HTTPException(400, 'Invalid or expired OAuth state')
    tz = checked_timezone(entry['device_timezone'])
    day, start = boundary(tz, now)
    tokens = client.exchange_code(settings.google_client_id, settings.google_client_secret,
                                  settings.google_redirect_uri, code)
    remote = client.list_calendars(tokens['access_token'])
    account = dict(snapshot['account'] or dict(id=new_id(), user_id=user_id, refresh_token='', created_at=now))
    account.update(account_email=tokens['account_email'], access_token=tokens['access_token'],
        refresh_token=tokens.get('refresh_token') or account['refresh_token'],
        token_expires_at=now + int(tokens.get('expires_in', 3600)), connected_at=now,
        disconnected_at=None, updated_at=now, sync_timezone=tz, sync_start_date=day, sync_start_at=start)
    calendars = {r['external_id']: dict(r) for r in snapshot['calendars']}
    had_selection = any(r['is_selected'] for r in calendars.values())
    primary = next((r['id'] for r in remote if r.get('primary')), remote[0]['id'] if remote else None)
    for item in remote:
        calendar = calendars.get(item['id'])
        if calendar is None:
            calendar = dict(id=new_id(), user_id=user_id, source_type='google', external_id=item['id'],
                read_only=1, is_selected=0, created_at=now, version=1)
            calendars[item['id']] = calendar
        color = item.get('backgroundColor', '')
        calendar.update(name=item.get('summary') or item['id'], external_summary=item.get('summary', ''),
            color=color if re.fullmatch(r'#[0-9a-fA-F]{6}', color or '') else '#A3B8D1',
            is_google_primary=int(bool(item.get('primary'))), updated_at=now)
        if not had_selection:
            calendar['is_selected'] = int(item['id'] == primary)
    plan = dict(account=account, calendars=list(calendars.values()), states={})
    for calendar in plan['calendars']:
        values = planned_state(calendar, snapshot['states'].get(calendar['id']), tz, now)
        if calendar['is_selected']:
            values.update(sync_timezone=tz, sync_start_date=day, sync_start_at=start,
                          sync_token=None, sync_status='idle', updated_at=now)
        plan['states'][calendar['id']] = values
    return plan, fetch_sync_data(plan, settings, client, now, remote)


def apply_oauth_data(db, user_id, snapshot, plan, fetched, settings, now):
    if sync_snapshot(db, user_id) != snapshot:
        raise HTTPException(409, 'Google connection changed during authorization; please retry')
    account = db.get(GoogleAccount, plan['account']['id'])
    if account is None:
        account = GoogleAccount(**plan['account'])
        db.add(account)
    else:
        for key, value in plan['account'].items():
            setattr(account, key, value)
    for values in plan['calendars']:
        calendar = db.get(Calendar, values['id'])
        if calendar is None:
            db.add(Calendar(**values))
        else:
            for key, value in values.items():
                setattr(calendar, key, value)
    db.flush()
    for values in plan['states'].values():
        state = db.get(GoogleSyncState, values['calendar_id'])
        if state is None:
            db.add(GoogleSyncState(**values))
        else:
            for key, value in values.items():
                setattr(state, key, value)
    db.flush()
    return apply_sync_data(db, user_id, plan, fetched, settings, now, recheck=False)['status']


def complete_oauth_callback(db, user_id, settings, states_store, client, code, state, now_utc=None):
    """Compatibility entry point for explicit session owners."""
    now = utc_now(now_utc)
    snapshot = sync_snapshot(db, user_id)
    plan, fetched = fetch_oauth_data(snapshot, user_id, settings, states_store, client, code, state, now)
    return apply_oauth_data(db, user_id, snapshot, plan, fetched, settings, now)


def connect_google_account(engine, user_id, settings, states_store, client, code, state, now_utc=None):
    now = utc_now(now_utc)
    with read_session(engine) as db:
        snapshot = sync_snapshot(db, user_id)
    plan, fetched = fetch_oauth_data(snapshot, user_id, settings, states_store, client, code, state, now)
    with immediate_transaction(engine) as db:
        return apply_oauth_data(db, user_id, snapshot, plan, fetched, settings, now)


def sync_due_google_calendars(engine, ws_manager, settings, client, now_utc=None):
    now = utc_now(now_utc)
    with read_session(engine) as db:
        users = list(db.scalars(select(GoogleAccount.user_id).join(
            Calendar, Calendar.user_id == GoogleAccount.user_id).outerjoin(
            GoogleSyncState, GoogleSyncState.calendar_id == Calendar.id).where(
            GoogleAccount.disconnected_at.is_(None), Calendar.source_type == 'google', Calendar.is_selected == 1,
            or_(GoogleSyncState.last_synced_at.is_(None),
                GoogleSyncState.last_synced_at <= now - settings.google_sync_interval_seconds)).distinct()))
    for user_id in users:
        try:
            sync_google_calendars(engine, user_id, settings, client, now)
        except HTTPException as exc:
            if exc.status_code == 404:
                continue
            raise
        ws_manager.broadcast_from_thread(user_id, dict(type='sync.changed', module='calendar',
            reason='google.synced', timestamp=timestamp(now)))
