import asyncio
import logging
from app.services.reminder_service import evaluate_and_dispatch
from app.services.google_calendar_service import sync_due_google_calendars

logger = logging.getLogger(__name__)


async def run_scheduler(engine, ws_manager, interval_seconds, stop, settings=None, google_client=None):
    while not stop.is_set():
        try:
            await asyncio.to_thread(evaluate_and_dispatch, engine, ws_manager)
        except Exception:
            logger.exception('Reminder evaluation failed')
        if settings is not None and google_client is not None:
            try:
                await asyncio.to_thread(sync_due_google_calendars, engine, ws_manager, settings, google_client)
            except Exception:
                logger.exception('Google calendar synchronization failed')
        try:
            await asyncio.wait_for(stop.wait(), timeout=interval_seconds)
        except TimeoutError:
            pass
