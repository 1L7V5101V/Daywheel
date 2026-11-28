import secrets
import pyotp
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from sqlalchemy import select
from app.api.deps import database, browser_session, authenticate
from app.api.serialization import serialize
from app.models import User, Session, PersonalAccessToken
from app.schemas.requests import Setup, Login, TotpLogin, Code, Disable, Password, TokenCreate
from app.services.seed_service import seed, new_id
from app.services.auth_service import hasher, DUMMY_HASH, verify_password, issue_session, record_failure, now_seconds, digest, COOKIE_NAME

router = APIRouter()

def public_user(user):
    return serialize(user, {"password_hash", "totp_secret"})

@router.get("/auth/status")
def status(request: Request, db=Depends(database)):
    user = None
    if request.cookies.get(COOKIE_NAME) and not request.headers.get("authorization"):
        try:
            user = public_user(authenticate(request, db, True).user)
        except HTTPException:
            pass
    return {"initialized": db.scalar(select(User.id).limit(1)) is not None, "user": user}

@router.post("/auth/setup", status_code=201)
def setup(body: Setup, db=Depends(database)):
    return public_user(seed(db, body.username, hasher.hash(body.password), body.primary_timezone, now_seconds()))

@router.post("/auth/login")
def login(body: Login, request: Request, response: Response, db=Depends(database)):
    user = db.scalar(select(User).where(User.username == body.username))
    if user and user.locked_until and user.locked_until > now_seconds():
        raise HTTPException(423, "Account temporarily locked")
    if not verify_password(user.password_hash if user else DUMMY_HASH, body.password):
        if user:
            if user.locked_until and user.locked_until <= now_seconds():
                user.failed_login_count = 0
                user.locked_until = None
            record_failure(db, user, request.app.state.settings)
        raise HTTPException(401, "Invalid credentials")
    if user.totp_enabled:
        challenge = secrets.token_urlsafe(48)
        # Pending challenges are hashed and held only for this process, for five minutes.
        challenges = request.app.state.challenges
        for key in list(challenges):
            if challenges[key][1] <= now_seconds():
                del challenges[key]
        challenges[digest(challenge)] = [user.id, now_seconds()+300, body.remember_me, 0]
        return {"totp_required": True, "totp_challenge_token": challenge}
    user.failed_login_count = 0
    user.locked_until = None
    issue_session(db, user.id, body.remember_me, request, response)
    return {"totp_required": False, "user": public_user(user)}

@router.post("/auth/login/totp")
def login_totp(body: TotpLogin, request: Request, response: Response, db=Depends(database)):
    key = digest(body.totp_challenge_token)
    challenge = request.app.state.challenges.get(key)
    if not challenge or challenge[1] <= now_seconds():
        request.app.state.challenges.pop(key, None)
        raise HTTPException(401, "Invalid or expired challenge")
    user = db.get(User, challenge[0])
    if not user or not user.totp_enabled or (user.locked_until and user.locked_until > now_seconds()):
        request.app.state.challenges.pop(key, None)
        raise HTTPException(401, "Invalid challenge")
    if not pyotp.TOTP(user.totp_secret).verify(body.code, valid_window=1):
        challenge[3] += 1
        if challenge[3] >= request.app.state.settings.failed_login_threshold:
            request.app.state.challenges.pop(key, None)
        record_failure(db, user, request.app.state.settings)
        raise HTTPException(401, "Invalid verification code")
    request.app.state.challenges.pop(key, None)
    user.failed_login_count = 0
    user.locked_until = None
    issue_session(db, user.id, challenge[2], request, response)
    return {"user": public_user(user)}

@router.post("/auth/logout", status_code=204)
def logout(response: Response, identity=Depends(browser_session)):
    identity.session.revoked_at = now_seconds()
    response.delete_cookie(COOKIE_NAME)

