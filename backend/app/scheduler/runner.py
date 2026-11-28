import asyncio
import logging
from app.services.reminder_service import evaluate_and_dispatch

logger = logging.getLogger(__name__)


async def run_scheduler(engine, ws_manager, interval_seconds, stop):
    while not stop.is_set():
        try:
            await asyncio.to_thread(evaluate_and_dispatch, engine, ws_manager)
        except Exception:
            logger.exception('Reminder evaluation failed')
        try:
            await asyncio.wait_for(stop.wait(), timeout=interval_seconds)
        except TimeoutError:
            pass
