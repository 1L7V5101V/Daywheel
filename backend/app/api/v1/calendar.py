from datetime import datetime
from fastapi import APIRouter, Depends, Query, Response
from app.api.deps import database, data_identity, sync_after_commit
from app.schemas.calendar import (CalendarOut, CalendarUpdate, CalendarEventCreate,
    CalendarEventUpdate, CalendarEventsResponse, CalendarComparisonResponse, LocalDate, Scope, Timezone,
    CalendarReminderOut, CalendarReminderSnooze, CalendarReminderStatus)
from app.services import calendar_service as service
from app.services import calendar_comparison
from app.services import calendar_reminder_service

router = APIRouter(prefix='/calendar', tags=['calendar'])


@router.get('/reminders', response_model=list[CalendarReminderOut])
def reminders(status: CalendarReminderStatus | None = None,
              identity=Depends(data_identity), db=Depends(database)):
    return calendar_reminder_service.list_reminders(db, identity.user.id, status)


@router.post('/reminders/{reminder_id}/snooze', response_model=CalendarReminderOut, status_code=201,
             dependencies=[sync_after_commit('calendar', 'calendar.reminder_snoozed')])
def snooze(reminder_id: str, body: CalendarReminderSnooze,
           identity=Depends(data_identity), db=Depends(database)):
    return calendar_reminder_service.snooze_reminder(db, identity.user.id, reminder_id, body)


@router.get('/calendars', response_model=list[CalendarOut])
def calendars(identity=Depends(data_identity), db=Depends(database)):
    return service.list_calendars(db, identity.user.id)


@router.patch('/calendars/{calendar_id}', response_model=CalendarOut,
              dependencies=[sync_after_commit('calendar', 'calendar.updated')])
def update_calendar(calendar_id: str, body: CalendarUpdate, identity=Depends(data_identity), db=Depends(database)):
    return service.update_calendar(db, identity.user.id, calendar_id, body)


@router.get('/events', response_model=CalendarEventsResponse)
def events(from_dt: datetime = Query(alias='from'), to_dt: datetime = Query(alias='to'),
           tz: Timezone | None = None, calendar_id: str | None = None, include_unselected: bool = False,
           identity=Depends(data_identity), db=Depends(database)):
    return service.list_events(db, identity.user.id, from_dt, to_dt,
        tz or service.primary_timezone(db, identity.user.id), calendar_id, include_unselected)


@router.get('/events/{event_id}')
def event(event_id: str, identity=Depends(data_identity), db=Depends(database)):
    return service.get_event(db, identity.user.id, event_id)


@router.get('/comparison', response_model=CalendarComparisonResponse)
def comparison(date: LocalDate | None = None, from_date: LocalDate | None = None,
               to_date: LocalDate | None = None, tz: Timezone | None = None,
               calendar_id: str | None = None,
               identity=Depends(data_identity), db=Depends(database)):
    return calendar_comparison.compare_planned_and_actual(db, identity.user.id,
        target_date=date, from_date=from_date, to_date=to_date, tz=tz, calendar_id=calendar_id)


@router.post('/events', status_code=201, dependencies=[sync_after_commit('calendar', 'calendar.event_created')])
def create(body: CalendarEventCreate, identity=Depends(data_identity), db=Depends(database)):
    return service.create_event(db, identity.user.id, body)


@router.patch('/events/{event_id}', dependencies=[sync_after_commit('calendar', 'calendar.event_updated')])
def update(event_id: str, body: CalendarEventUpdate, identity=Depends(data_identity), db=Depends(database)):
    return service.update_event(db, identity.user.id, event_id, body)


@router.delete('/events/{event_id}', status_code=204,
               dependencies=[sync_after_commit('calendar', 'calendar.event_deleted')])
def delete(event_id: str, scope: Scope | None = None, occurrence_date: LocalDate | None = None,
           identity=Depends(data_identity), db=Depends(database)):
    service.delete_event(db, identity.user.id, event_id, scope, occurrence_date)
    return Response(status_code=204)
