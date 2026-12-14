# Immune Zero 3D

**A Sekiro-style 3D duel game about antimicrobial resistance, with a swarm brain that runs on-device through Intel OpenVINO.**

Built for **Intel "Game for Good 2026" â€” Track 3: Humanity XP** (CMRIT Bengaluru Ã— Intel).

**Play it:** https://immune-zero-3d.vercel.app (hosted mode: in-browser swarm AI). **API:** https://immune-zero-3d-api.onrender.com/api/health, with the leaderboard stored in Neon Postgres. The free Render instance sleeps when idle, so the first leaderboard call can take ~1 min. The OpenVINO engines run only in local Intel mode; see below.

You are a T-Cell Ronin fighting evolving superbugs with three Phage-Blade stances. Every stance you over-use breeds resistance: above 60%, pathogens grow a matching shield that blunts that stance's posture damage by 70%. You win the way clinicians fight real AMR: rotate your "antibiotics", deflect on the beat, and break the MRSA-Omega Colossus before it adapts.

---

## The problem

Bacterial antimicrobial resistance was **directly responsible for an estimated 1.27 million deaths in 2019** (GRAM study, *The Lancet*, 2022). It is driven by the same thing this game punishes: over-using one drug until the bugs adapt to it. Immune Zero 3D turns *antibiotic stewardship* into a combat mechanic you feel in your hands. The end screen gives you a clinical breakdown of your own "prescribing".

## What's in the game

- **Combat:**
  - 3-hit Phage-Katana combos.
  - **Perfect Deflect** with RMB (240 ms window, 280 ms in the Emerald stance) and a hit-stop CLANG.
  - **Mikiri Counter**: dash into a â˜£ thrust.
  - **Jump** over â˜£ sweeps.
  - **Lysis Deathblows** on posture-broken foes.
  - Abilities: Cytokine Shockwave, Phage Whirlwind and Phage Severance.
- **AMR twist:** 3 stances (Cyan Broad-Spectrum, Amber Phage-Breaker, Emerald CRISPR-Tempo), each with its own resistance meter. Over-using one breeds pathogens shielded against it.
- **A 2.5-minute mission:**
  - **Wave 1:** tactical stalkers plus a Horned Elite.
  - **Wave 2:** flankers and spore-shooters, then the **Bio-Ronin Vanguard** mini-boss.
    - *Lightning Step:* blink and slash.
    - *Spore-Kunai Volley:* needles you can deflect straight back.
    - *Piercing Thrust:* Mikiri it to pin the boss.
  - **Wave 3:** the **MRSA-Omega Colossus**, with two Deathblow phases.
    - *Phase 1:* shield plates fly off as its posture breaks; delayed heavy slam.
    - *Phase 2:* accelerating 4-hit flurry, Leaping Shockwave Slam, and a **Chromatic AMR Shield** that re-tunes to your current stance every 15 s.
- **Procedural everything:** zero external models, textures or audio. Three.js geometry, a Web Audio synthesizer, instanced particles and half-res bloom.
- **Intel Dashboard** (Tab): live inference latency, a 60-tick sparkline, live engine switching (PyTorch FP32, OV FP32, OV INT8, OV FP16 iGPU), and a 32 / 64 / 128-agent swarm stress test. All of it is measured, never mocked.

## Architecture

