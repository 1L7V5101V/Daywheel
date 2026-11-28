from dataclasses import dataclass
from fastapi import Depends, HTTPException, Request
from sqlalchemy import select
from app.db.session import immediate_transaction, read_session
from app.models import User, Session, PersonalAccessToken
from app.services.auth_service import COOKIE_NAME, digest, now_seconds


WRITE_METHODS = {"POST", "PATCH", "PUT", "DELETE"}


def database(request: Request):
    transaction = immediate_transaction if request.method in WRITE_METHODS else read_session
    with transaction(request.app.state.engine) as db:
        yield db
    for callback in db.info.get("after_commit", []):
        callback()

@dataclass
class Identity:
    user: User
    session: Session | None = None
    pat: PersonalAccessToken | None = None

def authenticate(request, db, browser_only=False):
    authorization = request.headers.get("authorization")
    now = now_seconds()
    if authorization:
        if browser_only:
            raise HTTPException(403, "Browser session required")
        scheme, _, token = authorization.partition(" ")
        if scheme.lower() != "bearer" or not token.startswith("dw_pat_"):
            raise HTTPException(401, "Invalid bearer token")
        row = db.scalar(select(PersonalAccessToken).where(PersonalAccessToken.token_hash == digest(token)))
        if row is None or row.revoked_at is not None or (row.expires_at is not None and row.expires_at <= now):
            raise HTTPException(401, "Invalid or expired token")
        if row.scope not in {"read", "write"}:
            raise HTTPException(403, "Invalid token scope")
        if row.scope == "read" and request.method not in {"GET", "HEAD", "OPTIONS"}:
            raise HTTPException(403, "Read-only token")
        # Activity timestamps are best-effort metadata. Reads must never need a writer lock.
        if getattr(request, "method", None) in WRITE_METHODS:
            row.last_used_at = now
        return Identity(db.get(User, row.user_id), pat=row)
    token = request.cookies.get(COOKIE_NAME)
    row = db.scalar(select(Session).where(Session.token_hash == digest(token))) if token else None
    if row is None or row.revoked_at is not None or row.expires_at <= now:
        raise HTTPException(401, "Login required")
    if getattr(request, "method", None) in WRITE_METHODS:
        row.last_seen_at = now
    return Identity(db.get(User, row.user_id), session=row)

def browser_session(request: Request, db=Depends(database)):
    return authenticate(request, db, browser_only=True)

def data_identity(request: Request, db=Depends(database)):
    return authenticate(request, db)


def sync_after_commit(module, reason):
    def queue(request: Request, identity=Depends(data_identity), db=Depends(database)):
        from app.api.serialization import timestamp
        db.info.setdefault("after_commit", []).append(
            lambda: request.app.state.ws_manager.broadcast_from_thread(identity.user.id, {
                "type": "sync.changed", "module": module, "reason": reason,
                "timestamp": timestamp(now_seconds()),
            })
        )
    return Depends(queue)
