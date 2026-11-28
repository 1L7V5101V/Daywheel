from concurrent.futures import ThreadPoolExecutor
import pyotp
from fastapi.testclient import TestClient
from sqlalchemy import select
from app.config import Settings
from app.main import create_app
from app.db.session import immediate_transaction
from app.models import User
from app.services.auth_service import now_seconds


def test_concurrent_setup(client):
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(lambda _: client.post('/auth/setup', json={'username':'admin','password':'password123'}).status_code, range(2)))
    assert sorted(results) == [201,403]


def test_secure_cookie(tmp_path):
    settings = Settings(db_path=tmp_path/'secure.db',cookie_secure=True,admin_username=None,admin_password=None)
    with TestClient(create_app(settings),base_url='https://testserver') as client:
        client.post('/auth/setup',json={'username':'admin','password':'password123'})
        response=client.post('/auth/login',json={'username':'admin','password':'password123'})
        assert 'Secure' in response.headers['set-cookie']
        assert client.get('/api/v1/settings').status_code==200


def test_totp_attempt_lockout_and_password_disable(logged_in):
    client=logged_in
    secret=client.post('/auth/totp/setup').json()['secret']
    totp=pyotp.TOTP(secret)
    assert client.post('/auth/totp/enable',json={'code':totp.now()}).status_code==204
    wrong=next(f'{number:06d}' for number in range(100) if not totp.verify(f'{number:06d}', valid_window=1))
    for _ in range(5):
        result=client.post('/auth/login',json={'username':'admin','password':'password123'})
        challenge=result.json()['totp_challenge_token']
        assert client.post('/auth/login/totp',json={'totp_challenge_token':challenge,'code':wrong}).status_code==401
    assert client.post('/auth/login',json={'username':'admin','password':'password123'}).status_code==423
    with immediate_transaction(client.app.state.engine) as db:
        user=db.scalar(select(User))
        assert user.failed_login_count==5
        user.locked_until=now_seconds()-1
    assert client.post('/auth/totp/disable',json={'password':'password123'}).status_code==204
    with immediate_transaction(client.app.state.engine) as db:
        user=db.scalar(select(User))
        assert not user.totp_enabled and user.totp_secret is None
