"""Benchmark the swarm policy across 4 inference engines at B=64 and B=128.

    .venv\\Scripts\\python.exe -m ml.benchmark

Engines
  pytorch_cpu          PyTorch FP32 on the CPU (baseline)
  openvino_cpu_fp32    OpenVINO IR FP32, CPU plugin
  openvino_cpu_int8    OpenVINO IR INT8 (NNCF PTQ), CPU plugin (AVX2/VNNI)
  openvino_igpu_fp16   OpenVINO IR FP16 on the *integrated* Intel GPU (selected by DEVICE_TYPE,
                       never the NVIDIA dGPU that OpenVINO also lists); skipped with a logged reason if absent

Every number is measured here: latency with time.perf_counter() around synchronous inference on real
encoded arena batches (20 warm-up + 200 timed runs), CPU load with psutil.cpu_percent() over the timed
window, MAE against the PyTorch FP32 outputs on the same batch. Writes docs/benchmarks.csv and prints
a Markdown table.
"""

from __future__ import annotations

import csv
import platform
import time
from pathlib import Path
from typing import Callable

import numpy as np
import openvino as ov
import openvino.properties as props
import openvino.properties.hint as hints
import psutil
import torch

from ml.env import SwarmArenaVec
from ml.grid_encoder import encode
from ml.model import SwarmSpatialPolicy

ROOT = Path(__file__).resolve().parent.parent
MODELS = ROOT / "ml" / "models"
CSV_PATH = ROOT / "docs" / "benchmarks.csv"
CACHE_DIR = MODELS / "ov_cache"
WARMUP = 20
RUNS = 200
BATCHES = (64, 128)

FIELDS = [
    "engine",
    "device",
    "precision",
    "batch",
    "mean_ms",
    "p95_ms",
    "agents_per_sec",
    "speedup_vs_pytorch",
    "cpu_pct",
    "model_size_mb",
    "action_mae_vs_fp32",
]


