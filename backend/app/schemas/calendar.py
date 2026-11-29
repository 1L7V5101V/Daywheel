"""Calendar API contracts; omitted event timezones resolve in the service."""
from datetime import date, datetime, timezone
import re
from typing import Annotated, Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
from pydantic import BaseModel, BeforeValidator, Field, StrictInt, field_validator, model_validator
from app.schemas.requests import Input


def valid_timezone(value):
    if not isinstance(value, str):
        raise ValueError('Expected IANA timezone')
    try:
        ZoneInfo(value)
    except (ZoneInfoNotFoundError, ValueError):
        raise ValueError('Invalid IANA timezone') from None
    return value


def local_date(value):
    if not isinstance(value, str) or not re.fullmatch(r'\d{4}-\d{2}-\d{2}', value):
        raise ValueError('Expected YYYY-MM-DD')
    date.fromisoformat(value)
    return value


def utc_seconds(value):
    if isinstance(value, str):
        try:
            value = datetime.fromisoformat(value.replace('Z', '+00:00'))
        except ValueError:
            raise ValueError('Expected aware ISO-8601 datetime') from None
    if not isinstance(value, datetime) or value.tzinfo is None or value.utcoffset() is None:
        raise ValueError('Expected timezone-aware datetime')
    if value.microsecond:
        raise ValueError('Whole seconds required')
    return int(value.astimezone(timezone.utc).timestamp())


def trimmed(value):
    return value.strip() if isinstance(value, str) else value


LocalDate = Annotated[str, BeforeValidator(local_date)]
Timezone = Annotated[str, BeforeValidator(valid_timezone)]
Timestamp = Annotated[int, BeforeValidator(utc_seconds)]
Color = Annotated[str, Field(pattern=r'^#[0-9a-fA-F]{6}$')]
Title = Annotated[str, BeforeValidator(trimmed), Field(min_length=1, max_length=200)]
Name = Annotated[str, BeforeValidator(trimmed), Field(min_length=1, max_length=100)]
Scope = Literal['single', 'this_and_following']
CalendarReminderStatus = Literal['pending', 'sent', 'snoozed', 'skipped', 'cancelled']


class CalendarReminderOut(BaseModel):
    id: str
    user_id: str
    event_id: str
    occurrence_date: str
    occurrence_start_at: str
    occurrence_end_at: str
    trigger_at: str
    snoozed_from_id: str | None
    status: CalendarReminderStatus
    sent_at: str | None
    created_at: str
    updated_at: str


class CalendarReminderSnooze(Input):
    minutes: Annotated[StrictInt, Field(ge=1, le=1440)] | None = None
    snooze_until: Timestamp | None = None

    @model_validator(mode='after')
    def exactly_one_target(self):
        if (self.minutes is None) == (self.snooze_until is None):
            raise ValueError('Provide exactly one of minutes or snooze_until')
        return self


class CalendarOut(BaseModel):
    id: str
    user_id: str
    source_type: Literal['local', 'google']
    name: str
    color: str
    is_primary_local: bool
    is_selected: bool
    read_only: bool
    external_id: str | None
    external_summary: str | None
    is_google_primary: bool
    created_at: str
    updated_at: str
    version: int


class CalendarUpdate(Input):
    name: Name | None = None
    color: Color | None = None
    is_selected: bool | None = None

    device_timezone: Timezone | None = None

    @field_validator('name', 'color', 'is_selected')
    @classmethod
    def non_null(cls, value):
        if value is None:
            raise ValueError('Calendar fields cannot be null')
        return value


class RecurrenceRule(Input):
    freq: Literal['daily', 'weekly', 'monthly', 'yearly']
    interval: Annotated[StrictInt, Field(ge=1)] = 1
    end_type: Literal['never', 'until', 'count'] = 'never'
    until_date: LocalDate | None = None
    count: Annotated[StrictInt, Field(ge=1)] | None = None

    @model_validator(mode='after')
    def end_condition(self):
        if self.end_type == 'until':
            valid = self.until_date is not None and self.count is None
        elif self.end_type == 'count':
            valid = self.count is not None and self.until_date is None
        else:
            valid = self.count is None and self.until_date is None
        if not valid:
            raise ValueError('Recurrence end condition has incompatible fields')
        return self


class ReminderSpec(Input):
    minutes_before: Annotated[StrictInt, Field(ge=0)] | None = None
    days_before: Annotated[StrictInt, Field(ge=0)] | None = None
    time_hhmm: Annotated[str, Field(pattern=r'^(?:[01]\d|2[0-3]):[0-5]\d$')] | None = None
    timezone: Timezone | None = None

    @model_validator(mode='after')
    def shape(self):
        timed = self.minutes_before is not None and self.model_fields_set == {'minutes_before'}
        allday = (self.days_before is not None and self.time_hhmm is not None and self.timezone is not None
                  and self.model_fields_set == {'days_before', 'time_hhmm', 'timezone'})
        if not (timed or allday):
            raise ValueError('Use minutes_before or days_before/time_hhmm/timezone')
        return self


