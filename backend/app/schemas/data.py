"""Portable data exchange contracts. Timestamps use UTC whole seconds on input."""
from typing import Literal
from pydantic import Field, StrictBool, StrictInt, field_validator
from app.schemas.requests import Input
from app.config import Settings
from app.schemas.timewheel import Timestamp, Name, Color
from app.schemas.journal import LocalDate

Module = Literal['timewheel', 'todo', 'journal']

class ImportPreviewRequest(Input):
    format: Literal['json', 'csv']
    module: Module | None = None
    content: str = Field(max_length=10 * 1024 * 1024)

class ImportConfirmRequest(Input):
    preview_token: str = Field(min_length=1, max_length=200)

class Summary(Input):
    categories: int = 0
    types: int = 0
    records: int = 0
    todos: int = 0
    journal_items: int = 0
    journal_entries: int = 0

class Conflict(Input):
    row_index: int
    kind: Literal['activity_record', 'todo_item', 'journal_entry']
    reason: str
    detail: str

class ImportPreviewResponse(Input):
    preview_token: str
    format: Literal['json', 'csv']
    is_empty_instance: bool
    importable_count: int
    conflict_count: int
    summary: Summary
    conflicts: list[Conflict]

class ImportConfirmResponse(Input):
    imported_count: int
    skipped_conflict_count: int
    summary: Summary

class PortableSettings(Input):
    primary_timezone: str
    theme: Literal['light', 'dark', 'system']
    first_record_start_at: Timestamp | None
    timewheel_reminder_enabled: StrictBool
    timewheel_reminder_interval_min: int = Field(gt=0)
    dnd_enabled: StrictBool
    dnd_start_hhmm: str = Field(pattern=r'^(?:[01]\d|2[0-3]):[0-5]\d$')
    dnd_end_hhmm: str = Field(pattern=r'^(?:[01]\d|2[0-3]):[0-5]\d$')
    journal_reminder_enabled: StrictBool
    journal_reminder_time_hhmm: str = Field(pattern=r'^(?:[01]\d|2[0-3]):[0-5]\d$')

    _timezone = field_validator("primary_timezone")(Settings.timezone_valid.__func__)

class PortableRow(Input):
    id: str = Field(min_length=1, max_length=200)
    created_at: Timestamp
    updated_at: Timestamp

class Category(PortableRow):
    name: Name
    color: Color
    sort_order: StrictInt
    archived_at: Timestamp | None

class ActivityType(PortableRow):
    category_id: str
    name: Name
    category_sort_order: StrictInt
    display_order: StrictInt
    archived_at: Timestamp | None
    archived_with_category: StrictBool

class Record(PortableRow):
    activity_type_id: str | None
    is_unrecorded: StrictBool
    start_at: Timestamp
    end_at: Timestamp
    note: str
    is_placeholder: StrictBool

class Todo(PortableRow):
    title: str
    completed_at: Timestamp | None
    incomplete_since: Timestamp

class JournalItem(PortableRow):
    name: Name
    icon: str = Field(min_length=1, pattern=r'\S')
    color: Color
    display_order: StrictInt
    archived_at: Timestamp | None

class JournalEntry(PortableRow):
    item_id: str
    entry_date: LocalDate
    count: StrictInt

class PortableData(Input):
    format_version: int = Field(strict=True, ge=1, le=1)
    exported_at: Timestamp
    settings: PortableSettings
    activity_categories: list[Category]
    activity_types: list[ActivityType]
    activity_records: list[Record]
    todo_items: list[Todo]
    journal_items: list[JournalItem]
    journal_entries: list[JournalEntry]
