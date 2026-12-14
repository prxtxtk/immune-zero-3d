"""Local Intel AI mode: live batched swarm inference over WS /ws/swarm (CLAUDE.md §2 Mode B, §6).

Imported ONLY when LOCAL_INTEL_MODE=true (see the guard in backend/main.py) — it pulls in
OpenVINO, PyTorch and NumPy, which the hosted Render build must never load.

Engines (live-switchable per message via the "engine" field):
  pytorch_cpu          PyTorch FP32 on the CPU (baseline)
  openvino_cpu_fp32    OpenVINO IR FP32 on the CPU
  openvino_cpu_int8    OpenVINO IR INT8 (NNCF) on the CPU — AVX2/VNNI
  openvino_igpu_fp16   OpenVINO IR FP16 on the integrated Intel GPU (picked by DEVICE_TYPE, never the dGPU)
  openvino_npu_or_auto OpenVINO IR INT8 on the Intel NPU when present, else AUTO over the Intel devices
                       only (iGPU + CPU; a non-Intel dGPU that OpenCL exposes as GPU.N is never a candidate).
                       AUTO serves the first ticks on the CPU while the iGPU compiles, then hands over; the
                       dashboard label follows the live EXECUTION_DEVICES.

OpenVINO engines run through `ov.AsyncInferQueue`; large batches are split across parallel infer
requests when that measurably helps (see QUEUE_PLAN). Compiled models are cached on disk (CACHE_DIR)
so the iGPU only pays its kernel-compile cost once.

Telemetry is measured on every tick: infer_ms / encode_ms via time.perf_counter(), cpu_pct via
psutil.cpu_percent(), tick_fps from the real interval between client messages. Nothing is mocked.
"""

from __future__ import annotations

import asyncio
import json
import os
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable

import numpy as np
import openvino as ov
import openvino.properties as props
import openvino.properties.hint as hints
import psutil
import torch
from fastapi import FastAPI, WebSocket, WebSocketDisconnect

from ml.grid_encoder import encode
from ml.model import SwarmSpatialPolicy

REPO_ROOT = Path(__file__).resolve().parent.parent
MODELS_DIR = Path(os.getenv("SWARM_MODELS_DIR", str(REPO_ROOT / "ml" / "models")))
_cache_env = os.getenv("OV_CACHE_DIR", "")
CACHE_DIR = Path(_cache_env) if _cache_env and Path(_cache_env).is_absolute() else MODELS_DIR / (_cache_env or "ov_cache")

ENGINES = ("pytorch_cpu", "openvino_cpu_fp32", "openvino_cpu_int8", "openvino_igpu_fp16", "openvino_npu_or_auto")
DEFAULT_ENGINE = os.getenv("DEFAULT_ENGINE", "openvino_cpu_int8")
MAX_AGENTS = 128  # IR dynamic batch range is [1..128]
MAX_BULLETS = 32

# AsyncInferQueue plan per engine: (parallel infer requests, split batches at/above this size).
# Chosen from measurements on the i5-12500H / UHD iGPU (see HANDOFF Slice 2).
QUEUE_PLAN: dict[str, tuple[int, int]] = {
    "openvino_cpu_fp32": (1, MAX_AGENTS + 1),
    "openvino_cpu_int8": (1, MAX_AGENTS + 1),
    "openvino_igpu_fp16": (1, MAX_AGENTS + 1),
    "openvino_npu_or_auto": (1, MAX_AGENTS + 1),
}

_core: ov.Core | None = None


def core() -> ov.Core:
    global _core
    if _core is None:
        _core = ov.Core()
    return _core


def _igpu() -> tuple[str | None, str]:
    c = core()
    for d in c.available_devices:
        if d.startswith("GPU") and str(c.get_property(d, "DEVICE_TYPE")).endswith("INTEGRATED"):
            return d, _device_name(d)
    return None, "no integrated GPU"


def _npu_or_auto_target() -> str:
    """'NPU' when the Intel NPU is present, else AUTO restricted to Intel devices (iGPU first, CPU)."""
    c = core()
    if "NPU" in c.available_devices:
        return "NPU"
    gpu, _ = _igpu()
    return f"AUTO:{gpu},CPU" if gpu else "AUTO:CPU"


def _device_name(device: str) -> str:
    """FULL_DEVICE_NAME straight from OpenVINO (e.g. 'Intel(R) UHD Graphics (iGPU)')."""
    try:
        return str(core().get_property(device, "FULL_DEVICE_NAME"))
    except Exception:  # noqa: BLE001 — an unknown device string still deserves a readable label
        return device


def _ir(precision: str) -> Path:
    return MODELS_DIR / f"ov_{precision}" / "model.xml"


