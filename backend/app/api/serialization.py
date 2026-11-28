from datetime import datetime, timezone
from sqlalchemy import inspect

TIME_FIELDS = {"locked_until", "incomplete_since"}
BOOL_FIELDS = {"totp_enabled", "remember_me", "timewheel_reminder_enabled", "dnd_enabled", "journal_reminder_enabled"}
def serialize(row, exclude=()):
    result = {}
    for column in inspect(type(row)).columns:
        key = column.key
        if key in exclude:
            continue
        value = getattr(row, key)
        if value is not None and (key.endswith("_at") or key in TIME_FIELDS):
            value = datetime.fromtimestamp(value, timezone.utc).isoformat().replace("+00:00", "Z")
        elif key in BOOL_FIELDS:
            value = bool(value)
        result[key] = value
    return result
