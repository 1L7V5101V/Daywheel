import asyncio
from contextlib import asynccontextmanager
from pathlib import Path
from alembic import command
from alembic.config import Config
from fastapi import FastAPI
from app.config import Settings
from app.ws.manager import ConnectionManager
from app.scheduler.runner import run_scheduler
from app.api.v1.ws import router as ws_router
from app.api.v1.push import router as push_router
from app.db.session import make_engine, immediate_transaction
from app.api.v1.auth import router as auth_router
from app.api.v1.settings import router as settings_router
from app.api.v1.timewheel import router as timewheel_router
from app.api.v1.todos import router as todos_router
from app.api.v1.journal import router as journal_router
from app.api.v1.data import router as data_router
from app.api.v1.calendar import router as calendar_router
from app.api.v1.google_calendar import router as google_calendar_router
from app.api.v1.sync import router as sync_router
from app.services.google_calendar_service import GoogleCalendarClient
from app.services.seed_service import seed
from app.services.auth_service import hasher, now_seconds
from app.models import User
from sqlalchemy import select


def create_app(settings: Settings | None = None):
    settings = settings or Settings()
    @asynccontextmanager
    async def lifespan(app):
        app.state.engine = make_engine(settings.db_path)
        app.state.challenges = {}
        app.state.import_previews = {}
        app.state.google_oauth_states = {}
        app.state.google_client = GoogleCalendarClient()
        stop = asyncio.Event()
        scheduler = None
        try:
            config = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
            config.set_main_option("script_location", str(Path(__file__).resolve().parents[1] / "alembic"))
            config.attributes["engine"] = app.state.engine
            command.upgrade(config, "head")
            if settings.admin_username:
                with immediate_transaction(app.state.engine) as db:
                    if db.scalar(select(User.id).limit(1)) is None:
                        seed(db, settings.admin_username, hasher.hash(settings.admin_password), settings.primary_timezone, now_seconds())
            if settings.scheduler_enabled:
                scheduler = asyncio.create_task(run_scheduler(app.state.engine, app.state.ws_manager, settings.scheduler_interval_seconds, stop,
                    settings=settings, google_client=app.state.google_client))
            yield
        finally:
            stop.set()
            if scheduler is not None:
                await scheduler
            app.state.engine.dispose()
            app.state.challenges.clear()
            app.state.import_previews.clear()
            app.state.google_oauth_states.clear()
    app = FastAPI(title="Daywheel", lifespan=lifespan)
    app.state.settings = settings
    app.state.ws_manager = ConnectionManager(settings)
    app.include_router(ws_router, prefix="/api/v1")
    app.include_router(push_router, prefix="/api/v1")
    app.include_router(auth_router, prefix="/api/v1")
    app.include_router(settings_router, prefix="/api/v1")
    app.include_router(timewheel_router, prefix="/api/v1")
    app.include_router(todos_router, prefix="/api/v1")
    app.include_router(journal_router, prefix="/api/v1")
    app.include_router(data_router, prefix="/api/v1")
    app.include_router(calendar_router, prefix="/api/v1")
    app.include_router(google_calendar_router, prefix="/api/v1")
    app.include_router(sync_router, prefix="/api/v1")
    # Short authentication paths also support the standalone initialization page.
    app.include_router(auth_router, include_in_schema=False)
    @app.get("/api/v1/health")
    def health():
        return {"status": "ok"}
    return app

app = create_app()
