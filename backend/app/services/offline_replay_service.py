"""Replay within the caller's BEGIN IMMEDIATE transaction, one savepoint per intent."""
from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy import select
from app.api.serialization import serialize
from app.models import OfflineIntentLog, JournalEntry
from app.schemas.requests import Input
from app.schemas.timewheel import Quick
from app.schemas.journal import JournalIncrement
from app.schemas.sync import OfflineIntentResultItem, OfflineReplayResponse, OfflineTodoPayload, OfflineBackfillPayload
from app.services.auth_service import now_seconds
from app.services.seed_service import new_id
from app.services.timewheel_service import TimewheelService, fail
from app.services.todo_service import TodoService
from app.services.journal_service import JournalService


class OfflineReplayService:
    def __init__(self, db, user_id, server_now: int | None = None):
        self.db, self.user_id = db, user_id
        self.server_now = now_seconds() if server_now is None else server_now

    def replay(self, intents):
        """Results follow execution order (including cached duplicates).

        Counters count distinct intent IDs: applied/adjusted/skipped are synced,
        conflicts are not. Cached results count, but never affect modules.
        """
        results, modules, counted = [], set(), {}
        for intent in sorted(intents, key=lambda i: (i.triggered_at, i.client_seq, i.intent_id)):
            cached = self.db.scalar(select(OfflineIntentLog).where(
                OfflineIntentLog.user_id == self.user_id, OfflineIntentLog.intent_id == intent.intent_id))
            if cached is not None:
                result = OfflineIntentResultItem.model_validate_json(cached.result_json)
            else:
                result = OfflineIntentResultItem(intent_id=intent.intent_id, intent_type=intent.intent_type)
                wrote = False
                if intent.triggered_at > self.server_now + 60:
                    self.adjust(result, 'FUTURE_TIMESTAMP', 'Client timestamp is more than 60 seconds ahead', 'conflict')
                else:
                    try:
                        # Exceptions must escape this context: a translated flush
                        # failure still requires rolling back the failed savepoint.
                        with self.db.begin_nested():
                            wrote = self.execute(intent, result, min(intent.triggered_at, self.server_now))
                            self.db.flush()
                    except HTTPException as exc:
                        detail = exc.detail if isinstance(exc.detail, dict) else {'message': str(exc.detail)}
                        result = OfflineIntentResultItem(intent_id=intent.intent_id, intent_type=intent.intent_type)
                        self.adjust(result, detail.get('code', 'NOT_FOUND' if exc.status_code == 404 else 'INTENT_CONFLICT'),
                                    detail.get('message', 'Intent could not be applied'), 'conflict')
                    except ValidationError as exc:
                        result = OfflineIntentResultItem(intent_id=intent.intent_id, intent_type=intent.intent_type)
                        self.adjust(result, 'INVALID_PAYLOAD', str(exc), 'conflict')
                    else:
                        if intent.triggered_at > self.server_now:
                            self.adjust(result, result.code, result.message or 'Client timestamp clamped to server time')
                        if wrote:
                            modules.add(intent.intent_type.split('.')[0])
                self.db.add(OfflineIntentLog(id=new_id(), user_id=self.user_id, intent_id=intent.intent_id,
                    intent_type=intent.intent_type, triggered_at=intent.triggered_at, status=result.status,
                    adjusted=int(result.adjusted), result_json=result.model_dump_json(), processed_at=self.server_now))
                # Make the log visible to another occurrence in this same batch.
                self.db.flush()
            results.append(result)
            counted.setdefault(intent.intent_id, result)
        return OfflineReplayResponse(
            synced_count=sum(r.status != 'conflict' for r in counted.values()),
            adjusted_count=sum(r.adjusted for r in counted.values()),
            affected_modules=sorted(modules), results=results)

    @staticmethod
    def adjust(result, code=None, message=None, status='adjusted'):
        result.status, result.adjusted = status, True
        result.code, result.message = code, message

    def preview(self, intent, result, start, end):
        preview = intent.preview
        if preview is not None and ((preview.start_at is not None and preview.start_at != start)
                                    or (preview.end_at is not None and preview.end_at != end)):
            self.adjust(result, message='部分时间已按其他设备的记录调整')

    def execute(self, intent, result, at):
        module, action = intent.intent_type.split('.')
        if module == 'timewheel':
            return self.timewheel(intent, result, at, action)
        if module == 'todo':
            payload = OfflineTodoPayload.model_validate(intent.payload)
            svc = TodoService(self.db, self.user_id)
            row = svc.get(payload.todo_id)
            already = (row.completed_at is not None) == (action == 'complete')
            result.todo = serialize(getattr(svc, action)(payload.todo_id))
            if already:
                self.adjust(result, 'TODO_ALREADY_IN_STATE', 'Todo already has the requested state')
            return not already
        payload = JournalIncrement.model_validate(intent.payload)
        svc = JournalService(self.db, self.user_id)
        # Online clear permits removing archived history. Offline writes require
        # an active item for both actions, per the replay protocol.
        if svc.get(payload.item_id).archived_at is not None:
            fail('JOURNAL_ITEM_ARCHIVED', '已归档的日志项不能打卡')
        existed = self.db.scalar(select(JournalEntry.id).where(JournalEntry.user_id == self.user_id,
            JournalEntry.item_id == payload.item_id, JournalEntry.entry_date == payload.entry_date)) is not None
        result.journal_entry = getattr(svc, action)(payload.item_id, payload.entry_date)
        return action == 'increment' or existed

    def timewheel(self, intent, result, at, action):
        svc = TimewheelService(self.db, self.user_id, now=self.server_now)
        if action == 'mark_unrecorded':
            Input.model_validate(intent.payload)
            gaps = svc.unrecorded_gaps(at)
            result.records = [serialize(r) for r in svc.fill_unrecorded(gaps)]
            if not gaps:
                self.adjust(result, 'TIMEWHEEL_OCCUPIED', 'No unrecorded gaps before the triggered time')
            else:
                # Compare the span of newly filled gaps, before adjacent merges.
                self.preview(intent, result, gaps[0][0], gaps[-1][1])
            return bool(gaps)
        if action == 'quick':
            payload = Quick.model_validate(intent.payload)
            svc.selection(payload.activity_type_id, False)
            if svc.settings().first_record_start_at is None:
                result.record = serialize(svc.replay_first_quick(at, payload.activity_type_id))
                self.preview(intent, result, at, at + 60)
                return True
            end = at
            values = payload.model_dump()
        else:
            payload = OfflineBackfillPayload.model_validate(intent.payload)
            if svc.settings().first_record_start_at is None:
                fail('FIRST_RECORD_NOT_STARTED', '先单击一个活动开始记录')
            svc.selection(payload.activity_type_id, payload.is_unrecorded)
            end = min(payload.end_at, at)
            values = payload.model_dump(exclude={'end_at'})
            if end != payload.end_at:
                self.adjust(result, message='Backfill end clamped to the triggered time')
        start = svc.replay_anchor(end)
        if start is None:
            self.adjust(result, 'TIMEWHEEL_OCCUPIED', 'The historical time is already occupied')
            return False
        result.record = serialize(svc.insert_record(start, end, **values))
        self.preview(intent, result, start, end)
        return True