def real_batch(b: int, seed: int = 5) -> dict[str, np.ndarray]:
    """b agents of genuine arena state, encoded with the server-side NumPy encoder."""
    env = SwarmArenaVec(b // 32, 32, "cpu", seed=seed)
    for _ in range(40):  # let the fight develop (threats, flanking, clustering)
        env.step(env.teacher_actions())
    player, threats, tmask, agents, _ = env.contract()
    g, s = zip(*(encode(player[e].numpy(), threats[e][tmask[e]].numpy(), agents[e].numpy()) for e in range(env.E)))
    return {"grid": np.ascontiguousarray(np.concatenate(g)), "scalars": np.ascontiguousarray(np.concatenate(s))}


def cpu_name() -> str:
    try:
        return ov.Core().get_property("CPU", "FULL_DEVICE_NAME")
    except Exception:  # noqa: BLE001
        return platform.processor()


def igpu_device(core: ov.Core) -> tuple[str | None, str]:
    for d in core.available_devices:
        if not d.startswith("GPU"):
            continue
        if str(core.get_property(d, "DEVICE_TYPE")).endswith("INTEGRATED"):
            return d, core.get_property(d, "FULL_DEVICE_NAME")
    return None, "no integrated GPU visible to OpenVINO"


def size_mb(paths: list[Path]) -> float:
    return sum(p.stat().st_size for p in paths) / 1e6


def time_engine(fn: Callable[[], np.ndarray]) -> tuple[float, float, float]:
    for _ in range(WARMUP):
        fn()
    psutil.cpu_percent(interval=None)  # prime: next call reports load since now
    lat = np.empty(RUNS)
    for i in range(RUNS):
        t0 = time.perf_counter()
        fn()
        lat[i] = time.perf_counter() - t0
    cpu = psutil.cpu_percent(interval=None)
    return float(lat.mean() * 1000), float(np.percentile(lat, 95) * 1000), float(cpu)


def main() -> None:
    pt_path = MODELS / "swarm_policy.pt"
    if not pt_path.is_file():
        raise SystemExit("missing ml/models/swarm_policy.pt — run train_rl + export_openvino first")
    net = SwarmSpatialPolicy()
    net.load_state_dict(torch.load(pt_path, map_location="cpu", weights_only=True)["state_dict"])
    net.eval()

    core = ov.Core()
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    gpu, gpu_name = igpu_device(core)
    cpu = cpu_name()
    print(f"CPU : {cpu}  (torch threads {torch.get_num_threads()})")
    print(f"iGPU: {gpu or 'SKIPPED'} — {gpu_name}")

    def ov_compiled(xml: Path, device: str) -> ov.CompiledModel:
        cfg = {hints.performance_mode: hints.PerformanceMode.LATENCY}
        if device.startswith("GPU"):
            cfg[props.cache_dir] = str(CACHE_DIR)
        return core.compile_model(str(xml), device, cfg)

    ir = {k: MODELS / f"ov_{k}" / "model.xml" for k in ("fp32", "fp16", "int8")}
    engines: list[tuple[str, str, str, Callable[[], Callable[[dict[str, np.ndarray]], np.ndarray]], float]] = []

    def torch_runner() -> Callable[[dict[str, np.ndarray]], np.ndarray]:
        def run(b: dict[str, np.ndarray]) -> np.ndarray:
            with torch.inference_mode():
                return net(torch.from_numpy(b["grid"]), torch.from_numpy(b["scalars"])).numpy()

        return run

    def ov_runner(xml: Path, device: str) -> Callable[[], Callable[[dict[str, np.ndarray]], np.ndarray]]:
        def make() -> Callable[[dict[str, np.ndarray]], np.ndarray]:
            cm = ov_compiled(xml, device)
            req = cm.create_infer_request()
            out = cm.output(0)

            def run(b: dict[str, np.ndarray]) -> np.ndarray:
                return req.infer({"grid": b["grid"], "scalars": b["scalars"]})[out]

            return run

        return make

    engines.append(("pytorch_cpu", cpu, "FP32", torch_runner, size_mb([pt_path])))
    engines.append(("openvino_cpu_fp32", cpu, "FP32", ov_runner(ir["fp32"], "CPU"), size_mb([ir["fp32"], ir["fp32"].with_suffix(".bin")])))
    engines.append(("openvino_cpu_int8", cpu, "INT8", ov_runner(ir["int8"], "CPU"), size_mb([ir["int8"], ir["int8"].with_suffix(".bin")])))
    if gpu:
        engines.append(("openvino_igpu_fp16", f"{gpu_name} [{gpu}]", "FP16", ov_runner(ir["fp16"], gpu), size_mb([ir["fp16"], ir["fp16"].with_suffix(".bin")])))
    else:
        print(f"skipping openvino_igpu_fp16: {gpu_name}")

    rows: list[dict[str, object]] = []
    for b in BATCHES:
        batch = real_batch(b)
        with torch.inference_mode():
            ref = net(torch.from_numpy(batch["grid"]), torch.from_numpy(batch["scalars"])).numpy()
        base_ms = None
        for name, dev, prec, make, mb in engines:
            run = make()
            out = np.asarray(run(batch))
            mean_ms, p95_ms, cpu_pct = time_engine(lambda: run(batch))
            if name == "pytorch_cpu":
                base_ms = mean_ms
            rows.append(
                {
                    "engine": name,
                    "device": dev,
                    "precision": prec,
                    "batch": b,
                    "mean_ms": round(mean_ms, 3),
                    "p95_ms": round(p95_ms, 3),
                    "agents_per_sec": round(b / (mean_ms / 1000)),
                    "speedup_vs_pytorch": round(base_ms / mean_ms, 2) if base_ms else 1.0,
                    "cpu_pct": round(cpu_pct, 1),
                    "model_size_mb": round(mb, 3),
                    "action_mae_vs_fp32": round(float(np.abs(out - ref).mean()), 5),
                }
            )
            print(f"  B={b:3d} {name:20s} mean {mean_ms:7.3f} ms  p95 {p95_ms:7.3f} ms  cpu {cpu_pct:5.1f}%")

    CSV_PATH.parent.mkdir(parents=True, exist_ok=True)
    with CSV_PATH.open("w", newline="", encoding="utf-8") as fh:
        w = csv.DictWriter(fh, fieldnames=FIELDS)
        w.writeheader()
        w.writerows(rows)

    print(f"\nwrote {CSV_PATH}\n")
    print("| Engine | Device | Batch | Mean ms | P95 ms | Agents/sec | Speedup vs PyTorch | CPU % | Model MB | Action MAE vs FP32 |")
    print("|---|---|---:|---:|---:|---:|---:|---:|---:|---:|")
    for r in rows:
        print(
            f"| {r['engine']} | {r['device']} | {r['batch']} | {r['mean_ms']} | {r['p95_ms']} | {r['agents_per_sec']:,} | "
            f"{r['speedup_vs_pytorch']}× | {r['cpu_pct']} | {r['model_size_mb']} | {r['action_mae_vs_fp32']} |"
        )


if __name__ == "__main__":
    main()
