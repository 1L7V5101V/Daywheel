from datetime import datetime
from typing import Literal
from pydantic import BaseModel, ConfigDict, Field, field_validator
from app.config import Settings

class Input(BaseModel):
    model_config = ConfigDict(extra="forbid")

class Setup(Input):
    username: str = Field(min_length=1, max_length=200)
    password: str = Field(min_length=8, max_length=1024)
    primary_timezone: str = "UTC"
    _timezone = field_validator("primary_timezone")(Settings.timezone_valid.__func__)

class Login(Input):
    username: str
    password: str = Field(max_length=1024)
    remember_me: bool = False

class Code(Input):
    code: str = Field(pattern=r"^\d{6}$")

class TotpLogin(Code):
    totp_challenge_token: str

class Disable(Input):
    password: str | None = Field(default=None, max_length=1024)
    code: str | None = Field(default=None, pattern=r"^\d{6}$")

class Password(Input):
    old_password: str = Field(max_length=1024)
    new_password: str = Field(min_length=8, max_length=1024)

class TokenCreate(Input):
    name: str = Field(min_length=1, max_length=200)
    scope: Literal["read", "write"]
    expires_at: datetime | None = None
    @field_validator("expires_at")
    @classmethod
    def aware(cls, value):
        if value is not None and (value.tzinfo is None or value.microsecond or value.timestamp() <= datetime.now().timestamp()):
            raise ValueError("expires_at must be a future timezone-aware whole second")
        return value

class SettingsPatch(Input):
    primary_timezone: str | None = None
    theme: Literal["light", "dark", "system"] | None = None
    timewheel_reminder_enabled: bool | None = None
    timewheel_reminder_interval_min: int | None = Field(default=None, gt=0)
    dnd_enabled: bool | None = None
    dnd_start_hhmm: str | None = Field(default=None, pattern=r"^(?:[01]\d|2[0-3]):[0-5]\d$")
    dnd_end_hhmm: str | None = Field(default=None, pattern=r"^(?:[01]\d|2[0-3]):[0-5]\d$")
    journal_reminder_enabled: bool | None = None
    journal_reminder_time_hhmm: str | None = Field(default=None, pattern=r"^(?:[01]\d|2[0-3]):[0-5]\d$")
    @field_validator("primary_timezone")
    @classmethod
    def timezone_valid(cls, value):
        return Settings.timezone_valid(value) if value is not None else value
    @field_validator("*")
    @classmethod
    def non_null(cls, value):
        if value is None:
            raise ValueError("Settings cannot be null")
        return value
