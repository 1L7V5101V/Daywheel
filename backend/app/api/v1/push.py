from fastapi import APIRouter, Depends, Request, Response
from pydantic import BaseModel, Field, HttpUrl, field_validator
from sqlalchemy import select
from app.api.deps import browser_session, data_identity, database
from app.models.settings import PushSubscription
from app.services.auth_service import now_seconds
from app.services.seed_service import new_id

router = APIRouter(prefix='/push', tags=['push'])


class SubscriptionBody(BaseModel):
    endpoint: str = Field(min_length=1, max_length=4096)
    p256dh: str = Field(min_length=1)
    auth: str = Field(min_length=1)

    @field_validator('endpoint')
    @classmethod
    def valid_endpoint(cls, value):
        if HttpUrl(value).scheme != 'https':
            raise ValueError('Push endpoint must use HTTPS')
        return value


@router.get('/vapid-public-key')
def public_key(request: Request, identity=Depends(data_identity)):
    settings = request.app.state.settings
    configured = bool(settings.vapid_public_key and settings.vapid_private_key)
    return {'configured': configured, 'public_key': settings.vapid_public_key if configured else None}


@router.post('/subscriptions', status_code=201)
def subscribe(body: SubscriptionBody, request: Request, identity=Depends(browser_session), db=Depends(database)):
    row = db.scalar(select(PushSubscription).where(PushSubscription.endpoint == body.endpoint))
    now = now_seconds()
    if row is None:
        row = PushSubscription(id=new_id(), created_at=now, endpoint=body.endpoint)
        db.add(row)
    row.user_id = identity.user.id
    row.p256dh = body.p256dh
    row.auth = body.auth
    row.user_agent = request.headers.get('user-agent', '')
    row.updated_at = now
    return {'endpoint': row.endpoint}


@router.delete('/subscriptions', status_code=204)
def unsubscribe(endpoint: str, identity=Depends(browser_session), db=Depends(database)):
    row = db.scalar(select(PushSubscription).where(PushSubscription.endpoint == endpoint, PushSubscription.user_id == identity.user.id))
    if row is not None:
        db.delete(row)
    return Response(status_code=204)
