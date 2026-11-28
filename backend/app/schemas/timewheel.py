from datetime import datetime, timezone
from typing import Annotated, Literal
from pydantic import BeforeValidator, Field, model_validator
from app.schemas.requests import Input


def parse_timestamp(value):
    if not isinstance(value, str):
        raise ValueError('Expected an ISO-8601 timestamp with timezone')
    try:
        parsed = datetime.fromisoformat(value.replace('Z', '+00:00'))
        if parsed.tzinfo is None or parsed.microsecond:
            raise ValueError('Timezone and whole seconds required')
        return int(parsed.astimezone(timezone.utc).timestamp())
    except (ValueError, OverflowError) as exc:
        raise ValueError('Expected an ISO-8601 whole-second timestamp with timezone') from exc

Timestamp = Annotated[int, BeforeValidator(parse_timestamp, json_schema_input_type=str)]
Name = Annotated[str, Field(min_length=1, max_length=200, pattern=r'\S')]
Color = Annotated[str, Field(pattern=r'^#[0-9a-fA-F]{6}$')]

class CategoryCreate(Input):
    name: Name
    color: Color
    sort_order: int = 0

class CategoryPatch(Input):
    name: Name = None
    color: Color = None
    sort_order: int = None

class TypeCreate(Input):
    category_id: str
    name: Name
    category_sort_order: int = 0
    display_order: int = 0

class TypePatch(Input):
    category_id: str = None
    name: Name = None
    category_sort_order: int = None

class DisplayOrderItem(Input):
    id: str
    display_order: int

class DisplayOrder(Input):
    items: list[DisplayOrderItem]

class Selection(Input):
    activity_type_id: str | None = None
    is_unrecorded: bool = False
    note: str = ''

    @model_validator(mode='after')
    def selection(self):
        if self.is_unrecorded == (self.activity_type_id is not None):
            raise ValueError('Select exactly one activity type or unrecorded')
        return self

class Quick(Input):
    activity_type_id: str

class Backfill(Selection):
    end_at: Timestamp

class RecordCreate(Backfill):
    start_at: Timestamp

class RecordPatch(Input):
    activity_type_id: str | None = None
    is_unrecorded: bool = None
    start_at: Timestamp = None
    end_at: Timestamp = None
    note: str = None

class Boundary(Input):
    left_record_id: str | None = None
    right_record_id: str | None = None
    new_boundary_at: Timestamp
    confirm_delete_record_id: str | None = None

class RowResponse(Input):
    id: str
    user_id: str
    created_at: str
    updated_at: str
    version: int

class TypeResponse(RowResponse):
    category_id: str
    name: str
    category_sort_order: int
    display_order: int
    archived_at: str | None
    archived_with_category: bool

class CategoryResponse(RowResponse):
    name: str
    color: str
    sort_order: int
    archived_at: str | None
    types: list[TypeResponse] = []

class CategoriesResponse(Input):
    categories: list[CategoryResponse]
    display_order: list[TypeResponse]

class RecordResponse(RowResponse):
    activity_type_id: str | None
    is_unrecorded: bool
    start_at: str
    end_at: str
    note: str
    is_placeholder: bool
    deleted_at: str | None

class RecordsResponse(Input):
    records: list[RecordResponse]
    server_now: str
    first_record_start_at: str | None
    latest_record_end_at: str | None


class StatsMetadata(Input):
    tz: str
    server_now: str
    first_record_start_at: str | None


class StatsSegment(Input):
    start_offset_seconds: int = Field(description='Elapsed UTC seconds since local midnight, including DST changes')
    end_offset_seconds: int
    kind: Literal['activity', 'unrecorded']
    category_id: str | None
    activity_type_id: str | None
    color: str


class MonthDay(Input):
    date: str
    day_duration_seconds: int
    recorded_seconds: int
    unrecorded_seconds: int
    segments: list[StatsSegment]


class CategoryTotal(Input):
    category_id: str
    name: str
    color: str
    archived: bool
    duration_seconds: int


class MonthStatsResponse(StatsMetadata):
    month: str
    days: list[MonthDay]
    category_totals: list[CategoryTotal]
    unrecorded_seconds: int


class HeatmapSelection(Input):
    kind: Literal['all', 'category', 'type']
    id: str | None
    name: str
    color: str


class HeatmapDay(Input):
    date: str
    duration_seconds: int


class HeatmapSummary(Input):
    total_seconds: int
    recorded_days: int
    average_denominator_days: int
    daily_average_seconds: float = Field(description='Total seconds divided by elapsed days containing any concrete activity; zero if no eligible days')


class HeatmapStatsResponse(StatsMetadata):
    from_date: str
    to_date: str
    selection: HeatmapSelection
    days: list[HeatmapDay]
    summary: HeatmapSummary

