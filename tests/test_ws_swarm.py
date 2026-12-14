"""Local Intel mode WebSocket tests — all 5 engines at B=64. Run:

    $env:LOCAL_INTEL_MODE='true'; .venv\\Scripts\\python.exe -m pytest tests\\test_ws_swarm.py -v

Skipped automatically unless LOCAL_INTEL_MODE=true and the trained artifacts exist (ml/models/,
produced by ml.train_rl + ml.export_openvino).
"""

from __future__ import annotations

import os
from collections.abc import Iterator
from pathlib import Path

import numpy as np
import pytest

if os.getenv("LOCAL_INTEL_MODE", "false").lower() != "true":
    pytest.skip("local Intel mode tests need LOCAL_INTEL_MODE=true", allow_module_level=True)

REPO_ROOT = Path(__file__).resolve().parent.parent
MODELS = REPO_ROOT / "ml" / "models"
if not (MODELS / "swarm_policy.pt").is_file() or not (MODELS / "ov_int8" / "model.xml").is_file():
    pytest.skip("trained/exported models missing — run ml.train_rl and ml.export_openvino", allow_module_level=True)

from fastapi.testclient import TestClient  # noqa: E402

from backend import db  # noqa: E402
from backend.main import app  # noqa: E402
from ml.grid_encoder import random_scene  # noqa: E402

ENGINES = ["pytorch_cpu", "openvino_cpu_fp32", "openvino_cpu_int8", "openvino_igpu_fp16", "openvino_npu_or_auto"]
TELEMETRY_KEYS = {"infer_ms", "encode_ms", "batch_size", "tick_fps", "cpu_pct", "engine", "device"}


def scene(n: int, seed: int = 7, threats: int = 5) -> dict[str, object]:
    player, th, agents = random_scene(np.random.default_rng(seed), n, threats)
    agents[:, 0] = np.arange(1000, 1000 + n)  # distinctive ids so the mapping is checkable
    return {"player": [float(v) for v in player], "bullets": th.tolist(), "agents": agents.tolist()}


@pytest.fixture(scope="module")
def client(tmp_path_factory: pytest.TempPathFactory) -> Iterator[TestClient]:
    db.configure(f"sqlite:///{(tmp_path_factory.mktemp('ws') / 'ws.db').as_posix()}")
    with TestClient(app) as c:
        yield c
    db.engine.dispose()


def test_health_lists_all_engines(client: TestClient) -> None:
    body = client.get("/api/health").json()
    assert body["status"] == "ok"
    assert body["mode"] == "local_intel"
    assert body["engines"] == ENGINES


@pytest.mark.parametrize("engine", ENGINES)
def test_engine_b64_contract(client: TestClient, engine: str) -> None:
    msg = {"engine": engine, **scene(64)}
    with client.websocket_connect("/ws/swarm") as ws:
        for _ in range(3):  # first tick may include compile time; check steady state too
            ws.send_json(msg)
            reply = ws.receive_json()
    assert "error" not in reply and "warning" not in reply
    acts = reply["actions"]
    assert len(acts) == 64
    assert [a[0] for a in acts] == list(range(1000, 1064))
    arr = np.array([a[1:] for a in acts])
    assert arr.shape == (64, 4)
    assert np.all(arr >= -1) and np.all(arr <= 1)
    tel = reply["telemetry"]
    assert set(tel) == TELEMETRY_KEYS
    assert tel["engine"] == engine and tel["batch_size"] == 64
    assert tel["infer_ms"] > 0 and tel["encode_ms"] > 0
    assert 0 <= tel["cpu_pct"] <= 100
    assert tel["tick_fps"] > 0
    if engine == "openvino_igpu_fp16":
        assert "GPU" in tel["device"] and "NVIDIA" not in tel["device"]
    if engine == "openvino_npu_or_auto":
        # NPU when present, else AUTO over Intel devices only — the dGPU is never a candidate
        assert ("NPU" in tel["device"] or "AUTO" in tel["device"]) and "NVIDIA" not in tel["device"]


