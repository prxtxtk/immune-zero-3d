"""Immune Zero 3D desktop launcher: the whole game + backend + OpenVINO swarm in one process.

Starts FastAPI (local Intel mode) on 127.0.0.1:8000 in a background thread, waits for
/api/health, then opens the game in a borderless app window (Edge or Chrome `--app=`), falling
back to the default browser. Closing the app window stops the server. Fully offline: the built
frontend, the trained policy and all OpenVINO IRs are served from this process.

Run from source:  .venv\\Scripts\\python.exe launcher.py
Packaged:         dist\\ImmuneZero3D.exe   (see build_exe.ps1)
"""

from __future__ import annotations

import os
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
import webbrowser
from pathlib import Path

APP_NAME = "ImmuneZero3D"
HOST = "127.0.0.1"
PREFERRED_PORT = 8000


def data_dir() -> Path:
    """Writable per-user folder for the SQLite leaderboard, OpenVINO compile cache and the app window profile."""
    base = os.getenv("LOCALAPPDATA") or tempfile.gettempdir()
    d = Path(base) / APP_NAME
    d.mkdir(parents=True, exist_ok=True)
    return d


def bundle_root() -> Path:
    """Repo root from source, or the PyInstaller extraction folder when frozen."""
    return Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parent))


def free_port(preferred: int) -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        try:
            s.bind((HOST, preferred))
            return preferred
        except OSError:
            pass
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind((HOST, 0))
        return int(s.getsockname()[1])


def configure_env(data: Path) -> None:
    # MUST happen before backend.main is imported: it reads these at import time.
    os.environ["LOCAL_INTEL_MODE"] = "true"
    # offline + private: always the local SQLite leaderboard, never a cloud DATABASE_URL from the shell
    os.environ["DATABASE_URL"] = f"sqlite:///{(data / 'immune_zero.db').as_posix()}"
    os.environ["OV_CACHE_DIR"] = str(data / "ov_cache")  # persists across launches (iGPU compiles once)
    root = bundle_root()
    os.environ.setdefault("SWARM_MODELS_DIR", str(root / "ml" / "models"))
    os.environ.setdefault("FRONTEND_DIST", str(root / "frontend" / "dist"))
    os.environ.setdefault("BENCHMARKS_CSV", str(root / "docs" / "benchmarks.csv"))


def wait_healthy(url: str, timeout_s: float = 120.0) -> dict | None:
    import json

    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        try:
            with urllib.request.urlopen(f"{url}/api/health", timeout=2) as r:
                if r.status == 200:
                    return json.loads(r.read().decode("utf-8"))
        except OSError:
            pass
        time.sleep(0.25)
    return None


def warm_engines(engines: list[str]) -> None:
    """Load/compile every engine and run one batch BEFORE the window opens, so the first switch to an
    engine mid-fight never stalls on model loading or iGPU kernel compilation."""
    import numpy as np

    from backend import intel_swarm
    from ml.grid_encoder import random_scene

    player, threats, agents = random_scene(np.random.default_rng(0), 64, 5)
    grid, scal = intel_swarm.encode([float(v) for v in player], threats, agents)
    for name in engines:
        t0 = time.perf_counter()
        try:
            for _ in range(3):
                intel_swarm.manager.infer(name, grid, scal)
            print(f"[launcher] warmed {name} in {(time.perf_counter() - t0) * 1000:.0f} ms")
        except Exception as exc:  # noqa: BLE001 — a missing device must not stop the app
            print(f"[launcher] could not warm {name}: {exc}")


