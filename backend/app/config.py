from pathlib import Path
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
from pydantic import field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="DAYWHEEL_")
    db_path: Path = Path("daywheel.db")
    vapid_public_key: str | None = None
    vapid_private_key: str | None = None
    vapid_subject: str = "mailto:admin@daywheel.local"
    scheduler_enabled: bool = True
    scheduler_interval_seconds: int = 60
    cookie_secure: bool = True
    admin_username: str | None = None
    admin_password: str | None = None
    primary_timezone: str = "UTC"
    failed_login_threshold: int = 5
    lockout_duration_seconds: int = 900

    @field_validator("primary_timezone")
    @classmethod
    def timezone_valid(cls, value):
        try:
            ZoneInfo(value)
        except (ZoneInfoNotFoundError, ValueError):
            raise ValueError("Invalid IANA timezone")
        return value

    @model_validator(mode="after")
    def validate_config(self):
        if bool(self.admin_username) != bool(self.admin_password):
            raise ValueError("Both administrator credentials must be supplied")
        if self.failed_login_threshold < 1 or self.lockout_duration_seconds < 1:
            raise ValueError("Lockout settings must be positive")
        if self.scheduler_interval_seconds < 1:
            raise ValueError("Scheduler interval must be positive")
        return self