def _cpu_label() -> str:
    return _device_name("CPU")


def available_engines() -> list[str]:
    """Engines whose model artifacts exist on disk (and whose device is present)."""
    out: list[str] = []
    if (MODELS_DIR / "swarm_policy.pt").is_file():
        out.append("pytorch_cpu")
    if _ir("fp32").is_file():
        out.append("openvino_cpu_fp32")
    if _ir("int8").is_file():
        out.append("openvino_cpu_int8")
    if _ir("fp16").is_file() and _igpu()[0] is not None:
        out.append("openvino_igpu_fp16")
    if _ir("int8").is_file():
        out.append("openvino_npu_or_auto")
    return out


# ------------------------------------------------------------------ engines


@dataclass
class Engine:
    name: str
    label: str
    run: Callable[[np.ndarray, np.ndarray], np.ndarray]
    compile_ms: float = 0.0
    extra: dict[str, Any] = field(default_factory=dict)
    # dynamic label (AUTO: which device is executing right now); None = the fixed label
    live_label: Callable[[], str] | None = None

    @property
    def device(self) -> str:
        return self.live_label() if self.live_label else self.label


def _make_torch() -> Engine:
    t0 = time.perf_counter()
    net = SwarmSpatialPolicy()
    ckpt = torch.load(MODELS_DIR / "swarm_policy.pt", map_location="cpu", weights_only=True)
    net.load_state_dict(ckpt["state_dict"])
    net.eval()

    def run(grid: np.ndarray, scal: np.ndarray) -> np.ndarray:
        with torch.inference_mode():
            return net(torch.from_numpy(grid), torch.from_numpy(scal)).numpy()

    return Engine("pytorch_cpu", f"{_cpu_label()} · PyTorch FP32", run, (time.perf_counter() - t0) * 1000)


def _make_ov(name: str, precision: str, device: str, label: str) -> Engine:
    t0 = time.perf_counter()
    jobs, split_at = QUEUE_PLAN[name]
    cfg: dict[Any, Any] = {hints.performance_mode: hints.PerformanceMode.LATENCY, props.cache_dir: str(CACHE_DIR)}
    compiled = core().compile_model(str(_ir(precision)), device, cfg)
    queue = ov.AsyncInferQueue(compiled, jobs)
    out_port = compiled.output(0)
    result: dict[str, np.ndarray] = {}

    def on_done(request: ov.InferRequest, span: tuple[int, int]) -> None:
        a, b = span
        result["out"][a:b] = request.get_tensor(out_port).data

    queue.set_callback(on_done)

    def run(grid: np.ndarray, scal: np.ndarray) -> np.ndarray:
        n = grid.shape[0]
        result["out"] = np.empty((n, 4), dtype=np.float32)
        chunks = jobs if (jobs > 1 and n >= split_at) else 1
        bounds = np.linspace(0, n, chunks + 1).astype(int)
        for a, b in zip(bounds[:-1], bounds[1:]):
            queue.start_async({"grid": grid[a:b], "scalars": scal[a:b]}, (int(a), int(b)))
        queue.wait_all()
        return result["out"]

    live_label = None
    if device.startswith("AUTO"):
        # AUTO hands over from its CPU warm-up to the target device: report what executes NOW.
        def live_label() -> str:
            try:
                execs = [str(d) for d in compiled.get_property("EXECUTION_DEVICES")]
            except Exception:  # noqa: BLE001
                return label
            names = []
            for d in execs:
                warm = d.startswith("(")
                d = d.strip("()")
                names.append(f"{_device_name(d)} [{d}]" + (" — AUTO warm-up" if warm else ""))
            return f"{' + '.join(names)} · AUTO · OpenVINO {precision.upper()}"

    return Engine(name, label, run, (time.perf_counter() - t0) * 1000, {"jobs": jobs, "target": device}, live_label)


