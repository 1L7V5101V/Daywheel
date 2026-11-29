"""Authenticated, explicit data exchange. Preview tokens are process-local and short-lived."""
import secrets
from datetime import date
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from app.api.deps import database, data_identity
from app.db.session import read_session
from app.api.serialization import timestamp
from app.schemas.journal import local_date
from app.schemas.data import ImportPreviewRequest, ImportConfirmRequest, ImportPreviewResponse, ImportConfirmResponse
from app.services.import_export_service import ImportExportService
from app.services.auth_service import now_seconds

router = APIRouter(prefix='/data', tags=['data'])


def preview_database(request: Request):
    with read_session(request.app.state.engine) as db:
        yield db


def preview_identity(request: Request, db=Depends(preview_database)):
    # Use the same authentication policy without committing activity metadata.
    return data_identity(request, db)


def date_range(from_date, to_date):
    try:
        return tuple(date.fromisoformat(local_date(value)) if value is not None else None
                     for value in (from_date, to_date))
    except ValueError as exc:
        raise HTTPException(400, 'Dates must use YYYY-MM-DD') from exc


@router.get('/export/ics')
def export_ics(from_date: str | None = Query(None, alias='from'),
               to_date: str | None = Query(None, alias='to'), calendar_id: str | None = None,
               include_unselected: bool = False, identity=Depends(data_identity), db=Depends(database)):
    from app.services.ics_export import export_calendar_ics
    first, last = date_range(from_date, to_date)
    return Response(export_calendar_ics(db, identity.user.id, first, last, calendar_id, include_unselected),
                    media_type='text/calendar; charset=utf-8',
                    headers={'Content-Disposition': 'attachment; filename="daywheel-calendar.ics"'})


@router.get('/export/json')
def export_json(from_date: str | None = Query(None, alias='from'),
                to_date: str | None = Query(None, alias='to'),
                identity=Depends(data_identity), db=Depends(database)):
    from_date, to_date = date_range(from_date, to_date)
    from fastapi.responses import JSONResponse
    return JSONResponse(ImportExportService(db, identity.user.id).export_json(from_date, to_date),
                        headers={'Content-Disposition': 'attachment; filename="daywheel-export.json"'})


@router.get('/export/csv')
def export_csv(module: str | None = None, from_date: str | None = Query(None, alias='from'),
               to_date: str | None = Query(None, alias='to'),
               identity=Depends(data_identity), db=Depends(database)):
    if module not in ('timewheel', 'todo', 'journal'):
        raise HTTPException(400, 'module must be timewheel, todo or journal')
    from_date, to_date = date_range(from_date, to_date)
    content = ImportExportService(db, identity.user.id).export_csv(module, from_date, to_date)
    return Response(content, media_type='text/csv', headers={
        'Content-Disposition': f'attachment; filename="daywheel-{module}.csv"'})


@router.post('/import/preview', response_model=ImportPreviewResponse)
def preview(body: ImportPreviewRequest, request: Request,
            identity=Depends(preview_identity), db=Depends(preview_database)):
    service = ImportExportService(db, identity.user.id)
    data = service.parse(body)
    empty = service.empty()
    _, conflicts, summary, accepted = service.plan(data, restore=empty and body.format == 'json')
    for key, rows in accepted.items():
        data[key] = rows
    now = now_seconds()
    previews = request.app.state.import_previews
    for token, value in list(previews.items()):
        if value['expires_at'] <= now:
            previews.pop(token, None)
    token = secrets.token_urlsafe(32)
    previews[token] = dict(user_id=identity.user.id, expires_at=now + 900, data=data,
                           format=body.format, conflict_count=len(conflicts))
    return dict(preview_token=token, format=body.format, is_empty_instance=empty,
                importable_count=sum(summary[k] for k in ('records', 'todos', 'journal_entries')),
                conflict_count=len(conflicts), summary=summary, conflicts=conflicts)


@router.post('/import/confirm', response_model=ImportConfirmResponse)
def confirm(body: ImportConfirmRequest, request: Request,
            identity=Depends(data_identity), db=Depends(database)):
    previews = request.app.state.import_previews
    value = previews.get(body.preview_token)
    if value is None or value['user_id'] != identity.user.id:
        raise HTTPException(404, 'Preview not found')
    if value['expires_at'] <= now_seconds():
        previews.pop(body.preview_token, None)
        raise HTTPException(400, 'Preview expired')
    previews.pop(body.preview_token)
    service = ImportExportService(db, identity.user.id)
    restore = value['format'] == 'json' and service.empty()
    summary, conflicts = service.apply(value['data'], restore)
    modules = set()
    if restore or summary['categories'] or summary['types'] or summary['records']:
        modules.add('timewheel')
    if summary['todos']:
        modules.add('todo')
    if restore or summary['journal_items'] or summary['journal_entries']:
        modules.add('journal')
    if restore or summary['records']:
        modules.add('settings')
    for module in sorted(modules):
        event = dict(type='sync.changed', module=module, reason='data.imported', timestamp=timestamp(now_seconds()))
        db.info.setdefault('after_commit', []).append(
            lambda event=event: request.app.state.ws_manager.broadcast_from_thread(identity.user.id, event))
    return dict(imported_count=sum(summary[k] for k in ('records', 'todos', 'journal_entries')),
                skipped_conflict_count=value['conflict_count'] + len(conflicts), summary=summary)
