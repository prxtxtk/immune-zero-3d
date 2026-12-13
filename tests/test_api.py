"""Hosted-safe REST + DB tests (Mode A). Run:

    .venv\\Scripts\\python.exe -m pytest tests\\test_api.py -v

Every test gets its own temporary SQLite file; nothing touches backend/immune_zero.db.
"""

from __future__ import annotations

import os
import re
import subprocess
import sys
from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from backend import db
from backend.main import app

REPO_ROOT = Path(__file__).resolve().parent.parent
FORBIDDEN_ML = ("torch", "openvino", "nncf", "onnx", "stable-baselines3", "stable_baselines3")


def run_body(**over: object) -> dict[str, object]:
    body: dict[str, object] = {
        "player_name": "Ronin",
        "score": 1200,
        "duration_s": 142.5,
        "peak_resistance_pct": 64.2,
        "weapons_switched": 9,
        "boss_defeated": True,
        "mode": "hosted",
    }
    body.update(over)
    return body


@pytest.fixture()
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[TestClient]:
    monkeypatch.setenv("BENCHMARKS_CSV", str(tmp_path / "benchmarks.csv"))
    db.configure(f"sqlite:///{(tmp_path / 'test.db').as_posix()}")
    with TestClient(app) as c:  # lifespan -> init_db() on the temp engine
        yield c
    db.engine.dispose()


# ---------------------------------------------------------------- health


@pytest.mark.skipif(os.getenv("LOCAL_INTEL_MODE", "false").lower() == "true", reason="hosted-mode assertion")
def test_health_reports_hosted_mode(client: TestClient) -> None:
    r = client.get("/api/health")
    assert r.status_code == 200
    assert r.json() == {"status": "ok", "mode": "hosted", "engines": []}


# ---------------------------------------------------------------- runs


def test_create_run_roundtrip(client: TestClient) -> None:
    r = client.post("/api/runs", json=run_body())
    assert r.status_code == 201
    data = r.json()
    assert isinstance(data["id"], int)
    for k, v in run_body().items():
        assert data[k] == v
    # timestamps are always explicit UTC, even on SQLite
    assert data["created_at"].endswith(("Z", "+00:00"))


def test_player_name_is_cleaned(client: TestClient) -> None:
    r = client.post("/api/runs", json=run_body(player_name="  T-Cell \t  Ronin\x07  "))
    assert r.status_code == 201
    assert r.json()["player_name"] == "T-Cell Ronin"


@pytest.mark.parametrize(
    "override",
    [
        {"player_name": ""},
        {"player_name": "   "},
        {"player_name": "x" * 25},
        {"score": -1},
        {"duration_s": -0.1},
        {"peak_resistance_pct": 100.5},
        {"weapons_switched": -3},
        {"mode": "cloud"},
        {"boss_defeated": "maybe"},
        {"unexpected": 1},
    ],
)
def test_create_run_rejects_invalid(client: TestClient, override: dict[str, object]) -> None:
    r = client.post("/api/runs", json=run_body(**override))
    assert r.status_code == 422


def test_create_run_requires_all_fields(client: TestClient) -> None:
    body = run_body()
    del body["score"]
    assert client.post("/api/runs", json=body).status_code == 422


# ---------------------------------------------------------------- leaderboard


def test_leaderboard_empty(client: TestClient) -> None:
    r = client.get("/api/leaderboard")
    assert r.status_code == 200
    assert r.json() == []


def test_leaderboard_top15_sorted_by_score_desc(client: TestClient) -> None:
    scores = [500, 9000, 120, 4400, 9000, 30, 7700, 2500, 6100, 800, 50, 3300, 10, 15000, 640, 2, 1, 99999]
    for i, s in enumerate(scores):
        assert client.post("/api/runs", json=run_body(player_name=f"P{i}", score=s)).status_code == 201
    r = client.get("/api/leaderboard")
    assert r.status_code == 200
    rows = r.json()
    assert len(rows) == 15
    got = [row["score"] for row in rows]
    assert got == sorted(scores, reverse=True)[:15]
    # tie on 9000 keeps submission order (earlier run first)
    ties = [row["player_name"] for row in rows if row["score"] == 9000]
    assert ties == ["P1", "P4"]


