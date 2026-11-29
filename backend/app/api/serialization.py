from datetime import datetime, timezone
from sqlalchemy import inspect

TIME_FIELDS = {"locked_until", "incomplete_since"}
BOOL_FIELDS = {"is_primary_local", "is_selected", "read_only", "is_google_primary", "is_all_day", "is_cancelled_exception", "is_unrecorded", "is_placeholder", "archived_with_category", "totp_enabled", "remember_me", "timewheel_reminder_enabled", "dnd_enabled", "journal_reminder_enabled"}
def timestamp(value):
    return datetime.fromtimestamp(value, timezone.utc).isoformat().replace('+00:00', 'Z') if value is not None else None

def serialize(row, exclude=()):
    result = {}
    for column in inspect(type(row)).columns:
        key = column.key
        if key in exclude:
            continue
        value = getattr(row, key)
        if value is not None and (key.endswith("_at") or key in TIME_FIELDS):
            value = timestamp(value)
        elif key in BOOL_FIELDS:
            value = bool(value)
        result[key] = value
    return result