```mermaid
flowchart LR
  subgraph Browser["Browser Â· Vite + TypeScript + Three.js"]
    G[GameEngine<br/>60 FPS loop Â· bloom Â· camera]
    SM[SwarmManager<br/>InstancedMesh swarm Â· 20 Hz AI tick<br/>interpolated to 60 FPS]
    LH[LocalHeuristicSwarmProvider<br/>flocking / dodging fallback]
    WS[IntelWebSocketSwarmProvider<br/>auto-fallback to heuristic]
    D[IntelDashboard Â· EndModal]
    G --> SM
    SM --> LH
    SM --> WS
    G --> D
  end

  subgraph Hosted["Mode A Â· Hosted (Vercel + Render free tier)"]
    API[FastAPI REST<br/>/api/health Â· /api/runs<br/>/api/leaderboard Â· /api/benchmarks]
    PG[(Neon / Supabase Postgres)]
    API --> PG
  end

  subgraph Local["Mode B Â· Local Intel laptop (LOCAL_INTEL_MODE=true, offline-capable)"]
    LAPI[FastAPI REST + WS /ws/swarm]
    ENC[NumPy grid encoder<br/>BÃ—3Ã—16Ã—16 + 8 scalars]
    ENG{{Live engine switch}}
    PT[PyTorch FP32 CPU]
    OV32[OpenVINO FP32 CPU]
    OV8[OpenVINO INT8 CPU Â· NNCF PTQ]
    OV16[OpenVINO FP16 Intel iGPU]
    SQL[(SQLite)]
    LAPI --> ENC --> ENG
    ENG --> PT & OV32 & OV8 & OV16
    LAPI --> SQL
  end

  D -- REST --> API
  D -- REST --> LAPI
  WS -- "JSON @ 20 Hz" --> LAPI
```

- **Mode A (hosted):** the game runs entirely in the browser on the heuristic swarm. The backend only serves REST and the leaderboard. `backend/requirements-hosted.txt` contains **no** `torch` / `openvino` / `nncf` / `onnx`, and `intel_swarm` is imported only inside the `LOCAL_INTEL_MODE` guard (a test enforces both).
- **Mode B (local Intel):** the same frontend connects to `ws://localhost:8000/ws/swarm`. Each 20 Hz tick sends the player, threats and up to 128 agents. The server encodes ego-centric tactical grids, runs a batched **SwarmSpatialPolicy** ConvNet (354,180 params) on the selected engine through `AsyncInferQueue`, and returns per-agent actions plus measured telemetry. If the socket drops, the game falls back to the heuristic and reconnects on its own.

### ML pipeline (`ml/`)
Behaviour cloning from a scripted flanking/dodging teacher, then a batched PPO fine-tune on CUDA (RTX 3050, ~7 min). After that: dynamic-batch ONNX â†’ OpenVINO FP32 / FP16 IR â†’ **NNCF INT8** with 200 real encoded calibration batches. INT8 vs FP32 action MAE: **0.0083 mean, 0.0198 worst batch** (target < 0.05).

## Benchmarks (real, from `docs/benchmarks.csv`)

Measured by `ml/benchmark.py` on the dev laptop (12th Gen Intel Core i5-12500H, Intel UHD Graphics iGPU), 20 warm-up + 200 timed runs per engine. CPU % is system-wide `psutil` over the timed window.

| Engine | Batch | Mean ms | P95 ms | Agents/s | Speedup vs PyTorch | CPU % | Model MB | Action MAE vs FP32 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| PyTorch FP32 (CPU) | 64 | 3.876 | 4.428 | 16,510 | 1.00Ã— | 79.9 | 1.421 | 0 |
| OpenVINO FP32 (CPU) | 64 | 1.951 | 2.879 | 32,811 | 1.99Ã— | 62.0 | 1.436 | 0 |
| **OpenVINO INT8 (CPU)** | 64 | **1.196** | 1.531 | 53,490 | **3.24Ã—** | 20.6 | 0.399 | 0.0051 |
| OpenVINO FP16 (UHD iGPU) | 64 | 1.690 | 2.014 | 37,878 | 2.29Ã— | 15.7 | 0.734 | 0.00056 |
| PyTorch FP32 (CPU) | 128 | 6.209 | 6.947 | 20,617 | 1.00Ã— | 79.1 | 1.421 | 0 |
| OpenVINO FP32 (CPU) | 128 | 3.452 | 4.242 | 37,081 | 1.80Ã— | 52.4 | 1.436 | 0 |
| **OpenVINO INT8 (CPU)** | 128 | **1.919** | 2.878 | 66,705 | **3.24Ã—** | 25.4 | 0.399 | 0.00635 |
| OpenVINO FP16 (UHD iGPU) | 128 | 2.168 | 2.467 | 59,029 | 2.86Ã— | 17.2 | 0.734 | 0.00054 |

