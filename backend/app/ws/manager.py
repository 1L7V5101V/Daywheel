import asyncio
import logging
from threading import RLock

logger = logging.getLogger(__name__)


class ConnectionManager:
    def __init__(self, settings=None):
        self.settings = settings
        self._connections = {}
        self._lock = RLock()

    async def connect(self, user_id, websocket):
        await websocket.accept()
        with self._lock:
            self._connections.setdefault(user_id, {})[websocket] = asyncio.get_running_loop()

    def disconnect(self, user_id, websocket):
        with self._lock:
            connections = self._connections.get(user_id, {})
            connections.pop(websocket, None)
            if not connections:
                self._connections.pop(user_id, None)

    async def _send(self, user_id, websocket, message):
        try:
            await websocket.send_json(message)
        except Exception:
            self.disconnect(user_id, websocket)

    def broadcast_from_thread(self, user_id, message):
        with self._lock:
            connections = list(self._connections.get(user_id, {}).items())
        for websocket, loop in connections:
            coroutine = self._send(user_id, websocket, message)
            try:
                asyncio.run_coroutine_threadsafe(coroutine, loop)
            except RuntimeError:
                coroutine.close()
                self.disconnect(user_id, websocket)

    async def broadcast(self, user_id, message):
        self.broadcast_from_thread(user_id, message)
