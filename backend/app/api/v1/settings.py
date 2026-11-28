from fastapi import APIRouter, Depends
from app.api.deps import database, data_identity, sync_after_commit
from app.api.serialization import serialize
from app.models import UserSettings
from app.schemas.requests import SettingsPatch
from app.services.auth_service import now_seconds
router = APIRouter()

@router.get("/settings")
def get_settings(identity=Depends(data_identity), db=Depends(database)):
    return serialize(db.get(UserSettings, identity.user.id))

@router.patch("/settings", dependencies=[sync_after_commit("settings", "settings.updated")])
def patch_settings(body: SettingsPatch, identity=Depends(data_identity), db=Depends(database)):
    row = db.get(UserSettings, identity.user.id)
    changes = body.model_dump(exclude_unset=True)
    if changes:
        for key, value in changes.items():
            setattr(row, key, value)
        row.updated_at = now_seconds()
        row.version += 1
    return serialize(row)