class CalendarEventCreate(Input):
    calendar_id: str | None = None
    title: Title
    description: str = ''
    location: str = ''
    color: Color | None = None
    is_all_day: bool = False
    start_at: Timestamp | None = None
    end_at: Timestamp | None = None
    event_timezone: Timezone | None = None
    start_date: LocalDate | None = None
    end_date: LocalDate | None = None
    recurrence: RecurrenceRule | None = None
    reminders: list[ReminderSpec] | None = None

    @model_validator(mode='after')
    def event_shape(self):
        if self.is_all_day:
            if self.start_at is not None or self.end_at is not None:
                raise ValueError('All-day events cannot contain timed fields')
            if self.start_date is None or self.end_date is None or self.end_date < self.start_date:
                raise ValueError('All-day events require end_date >= start_date')
        else:
            if self.start_date is not None or self.end_date is not None:
                raise ValueError('Timed events cannot contain date fields')
            if self.start_at is None or self.end_at is None or self.end_at <= self.start_at:
                raise ValueError('Timed events require end_at > start_at')
        if self.reminders is not None and any((r.days_before is not None) != self.is_all_day for r in self.reminders):
            raise ValueError('Reminder type must match event type')
        return self


class CalendarEventUpdate(Input):
    scope: Scope | None = None
    occurrence_date: LocalDate | None = None
    title: Title | None = None
    description: str | None = None
    location: str | None = None
    color: Color | None = None
    is_all_day: bool | None = None
    start_at: Timestamp | None = None
    end_at: Timestamp | None = None
    start_date: LocalDate | None = None
    end_date: LocalDate | None = None
    event_timezone: Timezone | None = None
    recurrence: RecurrenceRule | None = None
    reminders: list[ReminderSpec] | None = None

    @field_validator('title', 'description', 'location', 'is_all_day', 'event_timezone')
    @classmethod
    def non_null(cls, value):
        if value is None:
            raise ValueError('Field cannot be null')
        return value

    @model_validator(mode='after')
    def partial_shape(self):
        if self.is_all_day is True and (self.start_at is not None or self.end_at is not None):
            raise ValueError('All-day events cannot contain timed fields')
        if self.is_all_day is False and (self.start_date is not None or self.end_date is not None):
            raise ValueError('Timed events cannot contain date fields')
        if self.start_at is not None and self.end_at is not None and self.end_at <= self.start_at:
            raise ValueError('end_at must follow start_at')
        if self.start_date is not None and self.end_date is not None and self.end_date < self.start_date:
            raise ValueError('end_date must not precede start_date')
        return self


class CalendarOccurrenceOut(BaseModel):
    id: str
    master_id: str | None
    event_id: str
    occurrence_date: str
    is_recurring: bool
    is_exception: bool
    read_only: bool
    calendar_id: str
    calendar_name: str
    calendar_source_type: str
    color: str
    title: str
    description: str
    location: str
    is_all_day: bool
    start_at: str | None
    end_at: str | None
    start_date: str | None
    end_date: str | None
    event_timezone: str
    recurrence: RecurrenceRule | None
    reminders: list[ReminderSpec]
    display_from_at: str | None
    display_from_date: str | None
    external_html_link: str | None
    version: int


class CalendarEventsResponse(BaseModel):
    occurrences: list[CalendarOccurrenceOut]
    range_start: str
    range_end: str
    timezone: str


class ComparisonActivityBreakdown(BaseModel):
    activity_type_id: str
    activity_type_name: str
    category_id: str
    category_name: str
    color: str
    seconds: int


class ComparisonTimedItem(BaseModel):
    event_id: str
    occurrence_date: str
    title: str
    calendar_id: str
    calendar_name: str
    color: str
    read_only: bool
    is_recurring: bool
    start_at: str
    end_at: str
    clipped_start_at: str
    clipped_end_at: str
    planned_seconds: int
    elapsed_seconds: int
    recorded_during_seconds: int
    unrecorded_during_seconds: int
    status: Literal['upcoming', 'in_progress', 'completed_recorded', 'completed_unrecorded']
    breakdown: list[ComparisonActivityBreakdown]


class ComparisonAllDayItem(BaseModel):
    event_id: str
    occurrence_date: str
    title: str
    calendar_id: str
    calendar_name: str
    color: str
    read_only: bool
    is_recurring: bool
    start_date: str
    end_date: str


class ComparisonSummary(BaseModel):
    planned_event_count: int
    all_day_event_count: int
    planned_seconds: int
    actual_recorded_seconds: int
    overlap_recorded_seconds: int
    unplanned_actual_seconds: int
    elapsed_planned_seconds: int
    coverage_ratio: float | None


class ComparisonDay(BaseModel):
    date: str
    planned_seconds: int
    actual_recorded_seconds: int
    overlap_recorded_seconds: int
    unplanned_actual_seconds: int
    elapsed_planned_seconds: int
    coverage_ratio: float | None
    all_day_events: list[ComparisonAllDayItem]
    timed_items: list[ComparisonTimedItem]


class CalendarComparisonResponse(BaseModel):
    from_date: str
    to_date: str
    tz: str
    server_now: str
    summary: ComparisonSummary
    days: list[ComparisonDay]


class GoogleAuthUrlRequest(Input):
    device_timezone: Timezone | None = None


class GoogleAuthUrlResponse(BaseModel):
    auth_url: str
    state: str


class GoogleDisconnectRequest(Input):
    device_timezone: Timezone | None = None


class GoogleCalendarStatusItem(BaseModel):
    id: str
    name: str
    color: str
    external_id: str
    is_google_primary: bool
    is_selected: bool
    sync_status: Literal['idle', 'syncing', 'error']
    last_synced_at: str | None
    last_success_at: str | None
    last_error: str | None


class GoogleStatusResponse(BaseModel):
    configured: bool
    connected: bool
    account_email: str | None
    connected_at: str | None
    disconnected_at: str | None
    sync_timezone: str | None
    calendars: list[GoogleCalendarStatusItem]


class GoogleSyncResponse(BaseModel):
    synced_calendars: int
    failed_calendars: int
    status: GoogleStatusResponse
