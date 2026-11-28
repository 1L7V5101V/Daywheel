from typing import Annotated
from pydantic import BeforeValidator, Field
from app.schemas.requests import Input


def trim_title(value):
    return value.strip() if isinstance(value, str) else value


Title = Annotated[str, BeforeValidator(trim_title), Field(min_length=1, max_length=200)]


class TodoCreate(Input):
    title: Title


class TodoPatch(Input):
    title: Title


class TodoResponse(Input):
    id: str
    user_id: str
    title: str
    normalized_title: str
    created_at: str
    completed_at: str | None
    incomplete_since: str
    updated_at: str
    deleted_at: str | None
    version: int


class TodosResponse(Input):
    incomplete: list[TodoResponse]
    completed: list[TodoResponse]
    completed_total: int
    has_more_completed: bool
