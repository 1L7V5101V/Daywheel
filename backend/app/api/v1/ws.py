from fastapi import APIRouter, HTTPException, WebSocket, WebSocketDisconnect
from app.api.deps import authenticate
from app.db.session import read_session

router = APIRouter()


@router.websocket('/ws')
async def websocket_endpoint(websocket: WebSocket):
    try:
        with read_session(websocket.app.state.engine) as db:
            identity = authenticate(websocket, db, browser_only=True)
            user_id = identity.user.id
    except HTTPException:
        await websocket.close(code=4401)
        return
    manager = websocket.app.state.ws_manager
    await manager.connect(user_id, websocket)
    try:
        while True:
            message = await websocket.receive_json()
            if isinstance(message, dict) and message.get('type') == 'ping':
                await websocket.send_json({'type': 'pong'})
    except (WebSocketDisconnect, ValueError, RuntimeError):
        pass
    finally:
        manager.disconnect(user_id, websocket)
