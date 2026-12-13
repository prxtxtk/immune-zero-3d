"""RunRecord ORM model + Pydantic request/response schemas."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import Boolean, DateTime, Float, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from backend.db import Base

RunMode = Literal["hosted", "local_intel"]


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


class RunRecord(Base):
    """One finished mission: leaderboard entry + AMR telemetry."""

    __tablename__ = "runs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    player_name: Mapped[str] = mapped_column(String(24), nullable=False)
    score: Mapped[int] = mapped_column(Integer, nullable=False, index=True)
    duration_s: Mapped[float] = mapped_column(Float, nullable=False)
    peak_resistance_pct: Mapped[float] = mapped_column(Float, nullable=False)
    weapons_switched: Mapped[int] = mapped_column(Integer, nullable=False)
    boss_defeated: Mapped[bool] = mapped_column(Boolean, nullable=False)
    mode: Mapped[str] = mapped_column(String(16), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, nullable=False)


class RunCreate(BaseModel):
    """POST /api/runs body (CLAUDE.md §6)."""

    model_config = ConfigDict(extra="forbid")

    player_name: str = Field(min_length=1, max_length=24)
    score: int = Field(ge=0, le=10_000_000)
    duration_s: float = Field(ge=0, le=3600)
    peak_resistance_pct: float = Field(ge=0, le=100)
    weapons_switched: int = Field(ge=0, le=100_000)
    boss_defeated: bool
    mode: RunMode

    @field_validator("player_name")
    @classmethod
    def _clean_name(cls, v: str) -> str:
        # collapse whitespace and drop control characters so names render safely on the leaderboard
        cleaned = " ".join("".join(ch for ch in v if ch.isprintable()).split())
        if not cleaned:
            raise ValueError("player_name must contain visible characters")
        return cleaned


class RunOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    player_name: str
    score: int
    duration_s: float
    peak_resistance_pct: float
    weapons_switched: int
    boss_defeated: bool
    mode: str
    created_at: datetime

    @field_validator("created_at")
    @classmethod
    def _assume_utc(cls, v: datetime) -> datetime:
        # SQLite drops tzinfo on read; every timestamp we store is UTC
        return v if v.tzinfo else v.replace(tzinfo=timezone.utc)


class HealthOut(BaseModel):
    status: Literal["ok"]
    mode: RunMode
    engines: list[str]
