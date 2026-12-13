"""Slice 0 hardware/software check for Immune Zero 3D.

Prints Python, PyTorch/CUDA, OpenVINO devices, NNCF and CPU info.
Exit code 0 when the required pieces (PyTorch, OpenVINO with CPU device, NNCF)
are present; GPU (Iris Xe) and CUDA are reported but treated as optional so the
script stays usable on other machines.

Run:  .venv\\Scripts\\python.exe ml\\check_intel_env.py
"""

from __future__ import annotations

import os
import platform
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent


def section(title: str) -> None:
    print(f"\n=== {title} ===")


def check_python() -> None:
    section("Python")
    print(f"Version     : {sys.version.split()[0]}")
    print(f"Executable  : {Path(sys.executable)}")
    print(f"Platform    : {platform.platform()}")
    in_venv = sys.prefix != getattr(sys, "base_prefix", sys.prefix)
    print(f"In venv     : {in_venv}")
    print(f"Repo root   : {REPO_ROOT}")


def check_cpu() -> None:
    section("CPU")
    print(f"Processor   : {platform.processor() or 'unknown'}")
    print(f"Logical CPUs: {os.cpu_count()}")
    try:
        import psutil

        print(f"Physical    : {psutil.cpu_count(logical=False)}")
        print(f"RAM total   : {psutil.virtual_memory().total / 2**30:.1f} GiB")
        print(f"CPU % (0.5s): {psutil.cpu_percent(interval=0.5):.1f}")
    except ImportError:
        print("psutil      : NOT INSTALLED")


def check_torch() -> bool:
    section("PyTorch / CUDA")
    try:
        import torch
    except ImportError:
        print("torch       : NOT INSTALLED")
        return False
    print(f"torch       : {torch.__version__}")
    print(f"CPU threads : {torch.get_num_threads()}")
    cuda = torch.cuda.is_available()
    print(f"CUDA avail  : {cuda}")
    if cuda:
        print(f"CUDA build  : {torch.version.cuda}")
        for i in range(torch.cuda.device_count()):
            props = torch.cuda.get_device_properties(i)
            print(f"  cuda:{i}    : {props.name} ({props.total_memory / 2**30:.1f} GiB)")
        # Tiny real op to prove the device works, not just that it is listed.
        x = torch.randn(256, 256, device="cuda")
        y = (x @ x).sum().item()
        print(f"CUDA matmul : OK (checksum {y:.2f})")
    else:
        print("CUDA        : not available (training will fall back to CPU)")
    return True


def check_openvino() -> tuple[bool, bool]:
    section("OpenVINO")
    try:
        import openvino as ov
    except ImportError:
        print("openvino    : NOT INSTALLED")
        return False, False
    print(f"openvino    : {ov.__version__}")
    core = ov.Core()
    devices = core.available_devices
    print(f"Devices     : {devices}")
    for dev in devices:
        try:
            name = core.get_property(dev, "FULL_DEVICE_NAME")
        except Exception as exc:  # property may be unsupported on some plugins
            name = f"<FULL_DEVICE_NAME unavailable: {exc}>"
        print(f"  {dev:<10}: {name}")
        try:
            caps = core.get_property(dev, "OPTIMIZATION_CAPABILITIES")
            print(f"  {'':<10}  capabilities: {list(caps)}")
        except Exception:
            pass
    has_cpu = "CPU" in devices
    has_gpu = any(d.startswith("GPU") for d in devices)
    if not has_gpu:
        print("GPU (iGPU)  : not visible to OpenVINO (check Intel graphics driver)")
    return has_cpu, has_gpu


def check_nncf() -> bool:
    section("NNCF")
    try:
        import nncf
    except ImportError:
        print("nncf        : NOT INSTALLED")
        return False
    print(f"nncf        : {nncf.__version__}")
    return True


def main() -> int:
    print("Immune Zero 3D — Intel environment check")
    check_python()
    check_cpu()
    torch_ok = check_torch()
    ov_cpu, ov_gpu = check_openvino()
    nncf_ok = check_nncf()

    section("Summary")
    status = {
        "PyTorch": torch_ok,
        "OpenVINO CPU": ov_cpu,
        "OpenVINO GPU (iGPU)": ov_gpu,
        "NNCF": nncf_ok,
    }
    try:
        import torch

        status["CUDA (training)"] = torch.cuda.is_available()
    except ImportError:
        status["CUDA (training)"] = False
    for key, ok in status.items():
        print(f"  [{'OK' if ok else '--'}] {key}")

    required_ok = torch_ok and ov_cpu and nncf_ok
    print("\nRESULT:", "PASS" if required_ok else "FAIL (missing required component)")
    return 0 if required_ok else 1


if __name__ == "__main__":
    sys.exit(main())
