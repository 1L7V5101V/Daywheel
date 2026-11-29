"""Browser-session-only Google authorization and synchronization endpoints."""
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import RedirectResponse

from app.api.deps import authenticate, browser_session, database
from app.api.serialization import timestamp
from app.db.session import read_session
from app.schemas.calendar import (GoogleAuthUrlRequest, GoogleAuthUrlResponse, GoogleDisconnectRequest,
                                  GoogleStatusResponse, GoogleSyncResponse)
from app.services import google_calendar_service as service
from app.services.auth_service import now_seconds
from app.services.calendar_service import primary_timezone

router = APIRouter(prefix='/calendar/google', tags=['google-calendar'])


def broadcast(request, user_id, reason):
    request.app.state.ws_manager.broadcast_from_thread(user_id, dict(type='sync.changed', module='calendar',
        reason=reason, timestamp=timestamp(now_seconds())))


def queue_broadcast(db, request, user_id, reason):
    db.info.setdefault('after_commit', []).append(lambda: broadcast(request, user_id, reason))


@router.get('/status', response_model=GoogleStatusResponse)
def status(request: Request, identity=Depends(browser_session), db=Depends(database)):
    return service.status(db, identity.user.id, request.app.state.settings)


@router.post('/auth-url', response_model=GoogleAuthUrlResponse)
def auth_url(request: Request, body: GoogleAuthUrlRequest | None = None,
             identity=Depends(browser_session), db=Depends(database)):
    tz = body.device_timezone if body else None
    return service.create_auth_url(identity.user.id, request.app.state.settings,
        request.app.state.google_oauth_states, request.app.state.google_client,
        tz or primary_timezone(db, identity.user.id))


def detached_browser_session(request: Request):
    # Authentication must close its read session before Google HTTP calls begin.
    with read_session(request.app.state.engine) as db:
        return authenticate(request, db, browser_only=True)


@router.get('/callback', response_model=GoogleStatusResponse)
def callback(request: Request, code: str, state: str, format: Literal['redirect', 'json'] = 'redirect',
             identity=Depends(detached_browser_session)):
    try:
        result = service.connect_google_account(request.app.state.engine, identity.user.id,
            request.app.state.settings, request.app.state.google_oauth_states,
            request.app.state.google_client, code, state)
    except (HTTPException, service.GoogleApiError) as exc:
        if format == 'redirect':
            return RedirectResponse('/settings?google_calendar=error', status_code=302)
        if isinstance(exc, HTTPException):
            raise
        raise HTTPException(400, 'Google authorization failed') from exc
    broadcast(request, identity.user.id, 'google.connected')
    if format == 'redirect':
        return RedirectResponse('/settings?google_calendar=connected', status_code=302)
    return result


@router.post('/sync', response_model=GoogleSyncResponse)
def sync(request: Request, identity=Depends(detached_browser_session)):
    result = service.sync_google_calendars(request.app.state.engine, identity.user.id,
        request.app.state.settings, request.app.state.google_client)
    broadcast(request, identity.user.id, 'google.synced')
    return result


@router.post('/disconnect', response_model=GoogleStatusResponse)
def disconnect(request: Request, body: GoogleDisconnectRequest | None = None,
               identity=Depends(browser_session), db=Depends(database)):
    result = service.disconnect_google_account(db, identity.user.id,
        device_timezone=body.device_timezone if body else None, settings=request.app.state.settings)
    queue_broadcast(db, request, identity.user.id, 'google.disconnected')
    return result
