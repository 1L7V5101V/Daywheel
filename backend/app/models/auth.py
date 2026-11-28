from sqlalchemy import Column, Text, Integer, ForeignKey, CheckConstraint, UniqueConstraint, Index, text
from app.db.base import Base

class User(Base):
    __tablename__ = "users"
    id = Column(Text, primary_key=True)
    username = Column(Text, nullable=False, unique=True)
    password_hash = Column(Text, nullable=False)
    totp_secret = Column(Text, nullable=True)
    totp_enabled = Column(Integer, nullable=False, server_default=text('0'))
    failed_login_count = Column(Integer, nullable=False, server_default=text('0'))
    locked_until = Column(Integer, nullable=True)
    created_at = Column(Integer, nullable=False)
    updated_at = Column(Integer, nullable=False)

class Session(Base):
    __tablename__ = "sessions"
    id = Column(Text, primary_key=True)
    user_id = Column(Text, ForeignKey('users.id', ondelete="CASCADE"), nullable=False)
    token_hash = Column(Text, nullable=False, unique=True)
    device_name = Column(Text, nullable=False, server_default=text("''"))
    user_agent = Column(Text, nullable=False, server_default=text("''"))
    ip_address = Column(Text, nullable=False, server_default=text("''"))
    remember_me = Column(Integer, nullable=False, server_default=text('0'))
    expires_at = Column(Integer, nullable=False)
    last_seen_at = Column(Integer, nullable=False)
    created_at = Column(Integer, nullable=False)
    revoked_at = Column(Integer, nullable=True)
    __table_args__ = (Index('idx_sessions_user', text('user_id'), text('revoked_at'), text('expires_at')),)

class PersonalAccessToken(Base):
    __tablename__ = "personal_access_tokens"
    id = Column(Text, primary_key=True)
    user_id = Column(Text, ForeignKey('users.id', ondelete="CASCADE"), nullable=False)
    name = Column(Text, nullable=False)
    token_prefix = Column(Text, nullable=False)
    token_hash = Column(Text, nullable=False, unique=True)
    scope = Column(Text, CheckConstraint("scope IN ('read', 'write')"), nullable=False)
    expires_at = Column(Integer, nullable=True)
    last_used_at = Column(Integer, nullable=True)
    revoked_at = Column(Integer, nullable=True)
    created_at = Column(Integer, nullable=False)
    __table_args__ = (Index('idx_pat_user', text('user_id'), text('revoked_at')),)

