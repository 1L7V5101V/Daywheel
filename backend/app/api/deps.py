from dataclasses import dataclass
from fastapi import Depends, HTTPException, Request
from sqlalchemy import select
from app.db.session import immediate_transaction
from app.models import User, Session, PersonalAccessToken
from app.services.auth_service import COOKIE_NAME, digest, now_seconds


def database(request: Request):
    with immediate_transaction(request.app.state.engine) as db:
        yield db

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
        row.last_used_at = now
        return Identity(db.get(User, row.user_id), pat=row)
    token = request.cookies.get(COOKIE_NAME)
    row = db.scalar(select(Session).where(Session.token_hash == digest(token))) if token else None
    if row is None or row.revoked_at is not None or row.expires_at <= now:
        raise HTTPException(401, "Login required")
    row.last_seen_at = now
    return Identity(db.get(User, row.user_id), session=row)

def browser_session(request: Request, db=Depends(database)):
    return authenticate(request, db, browser_only=True)

def data_identity(request: Request, db=Depends(database)):
    return authenticate(request, db)