**In-game (live, B=64, WebGL rendering on the same laptop):** PyTorch 9.35 ms Â· OV FP32 6.45 ms (1.4Ã—) Â· OV FP16 iGPU 5.32 ms (1.9Ã—) Â· OV INT8 4.18 ms (2.1Ã—). These speedups are lower than the idle bench because the game shares the CPU and iGPU. The dashboard shows these live numbers, not the table.

> This laptop's integrated GPU reports itself as **Intel UHD Graphics** (OpenVINO `GPU.0`), not Iris Xe. The iGPU engine always picks the device whose `DEVICE_TYPE` is integrated, so it never runs on the NVIDIA dGPU (`GPU.1`). The dashboard shows the real `FULL_DEVICE_NAME`.

## Run it on Windows 11

Prerequisites: Python 3.11, Node 20+, Git. A CUDA GPU is only needed to **re-train**; the demo runs on the Intel CPU and iGPU.

```powershell
git clone <this-repo> immune-zero-3d
cd immune-zero-3d
py -3.11 -m venv .venv
```

### Mode A â€” hosted-style (no ML)
```powershell
.venv\Scripts\python.exe -m pip install -r backend\requirements-hosted.txt
$env:LOCAL_INTEL_MODE='false'; .venv\Scripts\python.exe -m uvicorn backend.main:app --port 8000
```
```powershell
npm --prefix frontend ci
npm --prefix frontend run dev
```
Open http://localhost:5173. The game also runs with no backend at all; only the leaderboard goes offline.

### Mode B â€” local Intel AI (OpenVINO swarm, fully offline)
```powershell
.venv\Scripts\python.exe -m pip install -r backend\requirements-local.txt
.venv\Scripts\python.exe ml\check_intel_env.py
```
Model weights are not committed. Generate them once (about 8 min):
```powershell
.venv\Scripts\python.exe -m ml.train_rl
.venv\Scripts\python.exe -m ml.export_openvino
.venv\Scripts\python.exe -m ml.benchmark
```
Then start the Intel backend and the frontend:
```powershell
$env:LOCAL_INTEL_MODE='true'; .venv\Scripts\python.exe -m uvicorn backend.main:app --port 8000
```
```powershell
npm --prefix frontend run dev
```
The HUD switches to **LOCAL INTEL MODE Â· LIVE**. Press **Tab** for the dashboard, **B** to cycle engines, and **N** to cycle the 32/64/128 stress test.

### Desktop app â€” one offline `.exe` (game + backend + all 5 engines)
```powershell
powershell -ExecutionPolicy Bypass -File build_exe.ps1
```
Builds `frontend\dist`, creates `.venv-pkg` with pinned packages and **CPU-only PyTorch** (no CUDA DLLs), then runs PyInstaller `--onefile`. Output: `dist\ImmuneZero3D.exe` (about 248 MB). It needs the trained models in `ml\models` at build time; they are bundled inside.

Double-click the exe and it does the rest:
- starts FastAPI in local Intel mode on `127.0.0.1:8000` (or a free port);
- serves the game from the same process, with no network needed;
- opens a borderless Edge or Chrome `--app` window.

Closing the window stops everything. By default everything runs on Intel: WebGL renders on the Intel integrated GPU, next to the OpenVINO CPU and iGPU engines, and the dashboard shows the render GPU. The game steps its render resolution down (100/85/72/60%) when a weak iGPU can't hold about 60 fps. Start it with `ImmuneZero3D.exe --dgpu` to render on a discrete GPU instead. All 5 engines are warmed up before the window opens, so switching engines never stalls. The leaderboard (SQLite) and the OpenVINO compile cache live in `%LOCALAPPDATA%\ImmuneZero3D`.

