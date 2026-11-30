from fastapi import APIRouter, Depends, Request
from app.api.deps import data_identity, database
from app.api.serialization import timestamp
from app.schemas.sync import OfflineReplayRequest, OfflineReplayResponse
from app.services.auth_service import now_seconds
from app.services.offline_replay_service import OfflineReplayService

router = APIRouter(prefix='/sync', tags=['sync'])


@router.post('/replay', response_model=OfflineReplayResponse)
def replay(body: OfflineReplayRequest, request: Request, identity=Depends(data_identity), db=Depends(database)):
    result = OfflineReplayService(db, identity.user.id).replay(body.intents)
    for module in result.affected_modules:
        db.info.setdefault('after_commit', []).append(
            lambda mod=module: request.app.state.ws_manager.broadcast_from_thread(identity.user.id, {
                'type': 'sync.changed', 'module': mod, 'reason': 'offline.replayed',
                'timestamp': timestamp(now_seconds()),
            }))
    return result
