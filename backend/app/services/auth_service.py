import hashlib
import secrets
import time
from argon2 import PasswordHasher, Type
from argon2.exceptions import VerificationError, InvalidHashError
from app.models import Session
from .seed_service import new_id

hasher = PasswordHasher(type=Type.ID)
DUMMY_HASH = hasher.hash(secrets.token_urlsafe(32))
COOKIE_NAME = "daywheel_session"

def now_seconds():
    return int(time.time())

def digest(token):
    return hashlib.sha256(token.encode()).hexdigest()

def verify_password(encoded, password):
    try:
        return hasher.verify(encoded, password)
    except (VerificationError, InvalidHashError):
        return False

def issue_session(db, user_id, remember_me, request, response):
    now = now_seconds()
    lifetime = 90 * 86400 if remember_me else 86400
    token = secrets.token_urlsafe(48)
    row = Session(id=new_id(), user_id=user_id, token_hash=digest(token), device_name=request.headers.get("user-agent", "")[:200], user_agent=request.headers.get("user-agent", ""), ip_address=request.client.host if request.client else "", remember_me=int(remember_me), expires_at=now+lifetime, last_seen_at=now, created_at=now)
    db.add(row)
    response.set_cookie(COOKIE_NAME, token, max_age=lifetime if remember_me else None, httponly=True, secure=request.app.state.settings.cookie_secure, samesite="lax")
    return row

def record_failure(db, user, settings):
    user.failed_login_count += 1
    if user.failed_login_count >= settings.failed_login_threshold:
        user.locked_until = now_seconds() + settings.lockout_duration_seconds
    user.updated_at = now_seconds()
    # Persist failure counters even though the request subsequently returns an error.
    db.commit()
