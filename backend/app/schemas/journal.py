from datetime import date
from typing import Annotated
from pydantic import BeforeValidator, Field, field_validator, model_validator
from app.schemas.requests import Input


def local_date(value):
    if not isinstance(value, str):
        raise ValueError('Expected YYYY-MM-DD')
    parsed = date.fromisoformat(value)
    if parsed.isoformat() != value:
        raise ValueError('Expected YYYY-MM-DD')
    return value


LocalDate = Annotated[str, BeforeValidator(local_date)]
Name = Annotated[str, BeforeValidator(lambda v: v.strip() if isinstance(v, str) else v), Field(min_length=1, max_length=100)]
Icon = Annotated[str, Field(min_length=1, pattern=r'\S')]
Color = Annotated[str, Field(pattern=r'^#[0-9a-fA-F]{6}$')]


class JournalItemCreate(Input):
    name: Name
    icon: Icon
    color: Color


class JournalItemPatch(Input):
    name: Name = None
    icon: Icon = None
    color: Color = None

    @field_validator('*')
    @classmethod
    def non_null(cls, value):
        if value is None:
            raise ValueError('Fields cannot be null')
        return value


class OrderItem(Input):
    id: str
    display_order: int = Field(strict=True)


class JournalDisplayOrder(Input):
    items: list[OrderItem]

    @model_validator(mode='after')
    def unique_ids(self):
        if len({item.id for item in self.items}) != len(self.items):
            raise ValueError('Duplicate item IDs')
        return self


class JournalIncrement(Input):
    item_id: str
    entry_date: LocalDate


class JournalItemResponse(Input):
    id: str
    user_id: str
    name: str
    normalized_name: str
    icon: str
    color: str
    display_order: int
    archived_at: str | None
    created_at: str
    updated_at: str
    version: int
    has_entries: bool


class JournalEntryResponse(Input):
    id: str
    user_id: str
    item_id: str
    entry_date: LocalDate
    count: int
    created_at: str
    updated_at: str
    version: int


class JournalClearResponse(JournalIncrement):
    count: int


class JournalEntriesResponse(Input):
    from_date: LocalDate
    to_date: LocalDate
    server_today: LocalDate
    primary_timezone: str
    entries: list[JournalEntryResponse]
    recorded_dates: list[LocalDate]


class ItemMetadata(Input):
    id: str
    name: str
    icon: str
    color: str
    archived: bool


class MonthDay(Input):
    date: LocalDate
    counts: dict[str, int]


class CountDay(Input):
    date: LocalDate
    count: int


class YearSeries(Input):
    item_id: str
    name: str
    icon: str
    color: str
    archived: bool
    max_count: int
    days: list[CountDay]


class SummaryItem(Input):
    item_id: str
    name: str
    icon: str
    color: str
    archived: bool
    recorded_days: int
    ratio: float
    longest_streak: int


class CoOccurrence(Input):
    days: int
    ratio: float


class Summary(Input):
    elapsed_days: int
    items: list[SummaryItem]
    co_occurrence: CoOccurrence | None


class JournalStatsResponse(Input):
    month: str
    year: str
    server_today: LocalDate
    primary_timezone: str
    items: list[ItemMetadata]
    month_days: list[MonthDay]
    month_max_counts: dict[str, int]
    year_series: list[YearSeries]
    month_summary: Summary
    year_summary: Summary