def test_runs_persist_in_database(client: TestClient) -> None:
    client.post("/api/runs", json=run_body(score=77, mode="local_intel"))
    from backend.models import RunRecord

    with db.SessionLocal() as s:
        recs = s.query(RunRecord).all()
    assert len(recs) == 1
    assert recs[0].score == 77 and recs[0].mode == "local_intel"


# ---------------------------------------------------------------- benchmarks


def test_benchmarks_missing_file_returns_empty_list(client: TestClient) -> None:
    r = client.get("/api/benchmarks")
    assert r.status_code == 200
    assert r.json() == []


def test_benchmarks_parses_csv(client: TestClient) -> None:
    csv_path = Path(os.environ["BENCHMARKS_CSV"])
    csv_path.write_text(
        "engine,batch,mean_ms,p95_ms,speedup\n"
        "pytorch_cpu,64,10.5,12.0,1.0\n"
        "openvino_cpu_int8,64,2.25,2.9,4.67\n",
        encoding="utf-8",
    )
    rows = client.get("/api/benchmarks").json()
    assert rows == [
        {"engine": "pytorch_cpu", "batch": 64, "mean_ms": 10.5, "p95_ms": 12.0, "speedup": 1.0},
        {"engine": "openvino_cpu_int8", "batch": 64, "mean_ms": 2.25, "p95_ms": 2.9, "speedup": 4.67},
    ]


# ---------------------------------------------------------------- CORS


def test_cors_allows_vite_dev_origin(client: TestClient) -> None:
    r = client.options(
        "/api/runs",
        headers={"Origin": "http://localhost:5173", "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type"},
    )
    assert r.status_code == 200
    assert r.headers.get("access-control-allow-origin") == "http://localhost:5173"


def test_cors_blocks_unknown_origin(client: TestClient) -> None:
    r = client.get("/api/health", headers={"Origin": "https://evil.example"})
    assert "access-control-allow-origin" not in r.headers


# ---------------------------------------------------------------- hosted safety (CLAUDE.md §4 rule 1)


def test_hosted_requirements_have_no_ml_libraries() -> None:
    req = (REPO_ROOT / "backend" / "requirements-hosted.txt").read_text(encoding="utf-8")
    pkgs = [re.split(r"[\[=<>~!; ]", ln.strip(), maxsplit=1)[0].lower() for ln in req.splitlines() if ln.strip() and not ln.strip().startswith("#")]
    assert pkgs, "requirements-hosted.txt is empty"
    for p in pkgs:
        assert p not in FORBIDDEN_ML, f"forbidden ML package in hosted requirements: {p}"
    assert len(pkgs) < 10
    for ln in req.splitlines():
        if ln.strip() and not ln.strip().startswith("#"):
            assert "==" in ln, f"unpinned requirement: {ln}"


def test_hosted_import_pulls_in_no_ml_modules() -> None:
    """Import the app in a clean interpreter with LOCAL_INTEL_MODE=false; no ML module may load."""
    code = (
        "import sys, backend.main; "
        "bad=[m for m in ('torch','openvino','nncf','onnx','stable_baselines3') if m in sys.modules]; "
        "print(','.join(bad))"
    )
    env = {**os.environ, "LOCAL_INTEL_MODE": "false"}
    out = subprocess.run([sys.executable, "-c", code], cwd=REPO_ROOT, env=env, capture_output=True, text=True, timeout=60)
    assert out.returncode == 0, out.stderr
    assert out.stdout.strip() == ""


def test_intel_import_is_guarded_in_main() -> None:
    src = (REPO_ROOT / "backend" / "main.py").read_text(encoding="utf-8")
    guard = 'if os.getenv("LOCAL_INTEL_MODE", "false").lower() == "true":'
    assert guard in src
    # every intel_swarm import must sit after (inside) the guard
    first_import = min(i for i in (src.find("from backend import intel_swarm"), src.find("import intel_swarm")) if i >= 0)
    assert first_import > src.find(guard)
