"""Export the trained policy: PyTorch -> dynamic-batch ONNX -> OpenVINO IR FP32 / FP16 / NNCF INT8.

    .venv\\Scripts\\python.exe -m ml.export_openvino

Outputs (gitignored, under ml/models/)
  swarm_policy.onnx           dynamic batch, inputs "grid" (B,3,16,16) + "scalars" (B,8) -> "actions" (B,4)
  ov_fp32/model.xml|bin       FP32 weights (compress_to_fp16=False)
  ov_fp16/model.xml|bin       FP16-compressed weights (for the Intel iGPU)
  ov_int8/model.xml|bin       NNCF post-training INT8, calibrated on 200 real encoded arena batches
  export_report.json          parity + INT8 accuracy numbers (measured, never hard-coded)

API notes (verified against the installed versions, see HANDOFF): torch 2.14 defaults `torch.onnx.export`
to the dynamo exporter (needs onnxscript) so `dynamo=False` is passed; `ov.save_model` compresses to FP16
unless `compress_to_fp16=False`.
"""

from __future__ import annotations

import json
import time
from pathlib import Path

import nncf
import numpy as np
import onnx
import openvino as ov
import torch

from ml.env import SwarmArenaVec
from ml.grid_encoder import encode
from ml.model import SwarmSpatialPolicy

MODELS = Path(__file__).resolve().parent / "models"
PT_PATH = MODELS / "swarm_policy.pt"
ONNX_PATH = MODELS / "swarm_policy.onnx"
IR = {"fp32": MODELS / "ov_fp32" / "model.xml", "fp16": MODELS / "ov_fp16" / "model.xml", "int8": MODELS / "ov_int8" / "model.xml"}
MAX_BATCH = 128
CALIB_BATCHES = 200
EVAL_BATCHES = 50
BATCH = 64
MAE_LIMIT = 0.05


def load_policy() -> SwarmSpatialPolicy:
    ckpt = torch.load(PT_PATH, map_location="cpu", weights_only=True)
    net = SwarmSpatialPolicy()
    net.load_state_dict(ckpt["state_dict"])
    net.eval()
    return net