def test_npu_or_auto_hands_over_to_an_intel_device(client: TestClient) -> None:
    """AUTO starts on its CPU stand-in, then reports the Intel device actually executing."""
    import time

    msg = {"engine": "openvino_npu_or_auto", **scene(64)}
    devices = []
    with client.websocket_connect("/ws/swarm") as ws:
        for _ in range(40):
            ws.send_json(msg)
            devices.append(ws.receive_json()["telemetry"]["device"])
            time.sleep(0.05)
    final = devices[-1]
    assert "NVIDIA" not in final and "warm-up" not in final, final
    assert "Intel" in final or "NPU" in final or "UHD" in final or "Iris" in final, final


def test_engines_agree_with_pytorch(client: TestClient) -> None:
    msg = scene(64, seed=21)
    outs = {}
    with client.websocket_connect("/ws/swarm") as ws:
        for eng in ENGINES:
            ws.send_json({"engine": eng, **msg})
            outs[eng] = np.array([a[1:] for a in ws.receive_json()["actions"]])
    for eng in ENGINES[1:]:
        mae = float(np.abs(outs[eng] - outs["pytorch_cpu"]).mean())
        assert mae < 0.05, f"{eng} action MAE vs PyTorch = {mae:.4f}"


def test_live_engine_switching_on_one_connection(client: TestClient) -> None:
    msg = scene(32)
    with client.websocket_connect("/ws/swarm") as ws:
        seen = []
        order = ["openvino_cpu_int8", "pytorch_cpu", "openvino_igpu_fp16", "openvino_npu_or_auto", "openvino_cpu_fp32"]
        for eng in order:
            ws.send_json({"engine": eng, **msg})
            seen.append(ws.receive_json()["telemetry"]["engine"])
        # omitting "engine" keeps the last selection
        ws.send_json(msg)
        seen.append(ws.receive_json()["telemetry"]["engine"])
    assert seen == [*order, "openvino_cpu_fp32"]


def test_max_batch_128_and_truncation(client: TestClient) -> None:
    with client.websocket_connect("/ws/swarm") as ws:
        ws.send_json({"engine": "openvino_cpu_int8", **scene(128)})
        assert len(ws.receive_json()["actions"]) == 128
        ws.send_json({"engine": "openvino_cpu_int8", **scene(140)})
        r = ws.receive_json()
        assert len(r["actions"]) == 128 and r["telemetry"]["batch_size"] == 128


def test_empty_agents(client: TestClient) -> None:
    with client.websocket_connect("/ws/swarm") as ws:
        ws.send_json({"engine": "openvino_cpu_int8", "player": [0, 0, 0, 0, 0], "bullets": [], "agents": []})
        r = ws.receive_json()
    assert r["actions"] == [] and r["telemetry"]["batch_size"] == 0


def test_unknown_engine_falls_back_with_warning(client: TestClient) -> None:
    with client.websocket_connect("/ws/swarm") as ws:
        ws.send_json({"engine": "quantum_tpu", **scene(8)})
        r = ws.receive_json()
    assert "warning" in r and r["telemetry"]["engine"] == "openvino_cpu_int8"
    assert len(r["actions"]) == 8


def test_malformed_messages_keep_connection_alive(client: TestClient) -> None:
    with client.websocket_connect("/ws/swarm") as ws:
        ws.send_text("{not json")
        assert "error" in ws.receive_json()
        ws.send_json({"player": [1, 2], "agents": []})
        assert "error" in ws.receive_json()
        ws.send_json({"player": [0, 0, 0, 0, 0], "agents": [[1, 2, 3]]})
        assert "error" in ws.receive_json()
        ws.send_json({"engine": "openvino_cpu_int8", **scene(4)})
        assert len(ws.receive_json()["actions"]) == 4