class EngineManager:
    """Lazily builds engines on first use; one inference at a time (engines share CPU/iGPU)."""

    def __init__(self) -> None:
        self._engines: dict[str, Engine] = {}
        self._lock = threading.Lock()

    def get(self, name: str) -> Engine:
        if name not in self._engines:
            if name not in available_engines():
                raise KeyError(name)
            if name == "pytorch_cpu":
                eng = _make_torch()
            elif name == "openvino_cpu_fp32":
                eng = _make_ov(name, "fp32", "CPU", f"{_cpu_label()} · OpenVINO FP32")
            elif name == "openvino_cpu_int8":
                eng = _make_ov(name, "int8", "CPU", f"{_cpu_label()} · OpenVINO INT8")
            elif name == "openvino_npu_or_auto":
                target = _npu_or_auto_target()
                lbl = f"{_device_name('NPU')} [NPU] · OpenVINO INT8" if target == "NPU" else f"{target} · OpenVINO INT8"
                eng = _make_ov(name, "int8", target, lbl)
            else:
                gpu, gname = _igpu()
                assert gpu is not None
                eng = _make_ov(name, "fp16", gpu, f"{gname} [{gpu}] · OpenVINO FP16")
            self._engines[name] = eng
        return self._engines[name]

    def infer(self, name: str, grid: np.ndarray, scal: np.ndarray) -> tuple[np.ndarray, float, Engine]:
        with self._lock:
            eng = self.get(name)
            t0 = time.perf_counter()
            out = eng.run(grid, scal)
            return out, (time.perf_counter() - t0) * 1000, eng


manager = EngineManager()


# ------------------------------------------------------------------ protocol


class ProtocolError(ValueError):
    pass


def _parse(msg: Any) -> tuple[str | None, list[float], np.ndarray, np.ndarray]:
    if not isinstance(msg, dict):
        raise ProtocolError("message must be a JSON object")
    engine = msg.get("engine")
    if engine is not None and not isinstance(engine, str):
        raise ProtocolError("engine must be a string")
    player = msg.get("player")
    if not isinstance(player, list) or len(player) != 5:
        raise ProtocolError("player must be [x, z, vx, vz, active_weapon]")
    try:
        p = [float(v) for v in player]
        bullets = np.asarray(msg.get("bullets") or [], dtype=np.float32).reshape(-1, 4)[:MAX_BULLETS]
        agents = np.asarray(msg.get("agents") or [], dtype=np.float32).reshape(-1, 7)[:MAX_AGENTS]
    except (TypeError, ValueError) as exc:
        raise ProtocolError(f"bad array shape: {exc}") from exc
    if not (np.isfinite(bullets).all() and np.isfinite(agents).all() and np.isfinite(p).all()):
        raise ProtocolError("non-finite values")
    return engine, p, bullets, agents


def process(msg: Any, state: dict[str, Any]) -> dict[str, Any]:
    """One tick: encode -> infer -> actions + measured telemetry. Runs in a worker thread."""
    engine, player, bullets, agents = _parse(msg)
    want = engine or state.get("engine") or DEFAULT_ENGINE
    warning = None
    avail = available_engines()
    if want not in avail:
        warning = f"engine '{want}' unavailable; using '{DEFAULT_ENGINE}'"
        want = DEFAULT_ENGINE if DEFAULT_ENGINE in avail else avail[0]
    state["engine"] = want

    t0 = time.perf_counter()
    grid, scal = encode(player, bullets, agents)
    encode_ms = (time.perf_counter() - t0) * 1000

    n = agents.shape[0]
    if n:
        out, infer_ms, eng = manager.infer(want, grid, scal)
        device = eng.device
    else:
        out, infer_ms, device = np.zeros((0, 4), np.float32), 0.0, manager.get(want).device
    ids = agents[:, 0].astype(np.int64)
    actions = [[int(i), *(round(float(v), 4) for v in row)] for i, row in zip(ids, np.clip(out, -1.0, 1.0))]

    reply: dict[str, Any] = {
        "actions": actions,
        "telemetry": {
            "infer_ms": round(infer_ms, 3),
            "encode_ms": round(encode_ms, 3),
            "batch_size": n,
            "tick_fps": round(state.get("tick_fps", 0.0), 2),
            "cpu_pct": psutil.cpu_percent(interval=None),
            "engine": want,
            "device": device,
        },
    }
    if warning:
        reply["warning"] = warning
    return reply


def mount(app: FastAPI) -> None:
    """Attach WS /ws/swarm. Called from backend.main only in local Intel mode."""
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    psutil.cpu_percent(interval=None)  # prime the CPU sampler

    @app.websocket("/ws/swarm")
    async def ws_swarm(ws: WebSocket) -> None:
        await ws.accept()
        state: dict[str, Any] = {"tick_fps": 0.0}
        last = None
        try:
            while True:
                raw = await ws.receive_text()
                now = time.perf_counter()
                if last is not None:
                    inst = 1.0 / max(1e-6, now - last)
                    state["tick_fps"] = inst if state["tick_fps"] == 0 else state["tick_fps"] * 0.8 + inst * 0.2
                last = now
                try:
                    msg = json.loads(raw)
                    reply = await asyncio.to_thread(process, msg, state)
                except (json.JSONDecodeError, ProtocolError) as exc:
                    reply = {"error": str(exc)}
                await ws.send_text(json.dumps(reply))
        except WebSocketDisconnect:
            return
