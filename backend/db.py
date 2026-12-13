"""Database setup: SQLite by default (offline-capable), Postgres when DATABASE_URL is set.

Neon / Supabase / Render URLs come as `postgres://` or `postgresql://`; they are normalised to
the psycopg 3 driver (`postgresql+psycopg://`).
"""

from __future__ import annotations

import os
from collections.abc import Iterator
from pathlib import Path

from sqlalchemy import create_engine
from sqlalchemy.engine import Engine
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

BACKEND_DIR = Path(__file__).resolve().parent
DEFAULT_SQLITE_PATH = BACKEND_DIR / "immune_zero.db"


class Base(DeclarativeBase):
    pass


def normalize_url(url: str | None) -> str:
    """Resolve the effective SQLAlchemy URL."""
    if not url:
        return f"sqlite:///{DEFAULT_SQLITE_PATH.as_posix()}"
    if url.startswith("postgres://"):
        url = "postgresql://" + url[len("postgres://") :]
    if url.startswith("postgresql://"):
        url = "postgresql+psycopg://" + url[len("postgresql://") :]
    return url


def _make_engine(url: str) -> Engine:
    if url.startswith("sqlite"):
        # FastAPI may touch the session from a threadpool worker
        return create_engine(url, connect_args={"check_same_thread": False})
    # small pool: Render free tier + Neon/Supabase connection limits
    return create_engine(url, pool_pre_ping=True, pool_size=3, max_overflow=2)


engine: Engine = _make_engine(normalize_url(os.getenv("DATABASE_URL")))
SessionLocal = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)


def configure(url: str | None) -> Engine:
    """Re-point the engine (used by tests to isolate a temporary SQLite file)."""
    global engine
    engine.dispose()
    engine = _make_engine(normalize_url(url))
    SessionLocal.configure(bind=engine)
    return engine


def init_db() -> None:
    # import for side effect: registers ORM tables on Base.metadata
    from backend import models  # noqa: F401

    Base.metadata.create_all(bind=engine)


def get_db() -> Iterator[Session]:
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def dialect_name() -> str:
    return engine.dialect.name