def real_batches(n_batches: int, seed: int) -> list[dict[str, np.ndarray]]:
    """Encode genuine arena states with the server-side NumPy encoder (2 arenas x 32 agents = 64)."""
    env = SwarmArenaVec(BATCH // 32, 32, "cpu", seed=seed)
    out: list[dict[str, np.ndarray]] = []
    while len(out) < n_batches:
        player, threats, tmask, agents, _ = env.contract()
        grids, scals = [], []
        for e in range(env.E):
            g, s = encode(player[e].numpy(), threats[e][tmask[e]].numpy(), agents[e].numpy())
            grids.append(g)
            scals.append(s)
        out.append({"grid": np.concatenate(grids), "scalars": np.concatenate(scals)})
        # advance a few ticks under the teacher so batches are diverse
        for _ in range(3):
            env.step(env.teacher_actions())
    return out


def export_onnx(net: SwarmSpatialPolicy) -> None:
    dummy = (torch.zeros(2, 3, 16, 16), torch.zeros(2, 8))
    torch.onnx.export(
        net,
        dummy,
        str(ONNX_PATH),
        input_names=["grid", "scalars"],
        output_names=["actions"],
        dynamic_axes={"grid": {0: "batch"}, "scalars": {0: "batch"}, "actions": {0: "batch"}},
        opset_version=17,
        dynamo=False,
    )
    onnx.checker.check_model(onnx.load(str(ONNX_PATH)))


def to_ov_dynamic(path: Path) -> ov.Model:
    model = ov.convert_model(str(path))
    b = ov.Dimension(1, MAX_BATCH)
    model.reshape({"grid": ov.PartialShape([b, 3, 16, 16]), "scalars": ov.PartialShape([b, 8])})
    return model


def run_ov(compiled: ov.CompiledModel, batches: list[dict[str, np.ndarray]]) -> np.ndarray:
    req = compiled.create_infer_request()
    outs = []
    for b in batches:
        res = req.infer({"grid": b["grid"], "scalars": b["scalars"]})
        outs.append(np.array(res[compiled.output(0)]))
    return np.concatenate(outs)


def main() -> None:
    if not PT_PATH.is_file():
        raise SystemExit(f"missing {PT_PATH} — run `python -m ml.train_rl` first")
    report: dict[str, object] = {"openvino": ov.__version__, "nncf": nncf.__version__, "torch": torch.__version__}
    net = load_policy()
    t0 = time.perf_counter()

    export_onnx(net)
    print(f"ONNX  -> {ONNX_PATH} ({ONNX_PATH.stat().st_size / 1024:.0f} KB)")

    fp32 = to_ov_dynamic(ONNX_PATH)
    for k in IR:
        IR[k].parent.mkdir(parents=True, exist_ok=True)
    ov.save_model(fp32, str(IR["fp32"]), compress_to_fp16=False)
    ov.save_model(to_ov_dynamic(ONNX_PATH), str(IR["fp16"]), compress_to_fp16=True)
    print(f"IR FP32 -> {IR['fp32']}\nIR FP16 -> {IR['fp16']}")
    print("input shapes:", {p.get_any_name(): str(p.get_partial_shape()) for p in fp32.inputs})

    print(f"collecting {CALIB_BATCHES} calibration + {EVAL_BATCHES} held-out batches of real encoded arena states ...")
    calib = real_batches(CALIB_BATCHES, seed=11)
    held = real_batches(EVAL_BATCHES, seed=99)

    int8 = nncf.quantize(
        to_ov_dynamic(ONNX_PATH),
        nncf.Dataset(calib, lambda b: {"grid": b["grid"], "scalars": b["scalars"]}),
        subset_size=CALIB_BATCHES,
    )
    ov.save_model(int8, str(IR["int8"]), compress_to_fp16=False)
    print(f"IR INT8 -> {IR['int8']}")

    # ---- accuracy checks on held-out batches (CPU)
    core = ov.Core()
    with torch.no_grad():
        ref = np.concatenate([net(torch.from_numpy(b["grid"]), torch.from_numpy(b["scalars"])).numpy() for b in held])
    outs = {k: run_ov(core.compile_model(str(p), "CPU"), held) for k, p in IR.items()}
    per_batch = lambda a, b: np.abs(a - b).reshape(EVAL_BATCHES, BATCH, 4).mean(axis=(1, 2))  # noqa: E731
    acc = {
        "pytorch_vs_ov_fp32_max_abs": float(np.abs(outs["fp32"] - ref).max()),
        "fp32_vs_fp16_mae": float(np.abs(outs["fp16"] - outs["fp32"]).mean()),
        "fp32_vs_int8_mae_mean": float(np.abs(outs["int8"] - outs["fp32"]).mean()),
        "fp32_vs_int8_mae_max_batch": float(per_batch(outs["int8"], outs["fp32"]).max()),
        "fp32_vs_int8_max_abs": float(np.abs(outs["int8"] - outs["fp32"]).max()),
    }
    acc["int8_mae_ok"] = acc["fp32_vs_int8_mae_mean"] < MAE_LIMIT and acc["fp32_vs_int8_mae_max_batch"] < MAE_LIMIT
    report["accuracy"] = acc
    report["sizes_kb"] = {k: round((p.stat().st_size + p.with_suffix(".bin").stat().st_size) / 1024, 1) for k, p in IR.items()}
    report["sizes_kb"]["onnx"] = round(ONNX_PATH.stat().st_size / 1024, 1)  # type: ignore[index]
    report["seconds"] = round(time.perf_counter() - t0, 1)
    (MODELS / "export_report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")

    print("\naccuracy (held-out real batches):")
    for k, v in acc.items():
        print(f"  {k:30s} {v}")
    print("sizes KB:", report["sizes_kb"])
    if not acc["int8_mae_ok"]:
        raise SystemExit(f"INT8 action MAE exceeds {MAE_LIMIT}")
    print(f"export OK in {report['seconds']}s")


if __name__ == "__main__":
    main()
