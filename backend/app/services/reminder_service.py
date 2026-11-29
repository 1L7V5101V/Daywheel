"""Primary-timezone reminders. Dispatch logs are committed before external I/O."""
import json
import logging
from datetime import datetime, timezone
from zoneinfo import ZoneInfo
from sqlalchemy import select, func
from app.config import Settings
from app.db.session import immediate_transaction, read_session
from app.models.settings import UserSettings, PushSubscription, ReminderDispatchLog
from app.models.timewheel import ActivityRecord
from app.models.journal import JournalEntry
from app.services.auth_service import now_seconds
from app.services.seed_service import new_id
from app.api.serialization import timestamp
from app.services.calendar_reminder_service import collect_due_calendar_reminders, commit_calendar_reminder_actions

logger = logging.getLogger(__name__)


def in_dnd(settings, hhmm):
    if not settings.dnd_enabled:
        return False
    start, end = settings.dnd_start_hhmm, settings.dnd_end_hhmm
    if start > end:
        return hhmm >= start or hhmm < end
    return start <= hhmm < end


def default_push_sender(subscription, message, settings):
    if not (settings.vapid_public_key and settings.vapid_private_key):
        return
    try:
        from pywebpush import webpush
    except ImportError:
        return
    webpush(subscription_info=subscription, data=json.dumps(message),
            vapid_private_key=settings.vapid_private_key,
            vapid_claims={'sub': settings.vapid_subject}, timeout=10)


def evaluate_and_dispatch(engine, ws_manager, now_utc=None, push_sender=None):
    now = now_seconds() if now_utc is None else now_utc
    pending = []
    candidates = []
    with read_session(engine) as db:
        for settings in db.scalars(select(UserSettings)):
            local = datetime.fromtimestamp(now, timezone.utc).astimezone(ZoneInfo(settings.primary_timezone))
            hhmm, today = local.strftime('%H:%M'), local.date().isoformat()
            due = []
            if settings.timewheel_reminder_enabled:
                last_end = db.scalar(select(func.max(ActivityRecord.end_at)).where(
                    ActivityRecord.user_id == settings.user_id, ActivityRecord.deleted_at.is_(None)))
                if last_end is not None and now - last_end >= settings.timewheel_reminder_interval_min * 60 and not in_dnd(settings, hhmm):
                    due.append(('timewheel_inactivity', str(last_end), '时间记录提醒',
                                f'已经连续 {settings.timewheel_reminder_interval_min} 分钟未记录活动了', '/timewheel'))
            if settings.journal_reminder_enabled and hhmm >= settings.journal_reminder_time_hhmm:
                recorded = db.scalar(select(JournalEntry.id).where(JournalEntry.user_id == settings.user_id,
                    JournalEntry.entry_date == today, JournalEntry.count >= 1).limit(1))
                if recorded is None:
                    due.append(('journal_daily', today, '每日日志提醒', '今天还没有身体日志记录，记得打卡。', '/journal'))
            for kind, key, title, body, target in due:
                exists = db.scalar(select(ReminderDispatchLog.id).where(
                    ReminderDispatchLog.user_id == settings.user_id,
                    ReminderDispatchLog.reminder_type == kind, ReminderDispatchLog.dedupe_key == key))
                if exists is not None:
                    continue
                subscriptions = [(r.id, {'endpoint': r.endpoint, 'keys': {'p256dh': r.p256dh, 'auth': r.auth}})
                    for r in db.scalars(select(PushSubscription).where(PushSubscription.user_id == settings.user_id))]
                notification = (settings.user_id, {'type': 'notification.reminder', 'reminder_type': kind,
                    'title': title, 'body': body, 'target_path': target, 'timestamp': timestamp(now)}, subscriptions)
                candidates.append((key, notification))
        calendar_actions = collect_due_calendar_reminders(db, now)
    if candidates or calendar_actions:
        with immediate_transaction(engine) as db:
            for key, notification in candidates:
                user_id, message, _ = notification
                kind = message['reminder_type']
                # Another scheduler may have dispatched after the read session closed.
                exists = db.scalar(select(ReminderDispatchLog.id).where(
                    ReminderDispatchLog.user_id == user_id,
                    ReminderDispatchLog.reminder_type == kind, ReminderDispatchLog.dedupe_key == key))
                if exists is not None:
                    continue
                db.add(ReminderDispatchLog(id=new_id(), user_id=user_id, reminder_type=kind,
                    dedupe_key=key, dispatched_at=now))
                pending.append(notification)
            pending.extend(commit_calendar_reminder_actions(db, calendar_actions, now))
    config = getattr(ws_manager, 'settings', None) or Settings()
    sender = push_sender or (lambda subscription, message: default_push_sender(subscription, message, config))
    for user_id, message, subscriptions in pending:
        try:
            ws_manager.broadcast_from_thread(user_id, message)
        except Exception:
            logger.exception('Reminder WebSocket dispatch failed')
        for subscription_id, subscription in subscriptions:
            try:
                sender(subscription, message)
            except Exception as exc:
                response = getattr(exc, 'response', None)
                if getattr(response, 'status_code', None) in (404, 410):
                    with immediate_transaction(engine) as db:
                        row = db.get(PushSubscription, subscription_id)
                        if row is not None:
                            db.delete(row)
                else:
                    logger.warning('Web Push dispatch failed: %s', type(exc).__name__)
