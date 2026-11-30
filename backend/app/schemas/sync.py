from typing import Annotated, Any, Literal
from pydantic import BeforeValidator, ConfigDict, Field
from app.api.serialization import timestamp
from app.schemas.requests import Input
from app.schemas.timewheel import parse_timestamp, RecordResponse
from app.schemas.todo import TodoResponse
from app.schemas.journal import JournalEntryResponse, JournalClearResponse


def parse_offline_timestamp(value):
    # Online timewheel requests retain their ISO-only contract. Replay also accepts
    # native epoch seconds, without coercing floats, booleans or naive datetimes.
    result = value if type(value) is int else parse_timestamp(value)
    try:
        timestamp(result)
    except (ValueError, OverflowError, OSError) as exc:
        raise ValueError('Timestamp is outside the supported datetime range') from exc
    return result


Timestamp = Annotated[int, BeforeValidator(parse_offline_timestamp, json_schema_input_type=int | str)]
IntentType = Literal['timewheel.quick', 'timewheel.backfill', 'timewheel.mark_unrecorded',
                     'todo.complete', 'todo.uncomplete', 'journal.increment', 'journal.clear']
Module = Literal['timewheel', 'todo', 'journal']


class OfflineIntentPreview(Input):
    start_at: Timestamp | None = None
    end_at: Timestamp | None = None


class OfflineIntentItem(Input):
    intent_id: str = Field(min_length=1, max_length=128)
    client_seq: int = Field(ge=0)
    intent_type: IntentType
    triggered_at: Timestamp
    payload: dict[str, Any] = Field(default_factory=dict)
    preview: OfflineIntentPreview | None = None


class OfflineReplayRequest(Input):
    intents: list[OfflineIntentItem] = Field(max_length=500)


class OfflineTodoPayload(Input):
    todo_id: str


class OfflineBackfillPayload(Input):
    end_at: Timestamp
    activity_type_id: str | None = None
    is_unrecorded: bool = False
    note: str = ''


class OfflineIntentResultItem(Input):
    model_config = ConfigDict(extra='forbid', validate_assignment=True)

    intent_id: str
    intent_type: IntentType
    status: Literal['applied', 'adjusted', 'skipped', 'conflict'] = 'applied'
    adjusted: bool = False
    code: str | None = None
    message: str | None = None
    record: RecordResponse | None = None
    records: list[RecordResponse] | None = None
    todo: TodoResponse | None = None
    journal_entry: JournalEntryResponse | JournalClearResponse | None = None


class OfflineReplayResponse(Input):
    synced_count: int
    adjusted_count: int
    affected_modules: list[Module]
    results: list[OfflineIntentResultItem]
