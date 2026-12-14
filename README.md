# Immune Zero 3D

**A Sekiro-style 3D duel game about antimicrobial resistance, with a swarm brain that runs on-device through Intel OpenVINO.**

Built for **Intel "Game for Good 2026" — Track 3: Humanity XP** (CMRIT Bengaluru × Intel).

You are a T-Cell Ronin fighting evolving superbugs with three Phage-Blade stances. Every stance you over-use breeds resistance: above 60%, pathogens grow a matching shield that blunts that stance's posture damage by 70%. You win the way clinicians fight real AMR: rotate your "antibiotics", deflect on the beat, and break the MRSA-Omega Colossus before it adapts.

## Quick start

| Want to… | Do this |
|---|---|
| **Play the full Intel version (recommended)** | Download `ImmuneZero3D.exe` (Windows 10/11, ~248 MB, offline) and double-click it. The game, backend and all 5 inference engines run on your PC: the swarm AI through OpenVINO on the Intel CPU and iGPU, the graphics on the Intel iGPU. See [Desktop app](#desktop-app--one-offline-exe-game--backend--all-5-engines). |
| **Play in a browser, nothing to install** | https://immune-zero-3d.vercel.app (hosted mode: in-browser heuristic swarm; the OpenVINO engines need the exe or local mode) |
| **Check the API** | https://immune-zero-3d-api.onrender.com/api/health (leaderboard stored in Neon Postgres; the free Render instance sleeps when idle, so the first call can take about a minute) |
| **Build from source** | [Run it on Windows 11](#run-it-on-windows-11) |

In game: **Tab** opens the Intel dashboard, **B** switches the inference engine mid-fight, **N** runs the 32/64/128-agent stress test.

---

## The problem

Bacterial antimicrobial resistance (AMR) was **directly responsible for an estimated 1.27 million deaths in 2019, and associated with 4.95 million** ([GRAM study, *The Lancet*, 2022](https://pubmed.ncbi.nlm.nih.gov/35065702/)). The WHO counts AMR among the [top global public health threats](https://www.who.int/news-room/fact-sheets/detail/antimicrobial-resistance), and a [2024 GRAM forecast in *The Lancet*](https://www.healthdata.org/node/12106) projects **more than 39 million deaths directly caused by AMR between 2025 and 2050** if nothing changes.

AMR is driven by the same thing this game punishes: over-using one drug until the bugs adapt to it. Immune Zero 3D turns *antibiotic stewardship* into a combat mechanic you feel in your hands, and the end screen gives you a clinical breakdown of your own "prescribing".

## Why it matters: AMR in the game

Every core mechanic maps to a real piece of how resistance emerges and how clinicians slow it:

| In the game | In real medicine |
|---|---|
| Three Phage-Blade **stances** (Cyan Broad-Spectrum, Amber Phage-Breaker, Emerald CRISPR-Tempo) | Different **antibiotic classes**, or treatment approaches (broad-spectrum drugs, phage therapy, CRISPR-based antimicrobials) |
| Each hit with a stance raises its **resistance meter** (+2.8% per hit) | **Selection pressure:** every exposure to a drug favours the bacteria that survive it |
| Stances you aren't using **decay** (−3.5% per second) | Resistance often fades when a drug is withdrawn, because resistant strains carry a fitness cost |
| Above **60%**, pathogens grow a matching glowing shield and that stance does only **30%** of its posture damage (**"RESISTED"**) | A **resistant strain takes over** and the drug stops working |
| **Rotating stances** keeps every meter low and posture pressure high | **Antibiotic cycling and combination therapy**: not leaning on a single drug |
| Mutations switch on from Wave 2 | Resistance appears after the first rounds of treatment, not before |
| The **MRSA-Omega Colossus** boss | **MRSA** (methicillin-resistant *Staphylococcus aureus*). *S. aureus* is one of the six pathogens behind most AMR deaths |
| The boss's **Chromatic AMR Shield** re-tunes to your most-used stance every 15 s | Bacteria **adapt to whatever you use most** |

**The end screen is a clinical review of your run.** It charts each stance's share of hits and peak resistance, then gives a verdict:
- **A stance crossed 60%:** over-use selected for resistant pathogens, "the same pressure that turned methicillin-sensitive staph into MRSA".
- **Fewer than 15 hits:** too short to judge, "like a course of antibiotics stopped on day one".
- **One stance carried over 60% of your hits:** leaning on one "drug" is how resistance starts.
- **Only praised when earned:** at least 15 hits, at least 3 stance switches, and no stance over 60% gets "That is antimicrobial stewardship."

Below the verdict it shows the real 2019 death toll and the takeaway: *use the right drug, only when needed, and finish the course.*

**Why a game:** a statistic about resistance is easy to read past. Here you feel it happen: your favourite move stops working in front of you, and the only way through is to play like a good prescriber. The message is taught by the mechanics themselves, not by a text box.

## What's in the game

- **Combat:**
  - 3-hit Phage-Katana combos; hold LMB and release for an **Iai Flash** dash-cut.
  - **Perfect Deflect** with RMB (300 ms window, 340 ms in the Emerald stance) and a hit-stop CLANG. The next slash after a deflect is a heavy **Riposte**.
  - **Mikiri Counter**: dash into a ☣ thrust.
  - **Jump** over ☣ sweeps.
  - **Lysis Deathblows** on posture-broken foes.
  - Abilities: Cytokine Shockwave (R), Phage Whirlwind (C), a per-stance **ultimate** (X: Thousand-Cut Lysis, Sundering Sun, Verdant Tempest) and the **Cytokine Flask** heal (G: 2 charges that refill over time).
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
    - …and a hidden third phase for players who get that far.
- **Procedural everything:** zero external models, textures or audio. Three.js geometry, a Web Audio synthesizer, instanced particles and half-res bloom.
- **Intel Dashboard** (Tab):
  - Live inference latency and a 60-tick sparkline.
  - Live engine switching between PyTorch FP32, OV FP32 CPU, OV INT8 CPU, OV FP16 iGPU and OV INT8 NPU / AUTO.
  - A 32 / 64 / 128-agent swarm stress test.
  - The device that runs inference, plus the GPU that renders the game.

  All of it is measured, never mocked.

## Architecture

```mermaid
flowchart LR
  subgraph Browser["Browser · Vite + TypeScript + Three.js"]
    G[GameEngine<br/>60 FPS loop · bloom · camera]
    SM[SwarmManager<br/>InstancedMesh swarm · 20 Hz AI tick<br/>interpolated to 60 FPS]
    LH[LocalHeuristicSwarmProvider<br/>flocking / dodging fallback]
    WS[IntelWebSocketSwarmProvider<br/>auto-fallback to heuristic]
    D[IntelDashboard · EndModal]
    G --> SM
    SM --> LH
    SM --> WS
    G --> D
  end

  subgraph Hosted["Mode A · Hosted (Vercel + Render free tier)"]
    API[FastAPI REST<br/>/api/health · /api/runs<br/>/api/leaderboard · /api/benchmarks]
    PG[(Neon / Supabase Postgres)]
    API --> PG
  end

  subgraph Local["Mode B · Local Intel laptop (LOCAL_INTEL_MODE=true, offline-capable)"]
    LAPI[FastAPI REST + WS /ws/swarm]
    ENC[NumPy grid encoder<br/>B×3×16×16 + 8 scalars]
    ENG{{Live engine switch}}
    PT[PyTorch FP32 CPU]
    OV32[OpenVINO FP32 CPU]
    OV8[OpenVINO INT8 CPU · NNCF PTQ]
    OV16[OpenVINO FP16 Intel iGPU]
    OVA[OpenVINO INT8 NPU / AUTO<br/>Intel iGPU + CPU only]
    SQL[(SQLite)]
    LAPI --> ENC --> ENG
    ENG --> PT & OV32 & OV8 & OV16 & OVA
    LAPI --> SQL
  end

  subgraph Exe["Desktop · ImmuneZero3D.exe (PyInstaller, offline)"]
    L[launcher.py<br/>uvicorn thread · engine warm-up<br/>Edge/Chrome --app window]
  end
  L -- "runs Mode B + serves the built frontend" --> LAPI

  D -- REST --> API
  D -- REST --> LAPI
  WS -- "JSON @ 20 Hz" --> LAPI
```

- **Mode A (hosted):** the game runs entirely in the browser on the heuristic swarm. The backend only serves REST and the leaderboard. `backend/requirements-hosted.txt` contains **no** `torch` / `openvino` / `nncf` / `onnx`, and `intel_swarm` is imported only inside the `LOCAL_INTEL_MODE` guard (a test enforces both).
- **Desktop exe:** one process runs Mode B and also serves the built frontend from FastAPI, so the game, API, WebSocket and models all come from `127.0.0.1`.
- **Mode B (local Intel):** the same frontend connects to `ws://localhost:8000/ws/swarm`. Each 20 Hz tick sends the player, threats and up to 128 agents. The server encodes ego-centric tactical grids, runs a batched **SwarmSpatialPolicy** ConvNet (354,180 params) on the selected engine through `AsyncInferQueue`, and returns per-agent actions plus measured telemetry. If the socket drops, the game falls back to the heuristic and reconnects on its own.

### ML pipeline (`ml/`)
Behaviour cloning from a scripted flanking/dodging teacher, then a batched PPO fine-tune on CUDA (RTX 3050, ~7 min). After that: dynamic-batch ONNX → OpenVINO FP32 / FP16 IR → **NNCF INT8** with 200 real encoded calibration batches. INT8 vs FP32 action MAE: **0.0083 mean, 0.0198 worst batch** (target < 0.05).

## Intel OpenVINO implementation

Everything below runs on the Intel CPU and integrated GPU of the dev laptop (Core i5-12500H + Intel UHD Graphics). Versions: OpenVINO 2026.5.1, NNCF 3.5.0.

| Piece | What it does | Where |
|---|---|---|
| **Model** | `SwarmSpatialPolicy`: a 354,180-parameter ConvNet. It reads a 3×16×16 ego-centric tactical grid plus 8 scalars per agent and outputs 4 actions. One batched call drives the whole swarm (1–128 agents). | `ml/model.py`, `ml/grid_encoder.py` |
| **Export** | Dynamic-batch ONNX (batch 1..128) → OpenVINO IR in FP32 and FP16. | `ml/export_openvino.py` |
| **INT8 quantization** | `nncf.quantize()` post-training quantization, calibrated on 200 batches of real encoded arena scenes. Action error vs FP32: 0.0083 mean, 0.0198 worst batch (target < 0.05); the IR is 3.6× smaller (0.40 vs 1.44 MB). | `ml/export_openvino.py` |
| **CPU INT8 execution** | OpenVINO's runtime graph shows the INT8 convolutions running in AVX2 INT8 kernels (`brgconv_avx2_I8`, u8 activations). The fully-connected layers also run in INT8. | inspected via `get_runtime_model()` |
| **iGPU FP16 execution** | The FP16 IR runs every layer in FP16 on the Intel iGPU. The device is chosen by `DEVICE_TYPE == integrated`, so a discrete NVIDIA card that OpenCL exposes as `GPU.1` is never used. | `backend/intel_swarm.py` |
| **NPU / AUTO** | Runs the INT8 IR on `NPU` when present. Otherwise it uses `AUTO:<Intel iGPU>,CPU`: AUTO serves the first ticks on the CPU while the iGPU compiles, then hands over. The dashboard label follows the live `EXECUTION_DEVICES`, from "AUTO warm-up" on the CPU to "Intel(R) UHD Graphics [GPU.0]". | `backend/intel_swarm.py` |
| **Runtime setup** | Every OpenVINO engine is compiled with the `LATENCY` performance hint and run through `ov.AsyncInferQueue`. Compiled models are kept in an on-disk model cache, so the expensive iGPU kernel compile happens only on the first launch; with a warm cache the iGPU engine is ready in about 0.85 s. | `backend/intel_swarm.py` |
| **Live engine switching** | The game picks the engine per WebSocket message, so the 5 engines can be swapped mid-fight with no reconnect. The desktop exe warms all of them up before the window opens: about 1.5 s total, of which 0.85 s is the iGPU FP16 compile on a warm cache. | `backend/intel_swarm.py`, `launcher.py` |
| **Honest telemetry** | Every tick reports `infer_ms` and `encode_ms` from `time.perf_counter()`, `cpu_pct` from `psutil`, and the real `FULL_DEVICE_NAME`. The dashboard plots these live; nothing is mocked. | `backend/intel_swarm.py`, `frontend/src/ui/IntelDashboard.ts` |
| **Hardware check** | Prints the Python, PyTorch/CUDA, OpenVINO and NNCF versions and the available OpenVINO devices. | `ml/check_intel_env.py` |
| **All-Intel desktop build** | The exe renders the game on the Intel iGPU as well, and shows the WebGL render GPU next to the inference device. | `launcher.py`, `frontend/src/game/GameEngine.ts` |

## Benchmarks (real, from `docs/benchmarks.csv`)

Measured by `ml/benchmark.py` on the dev laptop (12th Gen Intel Core i5-12500H, Intel UHD Graphics iGPU), 20 warm-up + 200 timed runs per engine. CPU % is system-wide `psutil` over the timed window.

| Engine | Batch | Mean ms | P95 ms | Agents/s | Speedup vs PyTorch | CPU % | Model MB | Action MAE vs FP32 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| PyTorch FP32 (CPU) | 64 | 3.876 | 4.428 | 16,510 | 1.00× | 79.9 | 1.421 | 0 |
| OpenVINO FP32 (CPU) | 64 | 1.951 | 2.879 | 32,811 | 1.99× | 62.0 | 1.436 | 0 |
| **OpenVINO INT8 (CPU)** | 64 | **1.196** | 1.531 | 53,490 | **3.24×** | 20.6 | 0.399 | 0.0051 |
| OpenVINO FP16 (UHD iGPU) | 64 | 1.690 | 2.014 | 37,878 | 2.29× | 15.7 | 0.734 | 0.00056 |
| PyTorch FP32 (CPU) | 128 | 6.209 | 6.947 | 20,617 | 1.00× | 79.1 | 1.421 | 0 |
| OpenVINO FP32 (CPU) | 128 | 3.452 | 4.242 | 37,081 | 1.80× | 52.4 | 1.436 | 0 |
| **OpenVINO INT8 (CPU)** | 128 | **1.919** | 2.878 | 66,705 | **3.24×** | 25.4 | 0.399 | 0.00635 |
| OpenVINO FP16 (UHD iGPU) | 128 | 2.168 | 2.467 | 59,029 | 2.86× | 17.2 | 0.734 | 0.00054 |

**In-game (live, B=64, WebGL rendering on the same laptop):** PyTorch 9.35 ms · OV FP32 6.45 ms (1.4×) · OV FP16 iGPU 5.32 ms (1.9×) · OV INT8 4.18 ms (2.1×). These speedups are lower than the idle bench because the game shares the CPU and iGPU. The dashboard shows these live numbers, not the table.

## Rendering performance (measured)

Frame times are recorded with `requestAnimationFrame` inside the real Edge `--app` window, during scripted combat: parries, slash spam and the swarm. The dev laptop has a 144 Hz panel. The dashboard's **Render FPS** counter and its "WebGL render · GPU · % res" line show the same live.

| Setup | Avg FPS | Typical frame (p50) | Slow frames (p95) | Worst frame | Frames over 50 ms |
|---|---:|---:|---:|---:|---:|
| Intel UHD iGPU, exe default, adaptive resolution settled at 60% (OpenVINO INT8 live) | 54.9 | 20.5 ms | 28.2 ms | 48.4 ms | 0 |
| Intel UHD iGPU, full resolution | 42 | 21.1 ms | 34.6 ms | – | – |
| RTX 3050 (`--dgpu`) | 141–144 | 6.9 ms | 7.1 ms | 20.9 ms | 0 |

- **The demo video** was recorded on the Intel UHD at about **45 fps** on average.
- **Stutter fix** (`GameEngine.prepareMaterials`):
  - The cause: three.js re-resolved shader programs for transparent double-sided materials twice per object, every frame (40 times per frame), and compiled effect shaders on first use, mid-fight.
  - Single-pass drawing plus a one-time shader precompile cut the worst combat frame from **396 ms to 21 ms**, and frames over 25 ms per run from up to 10 to **0**.
- **On a weak iGPU the limit is the GPU, not the code.** On the UHD the main thread mostly waits on WebGL. Turning bloom off at 60% resolution reaches about 59 fps; the HUD blur costs about 2 fps.
- **144 Hz vs 60 Hz:** at 144 Hz, frames that take 14–21 ms are shown at a jerky 48 fps. A 60 Hz display shows the same frames as a steady 60.

> This laptop's integrated GPU reports itself as **Intel UHD Graphics** (OpenVINO `GPU.0`), not Iris Xe. The iGPU engine always picks the device whose `DEVICE_TYPE` is integrated, so it never runs on the NVIDIA dGPU (`GPU.1`). The dashboard shows the real `FULL_DEVICE_NAME`.

## Run it on Windows 11

Prerequisites: Python 3.11, Node 20+, Git. A CUDA GPU is only needed to **re-train**; the demo runs on the Intel CPU and iGPU.

```powershell
git clone <this-repo> immune-zero-3d
cd immune-zero-3d
py -3.11 -m venv .venv
```

### Mode A — hosted-style (no ML)
```powershell
.venv\Scripts\python.exe -m pip install -r backend\requirements-hosted.txt
$env:LOCAL_INTEL_MODE='false'; .venv\Scripts\python.exe -m uvicorn backend.main:app --port 8000
```
```powershell
npm --prefix frontend ci
npm --prefix frontend run dev
```
Open http://localhost:5173. The game also runs with no backend at all; only the leaderboard goes offline.

### Mode B — local Intel AI (OpenVINO swarm, fully offline)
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
The HUD switches to **LOCAL INTEL MODE · LIVE**. Press **Tab** for the dashboard, **B** to cycle engines, and **N** to cycle the 32/64/128 stress test.

### Desktop app — one offline `.exe` (game + backend + all 5 engines)
```powershell
powershell -ExecutionPolicy Bypass -File build_exe.ps1
```
Builds `frontend\dist`, creates `.venv-pkg` with pinned packages and **CPU-only PyTorch** (no CUDA DLLs), then runs PyInstaller `--onefile`. Output: `dist\ImmuneZero3D.exe` (about 248 MB). It needs the trained models in `ml\models` at build time; they are bundled inside.

Double-click the exe and it does the rest:
- starts FastAPI in local Intel mode on `127.0.0.1:8000` (or a free port);
- serves the game from the same process, with no network needed;
- opens a borderless Edge or Chrome `--app` window.

Closing the window stops everything. Other behaviour:
- **All-Intel by default:** WebGL renders on the Intel integrated GPU, next to the OpenVINO CPU and iGPU engines, and the dashboard shows both devices.
- **Adaptive resolution:** the game steps its render resolution down (100 / 85 / 72 / 60%) when a weak iGPU can't hold about 60 fps.
- **Discrete GPU:** run `ImmuneZero3D.exe --dgpu` from a terminal or shortcut to render on a discrete GPU instead.
- **No engine-switch stalls:** all 5 engines are warmed up before the window opens.

**Engines:** PyTorch FP32, OV FP32 CPU, OV INT8 CPU, OV FP16 iGPU, and **OV INT8 NPU / AUTO**. The last one uses the Intel NPU when present. Otherwise it uses `AUTO` restricted to the Intel iGPU and CPU: plain `AUTO` can pick a discrete NVIDIA card, which OpenCL exposes as `GPU.1`, and this version never does.

**Measured with the exe on the dev laptop (i5-12500H + Intel UHD):**
- Ready about 15–30 s after launch.
- All 5 engines give correct actions at B = 64 and 128. Median inference at B = 64:

  | Engine | Median infer (ms) |
  |---|---|
  | PyTorch FP32 | 3.88 |
  | OV FP32 CPU | 3.01 |
  | OV INT8 CPU | 1.98 |
  | OV FP16 iGPU | 2.23 |
  | NPU / AUTO (on the UHD iGPU) | 2.78 |

- Every request goes to `127.0.0.1` only.

**Disk use:**
- The onefile exe unpacks about **670 MB** into `%TEMP%` while running and removes it on a normal exit.
- `%LOCALAPPDATA%\ImmuneZero3D` holds:
  - the SQLite leaderboard;
  - the OpenVINO compile cache (about 50 MB, so the iGPU compiles only once);
  - the app window's own Edge profile (about 0.5 GB of Edge's caches).

**Troubleshooting:**
- **"Windows protected your PC":** the exe isn't code-signed. Click *More info → Run anyway*.
- **No game window after a minute:** the console window prints the URL. Open it, usually http://127.0.0.1:8000, in Edge or Chrome.
- **Port 8000 is busy:** the exe picks a free port and prints it.

### Tests
```powershell
$env:LOCAL_INTEL_MODE='false'; .venv\Scripts\python.exe -m pytest tests\test_api.py -v
```
```powershell
$env:LOCAL_INTEL_MODE='true'; .venv\Scripts\python.exe -m pytest tests\test_ws_swarm.py -v
```
- **`test_api.py`** (hosted-safe):
  - REST endpoints, leaderboard ordering and validation, on a throwaway SQLite DB.
  - Guards that the hosted build never imports or requires `torch` / `openvino` / `nncf` / `onnx`.
  - Last run: 24 passed.
- **`test_ws_swarm.py`** (swarm tests: local Intel mode, needs the trained models in `ml/models`; skips itself otherwise). Checks:
  - `/api/health` lists all 5 engines.
  - Every engine at B = 64: the action count, agent IDs, values within [-1, 1], and the measured telemetry fields.
  - All OpenVINO engines agree with PyTorch (action MAE < 0.05).
  - Live engine switching on one connection.
  - The 128-agent cap and truncation, an empty swarm, unknown-engine fallback, and malformed messages that leave the connection alive.
  - The iGPU and NPU/AUTO engines never land on the NVIDIA dGPU.
  - Last full local-mode run: 36 passed, 1 hosted-only test skipped.

## Repository layout

| Path | What it is |
|---|---|
| `frontend/` | Vite + TypeScript + Three.js game: `src/game/` (engine, player, bosses, swarm, FX, audio), `src/ai/` (heuristic + Intel WebSocket swarm providers), `src/ui/` (HUD, Intel dashboard, end screen), `src/api/` (REST client) |
| `backend/` | FastAPI app (`main.py`), DB (`db.py`, `models.py`), local Intel swarm server (`intel_swarm.py`), pinned hosted/local requirements |
| `ml/` | Policy model, grid encoder, training env, `train_rl.py`, `export_openvino.py`, `benchmark.py`, `check_intel_env.py` (weights in `ml/models/` are generated, not committed) |
| `tests/` | `test_api.py` (hosted-safe REST + DB), `test_ws_swarm.py` (all 5 engines over the WebSocket) |
| `launcher.py`, `build_exe.ps1`, `requirements-exe.txt` | Desktop exe entry point and build |
| `render.yaml`, `frontend/vercel.json` | Hosted deployment (Render API, Vercel frontend) |
| `docs/` | `benchmarks.csv` (real measurements), `HANDOFF.md` (build log with every measurement), training/export reports, critic reviews |

## Deploy (Mode A)

- **Backend → Render:** `render.yaml` is a Blueprint for the free web service (`pip install -r backend/requirements-hosted.txt`, `uvicorn backend.main:app --host 0.0.0.0 --port $PORT`, health check `/api/health`). Set `DATABASE_URL` to a Neon or Supabase Postgres URL; without it the free tier's SQLite is wiped on every deploy. Set `CORS_ORIGINS` to your Vercel URL.
- **Frontend → Vercel:** import the repo with **Root Directory = `frontend`**; `frontend/vercel.json` handles the build. Set `VITE_API_BASE=https://<your-render-service>.onrender.com`.

## Controls

| Input | Action |
|---|---|
| Mouse / WASD | Look / move (click the canvas to capture the mouse, Esc releases it) |
| LMB | Slash combo · Deathblow on a broken foe · plunge slam mid-air |
| RMB | Guard; tap on impact to **Deflect** |
| Shift | Dash (i-frames); into a ☣ thrust = **Mikiri** |
| Space | Jump (clears ☣ sweeps and shockwaves) |
| 1 / 2 / 3 · Q / E · Wheel | Switch stance |
| F / MMB | Lock-on |
| R · C · X | Shockwave · Whirlwind · Phage Severance |
| G | Cytokine Flask heal (+35 HP, 2 charges, each refills in 20 s) |
| Tab · B · N · M | Intel Dashboard · cycle engine · cycle stress test · mute |

## Honest notes

- **AI-assisted development:** this project was built by a solo developer working with **Claude Code** (Anthropic) as a pair programmer: code generation, refactors, test writing, and browser-driven QA of the game. Design decisions, hardware runs and the final review are the developer's. Every benchmark and latency number in this repo and in the dashboard is measured on real hardware (`time.perf_counter`, `psutil`); none are mocked or hand-entered.
- **The trained policy roughly matches its scripted teacher; it doesn't beat it.** Fixed-seed eval reward is −0.0018 for PPO vs +0.0006 for the teacher. PPO charges less suicidally but takes slightly more hits. The point of the Intel showcase is running a real batched ConvNet policy for 32–128 agents at 20 Hz on-device, not superhuman AI.
- **Rendering on Intel UHD is GPU-bound.** On the dev laptop's Intel UHD (single-channel memory, 144 Hz panel) the exe holds about 45–65 fps in combat, with the resolution scaler at 60%. On the RTX 3050 (`--dgpu`) the same build holds 141–144 fps. Iris Xe (dual-channel) should land between the two; this has not been measured.
- **The NPU path is untested on real NPU hardware.** The dev laptop has no NPU, so `openvino_npu_or_auto` has only been exercised through its AUTO branch. The engine isn't in the offline benchmark table; its live numbers are under [Desktop app](#desktop-app--one-offline-exe-game--backend--all-5-engines).
- **Not yet verified:** a full hands-on balance pass on the bosses (see `docs/GAMER_CRITIQUE.md` and `docs/GAMER_CRITIQUE_2.md`), and the exe on a fresh PC with no developer tools installed.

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
| PyInstaller (packages the exe; not linked into the game) | GPL-2.0 with the bootloader exception, which permits distributing the exe |

The exe opens the user's own Microsoft Edge or Google Chrome; no browser is bundled.

No third-party art, models or audio are included: all geometry, shaders and sounds are generated procedurally in code.

Immune Zero 3D itself is released under the **MIT License**; see [`LICENSE`](LICENSE).