Engines: PyTorch FP32, OV FP32 CPU, OV INT8 CPU, OV FP16 iGPU, and **OV INT8 NPU / AUTO**. That last one uses the Intel NPU when present; otherwise it uses `AUTO` restricted to the Intel iGPU and CPU, so a discrete NVIDIA GPU is never picked.

### Tests
```powershell
$env:LOCAL_INTEL_MODE='false'; .venv\Scripts\python.exe -m pytest tests\test_api.py -v
```
```powershell
$env:LOCAL_INTEL_MODE='true'; .venv\Scripts\python.exe -m pytest tests\test_ws_swarm.py -v
```

## Deploy (Mode A)

- **Backend â†’ Render:** `render.yaml` is a Blueprint for the free web service (`pip install -r backend/requirements-hosted.txt`, `uvicorn backend.main:app --host 0.0.0.0 --port $PORT`, health check `/api/health`). Set `DATABASE_URL` to a Neon or Supabase Postgres URL; without it the free tier's SQLite is wiped on every deploy. Set `CORS_ORIGINS` to your Vercel URL.
- **Frontend â†’ Vercel:** import the repo with **Root Directory = `frontend`**; `frontend/vercel.json` handles the build. Set `VITE_API_BASE=https://<your-render-service>.onrender.com`.

## Controls

| Input | Action |
|---|---|
| Mouse / WASD | Look / move (click the canvas to capture the mouse, Esc releases it) |
| LMB | Slash combo Â· Deathblow on a broken foe Â· plunge slam mid-air |
| RMB | Guard; tap on impact to **Deflect** |
| Shift | Dash (i-frames); into a â˜£ thrust = **Mikiri** |
| Space | Jump (clears â˜£ sweeps and shockwaves) |
| 1 / 2 / 3 Â· Q / E Â· Wheel | Switch stance |
| F / MMB | Lock-on |
| R Â· C Â· X | Shockwave Â· Whirlwind Â· Phage Severance |
| G | Cytokine Flask heal (+35 HP, 2 charges, each refills in 20 s) |
| Tab Â· B Â· N Â· M | Intel Dashboard Â· cycle engine Â· cycle stress test Â· mute |

## Honest notes

- **AI-assisted development:** this project was built by a solo developer working with **Claude Code** (Anthropic) as a pair programmer: code generation, refactors, test writing, and browser-driven QA of the game. Design decisions, hardware runs and the final review are the developer's. Every benchmark and latency number in this repo and in the dashboard is measured on real hardware (`time.perf_counter`, `psutil`); none are mocked or hand-entered.
- **The trained policy roughly matches its scripted teacher; it doesn't beat it.** Fixed-seed eval reward is âˆ’0.0018 for PPO vs +0.0006 for the teacher. PPO charges less suicidally but takes slightly more hits. The point of the Intel showcase is running a real batched ConvNet policy for 32â€“128 agents at 20 Hz on-device, not superhuman AI.
- **Not yet verified:** a full hands-on balance pass on the bosses (see `docs/GAMER_CRITIQUE.md`), and FPS on an Iris Xe-only machine.

## Licenses

Third-party components (all used unmodified, via package managers):

| Component | License |
|---|---|
| three.js, Vite, Tailwind CSS | MIT |
| TypeScript | Apache-2.0 |
| FastAPI, Pydantic, SQLAlchemy, Gymnasium | MIT |
| Uvicorn, websockets, NumPy, psutil, PyTorch | BSD-3-Clause |
| OpenVINO, NNCF, ONNX | Apache-2.0 |
| psycopg 3 | LGPL-3.0 (dynamically linked library) |
| pytest, HTTPX | MIT / BSD-3-Clause |

No third-party art, models or audio are included: all geometry, shaders and sounds are generated procedurally in code.

Immune Zero 3D itself is released under the **MIT License**; see [`LICENSE`](LICENSE).