def find_app_browser() -> str | None:
    """msedge (ships with Windows 11) first, then Chrome."""
    pf = os.getenv("ProgramFiles", r"C:\Program Files")
    pf86 = os.getenv("ProgramFiles(x86)", r"C:\Program Files (x86)")
    local = os.getenv("LOCALAPPDATA", "")
    candidates = [
        shutil.which("msedge"),
        str(Path(pf86) / "Microsoft" / "Edge" / "Application" / "msedge.exe"),
        str(Path(pf) / "Microsoft" / "Edge" / "Application" / "msedge.exe"),
        shutil.which("chrome"),
        str(Path(pf) / "Google" / "Chrome" / "Application" / "chrome.exe"),
        str(Path(pf86) / "Google" / "Chrome" / "Application" / "chrome.exe"),
        str(Path(local) / "Google" / "Chrome" / "Application" / "chrome.exe") if local else None,
    ]
    for c in candidates:
        if c and Path(c).is_file():
            return c
    return None


def open_window(url: str, data: Path) -> subprocess.Popen[bytes] | None:
    exe = find_app_browser()
    if exe:
        args = [
            exe,
            f"--app={url}",
            # own profile => its own browser process we can wait on (and no clash with the user's tabs)
            f"--user-data-dir={data / 'app-window'}",
            "--window-size=1600,900",
            "--no-first-run",
            "--no-default-browser-check",
            "--autoplay-policy=no-user-gesture-required",
        ]
        # All-Intel by default: WebGL renders on the Intel integrated GPU (Edge/Chrome's default on
        # dual-GPU laptops) next to the OpenVINO CPU/iGPU engines, and the game's adaptive resolution
        # keeps it at 60+ fps. `--dgpu` or IMMUNE_RENDER_GPU=high-performance renders on a discrete GPU
        # instead (no-op on single-GPU machines).
        want_dgpu = "--dgpu" in sys.argv or os.getenv("IMMUNE_RENDER_GPU", "integrated").lower() == "high-performance"
        if want_dgpu:
            args.append("--force_high_performance_gpu")
        print(f"[launcher] render GPU: {'high-performance (discrete) GPU' if want_dgpu else 'Intel integrated GPU (default; --dgpu for a discrete GPU)'}")
        try:
            print(f"[launcher] opening app window: {Path(exe).name} --app={url}")
            return subprocess.Popen(args)
        except OSError as exc:
            print(f"[launcher] could not start {exe}: {exc}")
    print(f"[launcher] no Edge/Chrome found; opening the default browser at {url}")
    webbrowser.open(url)
    return None


def main() -> int:
    data = data_dir()
    configure_env(data)
    port = free_port(PREFERRED_PORT)
    url = f"http://{HOST}:{port}"
    print(f"[launcher] Immune Zero 3D - local Intel mode, data in {data}")
    print("[launcher] loading OpenVINO + PyTorch ...")

    import uvicorn

    from backend.main import app

    server = uvicorn.Server(uvicorn.Config(app, host=HOST, port=port, log_level="warning"))
    thread = threading.Thread(target=server.run, name="uvicorn", daemon=True)
    thread.start()

    health = wait_healthy(url)
    if health is None:
        print(f"[launcher] server did not become healthy at {url}")
        server.should_exit = True
        return 1
    print(f"[launcher] ready at {url} | mode={health.get('mode')} | engines={', '.join(health.get('engines', []))}")
    warm_engines(list(health.get("engines", [])))

    if os.getenv("IMMUNE_NO_WINDOW", "").lower() == "true":  # headless (smoke tests)
        print("[launcher] IMMUNE_NO_WINDOW=true: serving without a window; Ctrl+C to quit")
        proc = None
    else:
        proc = open_window(url, data)

    try:
        if proc is not None:
            started = time.monotonic()
            proc.wait()
            if time.monotonic() - started > 5:
                print("[launcher] app window closed - shutting down")
                return 0
            # the browser handed the window to an already-running instance: keep serving
            print("[launcher] app window is owned by a running browser; close this console to quit")
        else:
            print("[launcher] close this console (or Ctrl+C) to quit")
        while thread.is_alive():
            thread.join(0.5)
    except KeyboardInterrupt:
        pass
    finally:
        server.should_exit = True
        thread.join(5)
    return 0


if __name__ == "__main__":
    sys.exit(main())