@router.post("/auth/password", status_code=204)
def password(body: Password, request: Request, identity=Depends(browser_session), db=Depends(database)):
    if not verify_password(identity.user.password_hash, body.old_password):
        raise HTTPException(401, "Invalid password")
    identity.user.password_hash = hasher.hash(body.new_password)
    identity.user.updated_at = now_seconds()
    for row in db.scalars(select(Session).where(Session.user_id == identity.user.id, Session.id != identity.session.id)):
        row.revoked_at = now_seconds()
    for key, challenge in list(request.app.state.challenges.items()):
        if challenge[0] == identity.user.id:
            del request.app.state.challenges[key]

@router.post("/auth/totp/setup")
def totp_setup(identity=Depends(browser_session)):
    if identity.user.totp_enabled:
        raise HTTPException(409, "TOTP already enabled")
    secret = pyotp.random_base32()
    identity.user.totp_secret = secret
    return {"secret": secret, "otpauth_uri": pyotp.TOTP(secret).provisioning_uri(identity.user.username, issuer_name="Daywheel")}

@router.post("/auth/totp/enable", status_code=204)
def totp_enable(body: Code, identity=Depends(browser_session)):
    if not identity.user.totp_secret or not pyotp.TOTP(identity.user.totp_secret).verify(body.code, valid_window=1):
        raise HTTPException(401, "Invalid verification code")
    identity.user.totp_enabled = 1
    identity.user.updated_at = now_seconds()

@router.post("/auth/totp/disable", status_code=204)
def totp_disable(body: Disable, request: Request, identity=Depends(browser_session)):
    user = identity.user
    valid = (body.password is not None and verify_password(user.password_hash, body.password)) or (body.code is not None and user.totp_secret and pyotp.TOTP(user.totp_secret).verify(body.code, valid_window=1))
    if not valid:
        raise HTTPException(401, "Invalid password or verification code")
    user.totp_enabled = 0
    user.totp_secret = None
    user.updated_at = now_seconds()
    for key, challenge in list(request.app.state.challenges.items()):
        if challenge[0] == user.id:
            del request.app.state.challenges[key]

@router.get("/auth/sessions")
def sessions(identity=Depends(browser_session), db=Depends(database)):
    rows = db.scalars(select(Session).where(Session.user_id == identity.user.id, Session.revoked_at.is_(None), Session.expires_at > now_seconds()))
    return [dict(serialize(row, {"token_hash"}), is_current=row.id == identity.session.id) for row in rows]

@router.delete("/auth/sessions/{session_id}", status_code=204)
def revoke_session(session_id: str, identity=Depends(browser_session), db=Depends(database)):
    row = db.get(Session, session_id)
    if row is None or row.user_id != identity.user.id:
        raise HTTPException(404, "Session not found")
    row.revoked_at = now_seconds()

@router.get("/tokens")
def tokens(identity=Depends(browser_session), db=Depends(database)):
    return [serialize(row, {"token_hash"}) for row in db.scalars(select(PersonalAccessToken).where(PersonalAccessToken.user_id == identity.user.id))]

@router.post("/tokens", status_code=201)
def create_token(body: TokenCreate, identity=Depends(browser_session), db=Depends(database)):
    token = "dw_pat_" + secrets.token_urlsafe(48)
    row = PersonalAccessToken(id=new_id(), user_id=identity.user.id, name=body.name, scope=body.scope, token_prefix=token[:15], token_hash=digest(token), expires_at=int(body.expires_at.timestamp()) if body.expires_at else None, created_at=now_seconds())
    db.add(row)
    db.flush()
    return dict(serialize(row, {"token_hash"}), token=token)

@router.delete("/tokens/{token_id}", status_code=204)
def revoke_token(token_id: str, identity=Depends(browser_session), db=Depends(database)):
    row = db.get(PersonalAccessToken, token_id)
    if row is None or row.user_id != identity.user.id:
        raise HTTPException(404, "Token not found")
    row.revoked_at = now_seconds()
