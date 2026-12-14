# HANDOFF — Immune Zero 3D

Updated after every slice. Newest entry on top.

---

## ▶ CURRENT STATUS (2026-12-14)

### 1. Latest commit & completed slices
- **HEAD:** tag **`polish-critic`** (branch `main`, remote `origin` = github.com/prxtxtk/immune-zero-3d).
- Done: `slice-0` → `slice-1a` → `slice-1a2` → `slice-1a3` → `slice-1b` → `slice-1c` → `slice-2` → `slice-3` → `85f6ac6` (dashboard hint fix) → `polish-1` → `polish-bosses` → `polish-critique` → `polish-critique-2` → **`slice-4`**. **All slices in CLAUDE.md §9 are complete.**
- **Deployed (2026-12-14):** GitHub https://github.com/prxtxtk/immune-zero-3d (public, MIT) · frontend https://immune-zero-3d.vercel.app (Vercel project `immune-zero-3d`, root `frontend`, `VITE_API_BASE` = Render URL, Vercel GitHub app installed → **auto-deploys on push to main**) · API https://immune-zero-3d-api.onrender.com (Render Blueprint `immune-zero-3d` from the public repo URL, `CORS_ORIGINS=https://immune-zero-3d.vercel.app`; **not** Git-connected → redeploy with *Manual Deploy* after backend changes).
- **Leaderboard DB (2026-12-14):** Neon Postgres project `immune-zero-3d` (free plan, **AWS US West 2 / Oregon** = same region as Render), database `neondb`, role `neondb_owner`, compute `ep-misty-cell-arn5nkqr`. Render `DATABASE_URL` = the **direct** (non-pooler) connection string with `sslmode=require&channel_binding=require` (pasted by the owner; never in git). Direct, because the backend keeps its own small SQLAlchemy pool and psycopg 3 prepares statements; the pooled endpoint isn't needed. psycopg 3.3.10 bundles libpq 18 (supports channel_binding). Verified: Render redeploy of `d866ad0` live → `POST /api/runs` 201 → Neon's table editor shows `runs` (auto-created by `init_db`) with row `neon-check` → the live Vercel page reads it back (200, CORS OK). Runs now survive Render restarts and redeploys. The `neon-check` test row was then deleted (Neon SQL editor, `DELETE … WHERE id = 1 AND player_name = 'neon-check'`); the live leaderboard starts empty.
- Verified live: site 200, bundle contains the Render URL (no localhost), CORS allows only the Vercel origin, health `hosted`, 8 benchmark rows, `POST /api/runs` 201 from the Vercel page, leaderboard shows it, 0 console errors, 131 FPS. One test run `deploy-check` is on the SQLite leaderboard (it disappears once Neon is set).

### 2. Files modified in the latest work (`polish-1`)
`frontend/src/game/`: `Arena.ts` (new), `Boss.ts`, `GameEngine.ts`, `Models.ts`, `Player.ts`, `SwarmManager.ts`, `ParticleFX.ts`, `Weapons.ts`, `AudioSynth.ts`, `types.ts` · `frontend/src/ui/HudOverlay.ts` · `frontend/src/style.css` · `docs/HANDOFF.md`.
`/backend`, `/ml`, `/tests` and the `/ws/swarm` contract are unchanged since `slice-3`.

### 3. Known bugs / pending tweaks
- **Not play-tested by hand:** new slash timings (Cyan 0.36 / Amber 0.50 / Emerald 0.20 s), Vanguard duel balance, mouse-look sensitivity, overall difficulty.
- **FPS on Intel UHD alone not measured** (browser-pane numbers: 143 FPS empty, 134.7 FPS with 128 swarmers; pane GPU unconfirmed). A hidden pane throttles to 30 FPS — measure with it visible.
- **Trained policy ≈ teacher, not better** (eval reward −0.0018 vs +0.0006; more hits taken). Optional: longer PPO run.
- **CLAUDE.md drift:** §5 still says FOV 48 / top-down camera / bloom 0.9·0.4·0.22 / "Iris Xe"; the game now uses the third-person camera, bloom 0.42·0.35·0.72, and this laptop's iGPU reports as **Intel UHD (GPU.0)**. Update the spec or README wording in Slice 4.
- `Weapons.spawnSlash` (ground crescent) is now unused dead code — safe to delete.
- Dashboard buttons need **Esc** (frees the mouse) before clicking; **B** / **N** hotkeys work while captured.
- Starlette prints a harmless `httpx` deprecation warning in pytest.
- Encoder worst case (128 agents × 32 threats) is 5.3 ms (> 2 ms target); realistic loads ≤ 1.95 ms.
- Editing tip: never bulk-edit sources with PowerShell `Get-Content`/`Set-Content` (it caused ☣ → "â˜£" mojibake); grep `â|Ã|Â` after scripted edits.

### 4. Exact Windows commands (PowerShell, repo root `C:\Users\Prateek\Desktop\immune-zero-3d`)
```powershell
# Frontend (Vite dev server -> http://localhost:5173)
npm --prefix frontend install
npm --prefix frontend run dev
npm --prefix frontend run build            # verification: tsc + vite, must exit 0

# Backend — hosted mode (REST + SQLite, no ML)
$env:LOCAL_INTEL_MODE='false'; .venv\Scripts\python.exe -m uvicorn backend.main:app --port 8000

# Backend — local Intel mode (adds WS /ws/swarm with 4 engines)
$env:LOCAL_INTEL_MODE='true'; .venv\Scripts\python.exe -m uvicorn backend.main:app --port 8000

# Tests
$env:LOCAL_INTEL_MODE='false'; .venv\Scripts\python.exe -m pytest tests\test_api.py -v        # 24 tests
$env:LOCAL_INTEL_MODE='true';  .venv\Scripts\python.exe -m pytest tests\test_ws_swarm.py -v   # 11 tests, needs ml/models

# ML pipeline (only if ml/models/ is missing — models are gitignored)
.venv\Scripts\python.exe ml\check_intel_env.py
.venv\Scripts\python.exe -m ml.train_rl
.venv\Scripts\python.exe -m ml.export_openvino
.venv\Scripts\python.exe -m ml.benchmark
```

---

## all-intel-demo — the exe renders on the Intel iGPU by default  ✅ (2026-12-15)

**Why:** the demo video must show Intel hardware end to end (spec: "demo runs on Intel CPU & Iris Xe iGPU"). The `exe-smooth` default rendered on the RTX 3050; that default is now reversed.

**Changes**
- `launcher.py`: no `--force_high_performance_gpu` unless `--dgpu` or `IMMUNE_RENDER_GPU=high-performance`. The console prints which render GPU is in use.
- Dashboard: a new line, "WebGL render · <GPU> · <res>%". The GPU name is parsed from `WEBGL_debug_renderer_info`, e.g. "Intel(R) UHD Graphics".
- `GameEngine.adaptResolution()`:
  - Uses 1 s windows of real frame time.
  - 2 slow windows (under ~57 fps) step the pixel ratio down 1 → 0.85 → 0.72 → 0.6; 6 fast windows (over 100 fps) step it back up.
  - Pauses and hidden periods are ignored. A strong GPU never leaves 100%.

**Measured on the Intel UHD (this laptop: single-channel memory, 144 Hz panel), Edge `--app`, 30 s parry + slash spam, OpenVINO INT8 live**
- The scaler reached 60% in about 7 s. Then: 55–66 fps on the timeline; last 15 s 54.9 fps, p50 20.5 ms, p95 28.2 ms, max 48.4 ms, 0 frames over 50 ms. The first 5 s (at 100%) were 42 fps with a 131.7 ms max.
- A/B over 4 s windows:

  | Setting | FPS |
  |---|---|
  | Bloom on, 100% | 42 |
  | Bloom on, 60% | 45.8 |
  | Bloom off, 60% | 58.8 (p50 14.2 ms) |
  | Bloom off, 100% | 51.8 |
  | HUD `backdrop-filter` off | 42 → 44.5 (negligible) |

- The main thread is 75% busy, about a third of it native WebGL calls, which means GPU backpressure. **The UHD is the ceiling**, and the 144 Hz panel quantizes 14–21 ms frames to 48 fps with occasional 72. **Record the demo with the display at 60 Hz**: the frames then fit the 16.7 ms window.
- A fresh Edge profile's `edge://sync-confirmation-dialog` stays hidden; only the game window is visible.

**Not verified:** the 60 Hz panel setting (I didn't change your display); Iris Xe dual-channel (expected about 2× the UHD).

---

## no-stutter — fix hitches during parries / combat spam  ✅ (2026-12-15)

**Root cause:** three.js r187 draws every `transparent` + `DoubleSide` material in two passes. Between the passes it flips `material.side` and sets `needsUpdate`, which forces a full program re-resolve (`getParameters` + `getProgramCacheKey`) twice per such object every frame.
- Measured 40 re-resolves per frame (light shafts, effect orbs and rings, the player's scarf, the slash trail). Material versions had passed 190,000.
- That cost about 4 s of main-thread time per 36 s and produced constant garbage. At 144 Hz (6.9 ms budget) the main thread was about 90% busy, so any burst of combat effects pushed frames over budget.
- Two smaller hitch sources:
  - Shaders for pooled effects (which start hidden) compiled on first use, mid-fight.
  - The boss PointLights sat inside the hideable boss groups, so a boss appearing or dying changed the light count. That made every lit material switch programs.

**Fix**
- `GameEngine.prepareMaterials()`, run once at boot:
  - Sets `forceSinglePass` on transparent DoubleSide materials. This is visually identical for the additive effects.
  - Precompiles every material with hidden objects briefly made visible, against the composer's render target.
- `Boss.ts`: the boss lights live at scene level, follow the group's world matrix, and have intensity 0 while inactive.

**Measured** (dev build, Edge `--app` on the RTX 3050, 144 Hz, same scripted scenario of 4 cold deflects + 4 slashes + guard/body/bolt hits, then 60 deflects with slash spam):

| | Before | After |
|---|---|---|
| Program re-resolves per frame | 40 | 0.01 (5 cache hits in 572 frames) |
| Worst frame, cold phase | 118–264 ms | 14.1 ms |
| Worst frame, spam phase | 201–396 ms | 20.9 ms |
| Frames over 25 ms | 4–10 | 0 |
| Main-thread idle time | 3.1 s | 6.2 s |

- Vanguard + Colossus spawns: worst frame 14.1 ms, with no new programs compiled.
- Screenshot mid-deflect: the effects look unchanged, at 136 FPS.

**Not verified:** hand-play; Intel-only GPU.

---

## exe-smooth — fix frame drops in the desktop exe  ✅ (2026-12-15)

**Cause (measured over CDP in the exe's own Edge `--app` window, 12 s per phase, 64-agent stress test)**
- Edge defaults to the **Intel UHD iGPU** on this dual-GPU laptop (RTX 3050, 144 Hz panel). The game was GPU-bound there at about 48 fps: frames p50 20.7 ms, p95 28–35 ms, with 52–152 frames over 25 ms per phase.
- On top of that, the first switch to a not-yet-loaded engine stalled once (2.6 s seen on PyTorch).

**Fix (`launcher.py`)**
- The app window starts with `--force_high_performance_gpu` (opt out with `IMMUNE_RENDER_GPU=integrated`). On machines with a single GPU this flag does nothing.
- `warm_engines()` loads, compiles and runs all 5 engines before the window opens: about 1.5 s with a warm OV cache, of which the iGPU FP16 compile is 0.85 s.
- Launcher console output is now ASCII; it was garbled in the cp1252 console.

**After the fix**
- On the RTX 3050: **141–144 fps** (p50 6.9 ms, p95 7.1 ms, 0–1 frames over 25 ms) with INT8 CPU, PyTorch and AUTO at 64 agents.
- In the rebuilt exe launched normally, `nvidia-smi` lists its Edge GPU process as C+G on the RTX 3050. The window closes cleanly.
- The exe is 259,830,407 bytes.

**Not verified**
- Frame pacing on an Intel-only (Iris Xe) machine, where rendering still shares the iGPU with the OpenVINO FP16/AUTO engines.
- Gaps in the probe while the window was behind other windows are visibility throttling, not game stalls.

---

## desktop-exe — standalone offline `dist\ImmuneZero3D.exe`  ✅ (2026-12-15)

**Built**
- `backend/main.py` mounts `frontend/dist` with `StaticFiles(html=True)` at `/`, AFTER `/api/*` and `/ws/*`. The path is resolved from the repo, or from `sys._MEIPASS` when frozen (`FRONTEND_DIST` overrides). Nothing is mounted where `dist` is absent, so Render is unchanged.
- `frontend/src/api/client.ts`: a production build opened from a local http host uses its own origin for the API and WS. The Vite dev build still uses `:8000`, and Vercel still uses `VITE_API_BASE`.
- `backend/intel_swarm.py` gains a 5th engine, `openvino_npu_or_auto` (INT8 IR):
  - It targets `NPU` when present. This laptop has none, so it uses `AUTO:<Intel iGPU>,CPU`.
  - Plain `AUTO` was not used on purpose. OpenVINO lists the RTX 3050 here as `GPU.1`, and plain `AUTO` was still on its CPU stand-in after warm-up.
  - Device labels come from `FULL_DEVICE_NAME`. The AUTO label follows the live `EXECUTION_DEVICES` and shows "AUTO warm-up" while on the CPU stand-in.
  - The dashboard has a 5th pill, "OV INT8 NPU / AUTO".
- `launcher.py`:
  - Sets `LOCAL_INTEL_MODE=true` and forces a local SQLite DB plus a persistent OV cache in `%LOCALAPPDATA%\ImmuneZero3D`.
  - Starts uvicorn in a thread on 127.0.0.1:8000, or a free port if 8000 is taken.
  - Waits for `/api/health`, then opens an `msedge`/`chrome` `--app` window with its own profile, falling back to `webbrowser.open`. Closing the window stops the server.
  - `IMMUNE_NO_WINDOW=true` runs it headless.
- `build_exe.ps1` + `requirements-exe.txt`:
  - `.venv-pkg` uses torch 2.14.1+cpu from the CPU index; the script asserts `torch.version.cuda is None`.
  - PyInstaller 6.22.3 `--onefile --collect-all openvino`.
  - Bundled data: `frontend/dist`, `swarm_policy.pt`, `ov_fp32`/`ov_fp16`/`ov_int8`, `docs/benchmarks.csv`.
  - `.venv-pkg/`, `build/` and `dist/` are gitignored.
- `tests/test_ws_swarm.py` now covers 5 engines, plus a test that AUTO hands over to an Intel device (never NVIDIA).

**Verified**
- Tests: local `pytest tests` 36 passed; hosted `test_api.py` 24 passed.
- **`dist\ImmuneZero3D.exe` = 259,829,589 bytes (247.8 MB).** The bundle contains no CUDA/cuDNN/NVIDIA DLLs; the only matches are torch's `.py` stubs.
- Exe headless: `/api/health` answered after a 15.2 s cold start (onefile extraction) with all 5 engines.
- WebSocket, all 5 engines OK at B=64 and B=128. Median infer, B=64:

  | Engine | Median infer (ms) |
  |---|---|
  | PyTorch | 3.88 |
  | OV FP32 | 3.01 |
  | OV INT8 | 1.98 |
  | iGPU FP16 | 2.23 |
  | AUTO on Intel UHD [GPU.0] | 2.78 |

- Game served by the exe: LOCAL INTEL MODE · LIVE, about 24 Hz AI tick, and the AUTO label read "Intel(R) UHD Graphics (iGPU) [GPU.0] · AUTO · OpenVINO INT8". Every request went to 127.0.0.1:8000 only, and the console was clean.
- Double-click launch: the Edge `--app` window appeared after 18–30 s; closing it exited the exe in 3.6 s (code 0) with no leftover processes.

**Not verified**
- A run with the network physically disconnected (only checked that no request leaves 127.0.0.1).
- A machine with a real NPU.
- A machine without the Python/Node toolchain (no fresh-PC test).

---

## heal — Cytokine Flask (G)  ✅ (2026-12-14)

- **G** drinks a flask: +35 HP, 2 charges, each spent charge refills after 20 s (one at a time, also mid-fight). Committed 0.75 s drink (slow walk, can't slash/guard/dash), HP lands at 0.45 s. A press at full HP doesn't spend a charge; a press with no charges shows "FLASK RECHARGING".
- HUD: HEAL icon beside Whirlwind with a charge badge + refill sweep (seconds shown when empty); controls card + title line list G. Procedural SFX (drink, restore chime, recharge ting, denied blip).
- Also pushed earlier today: `setPixelRatio(1)` (33cb485).
- Measured (dev build): 40 → 75 → 100 HP over two drinks, charges 2 → 1 → 0, empty press does nothing, refill gives a charge at 20 s, full-HP press keeps the charge, console clean. Not hand-played.

---

## tune-easier — easier parry, slightly weaker Colossus  ✅ (2026-12-14)

- **Bug found:** a tap kept the guard up only 0.22 s (`GUARD_TAP_HOLD`), which silently capped every deflect window at ~0.2 s: a tap 200–260 ms before impact was a plain HIT. Now 0.36 s (covers the widest window); spam stays policed by the mash rule.
- Deflect windows: Cyan/Amber 0.24 → 0.30 s, Emerald 0.28 → 0.34 s. Mash-press: within 0.45 s (was 0.55) of a whiffed press, keeps 40% of the window (was 25%).
- Colossus: HP 1000 → 850, posture 300 → 270, combo dmg [14,22] → [12,19] (posture [20,32] → [18,28]), guards 40% of plain slashes (Vanguard keeps 50%). The Vanguard is unchanged.
- Measured (dev build): single tap 60/120/200/260 ms before impact → deflect (200/260 were hits before); 290 → guard; sloppy reader (60–240 ms early) 85% perfect (was 50%); kunai volley 3/3; RMB spam 37% perfect. Colossus values confirmed in the running build. Not hand-played.

---

## polish-critic — independent critic review + fixes  ✅ (2026-12-14)

An independent critic agent (fresh context, no access to this conversation) played the dev build live and read the code: **5.8/10 overall**, full report + per-parameter scores in `docs/GAMER_CRITIQUE_2.md`. Its two critical findings were confirmed in code: plain slashes broke boss posture faster than deflects (Amber 40 posture/hit vs 28–42 per deflect, and Amber bypassed boss blocks), and the anti-mash rule let a 320 ms RMB spam land 72% perfect deflects.
Fixed and re-measured live: F1 bosses guard + guard-counter, 45% slash posture vs bosses, punish windows, HP/posture up (Vanguard mash: still Phase 1 after 40 s, was dead in 10.3 s; realistic Colossus mash: the player dies in 8.8 s). F2 sticky mash-press rule (spam 72→30% perfect; kunai/flurry rhythms 100%). F3 stance rebalance; F4 Iai 3.5 s cooldown; F5 punish windows; F6 Nova sanctuary 9.6–12 u + two pulses; F7 lock-on shoulder; F8 controls card always visible (left); F9 honest stewardship verdict + resistance 2.8/hit; F10 0.45 s post-hit i-frames; F11 Sundering Sun 30% posture; F12 80° arc re-checked on impact; F14 hosted dock shows real benchmark CSV; F15 duplicate ult text; F16 soft impact flashes by default + V toggle; F17 counters/blocks aren't hits; F18 boss combo 65° arc. **Not fixed:** F13, F19–F21. **Not verified by a human:** feel and difficulty after these changes. Full table: the fix log at the end of `docs/GAMER_CRITIQUE_2.md`.

---

## polish-parry — parry fixes, adaptive mini-bosses, stance ultimates, smoother slashes  ✅ (2026-12-14)

**Verify:** `npm --prefix frontend run build` → exit 0. Frontend-only.

### Parry bugs found and fixed (`Player.ts`)
1. **Quick taps were lost:** guard read `isDown('Mouse2')` each frame, so a tap that went down and up between frames never opened a window. Now the press comes from the input buffer and the guard stays up ≥ 0.3 s after any press (tap = full window). A left-click cancels a tap-held guard instantly, so deflect → riposte flows.
2. **The anti-mash penalty punished correct play:** any re-press within 0.38 s shrank the window (240 → 156 → 72 ms), so the 3rd deflect of a kunai volley (0.34 s apart) was near-impossible. Now only a re-press after a *whiffed* press (no deflect or block) adds penalty (0.25, max 0.5), and every successful deflect resets it.
3. **Facing lottery:** a correctly timed press failed if the smoothed yaw hadn't turned toward a blink-behind attacker yet. A **perfect deflect now works from any side** (the blade snaps to the attacker); a late, *held* guard still only covers the 200° front. The guard also snaps to the lock or camera on every press.
Verified: micro-tap (down+up same tick) → deflect; 3 presses 0.34 s apart with impact 120 ms after each → deflect ×3; from directly behind → deflect; whiff-spam → penalty 0.25; held guard late: front = guard, behind = hit.

### Adaptive mini-bosses (`Boss.ts`, `SwarmManager.ts`)
The Vanguard keeps decaying "reads" of your habits and counters them, announcing each adaptation once (`ADAPTS: …`):
- slash spam → **parry-counter** (chance 10 % + 7 %/recent swing, up to 60 %; +10 % in Twin-Fang): PARRIED, hit-stop, an instant 0.26 s counter-cut. Iai Flash and ripostes can't be parried. Plus more Kasumi counter stances.
- clean deflecting → **rhythm break**: wind-ups jitter (×0.8–0.9 or ×1.15–1.45, cue rings stay exact); held combos and combo→thrust follow-ups weighted up.
- dash spam → **Whirling Crescent** (a new perilous sweep: jump it) + held combos.
- jumping → **Rising Swallow** anti-air cut (0.22 s).
- keeping away → **Shadow-Kunai Fan** (5 needles at once) + more blinks.
- Twin-Fang below 50 % HP → **Ronin Shades** (2 elite duelists join).
- posture recovers faster (22/s) — it has to be broken with sustained pressure.
- **Elite Duelists** (wave 1): 40 % of their blocks become a parry + instant counter-cut.
Verified: 5/12 spam slashes parried; Crescent present in the dash-habit table; Kunai Fan when keeping away; Rising Swallow vs a jumper; 2 shades spawned; all call-outs shown.

### Stance ultimates (`GameEngine.ts`) — X fires the ultimate of your current stance
- **Cyan · 千 THOUSAND-CUT LYSIS** (as before).
- **Amber · ☀ SUNDERING SUN:** rise 7.5 u over the target into a darkening sky with the blade overhead → a colossal light-blade crashes down from the sky → burning 4-line star-scar on the floor; crushes 55 % of every boss's posture bar (and 120 swarm posture) before the true-damage blast, plus a bigger impact frame and shake. Verified: Colossus 760 → 610 HP and posture 0 → 197/280.
- **Emerald · ✿ VERDANT TEMPEST:** 24 hyper-speed micro-cuts in a tightening helix around the target → an emerald cyclone of light pillars → detonation, **+30 HP**, and an extra −25 % AMR on top of the usual −35 %. Verified: 150 dmg, player 40 → 70 HP, resist 50/40/70 → 0/0/10.
- **Bug fixed:** the detonation called `releaseSeverance` twice (once at the centre, once at the player), so every ultimate dealt double damage (300) and consumed the gauge twice. Now one blast = 150.

### Slash animation (`Models.ts`)
- **No more snapping between combo cuts:** each slash coils from the body's *current* pose (captured at slash start) instead of the neutral CHUDAN, with a smoothstep coil, a new "snap" strike curve (short ease-in → violent middle → settle) and an overshoot-and-settle follow-through (easeOutBack).
- **Trail:** 30 samples, sub-sampled 3× per frame with the tip re-normalised around the hilt so the in-between samples follow the arc (round instead of polygonal), a whitening hot leading edge, alpha 0.42.
- **Anime swoosh crescent** on every cut: a comet-gradient arc of light in the plane of the cut (A and B diagonals mirrored, C flat and wider), sweeping ~0.5 rad while it expands and fades over 0.2 s, stance-tinted.
Verified: 3 swooshes for a 3-hit chain, no joint jump at chain boundaries (the largest per-frame changes are inside the intentional strike snap), slow-mo screenshot of the amber crescent.

### Not verified
Hands-on feel of the new parry timing and the adaptive Vanguard by a human; audio by ear.

---

## polish-apotheosis — movement, combat, anime ultimate, boss AI, hidden phase, living arenas  ✅ (2026-12-14)

**Verify:** `npm --prefix frontend run build` → exit 0. Frontend-only; `/ws/swarm`, the Intel Dashboard and the stress test are unchanged.

### Player feel (`Player.ts`, `Models` via the root)
- **Sprint** ramps 8 → 10.6 u/s after 0.7 s of uninterrupted running (wider turning arcs). **Dash** is front-loaded (1.4× → 0.45× over the 0.2 s i-frames). **Banking** rolls into turns. Footfall dust while sprinting; landing ring + grit SFX.
- **Iai Flash (new):** tap LMB = slash as before; *keep holding* ≥ 0.42 s → blade charges (light swells, ready ring + chime); release → 7.5 u dash-cut in 0.14 s with i-frames, a wedge hit covering the whole path (×2.1 dmg, counts as a finisher, ignores the boss's random BLOCK), a light-line drawn along the path, and an impact frame.
- **Riposte:** every perfect deflect or Mikiri opens a 1.1 s window (gold blade light); the next slash lands at ×1.7 with RIPOSTE! FX/SFX.
- **Deflect chains:** consecutive perfect deflects within 1.6 s escalate (×N text, climbing chime pitch, white sparks, an impact frame at ×4+, score ×N).
- Weight: hit-stop scales (normal 22 ms · finisher 45 · riposte 70 · Iai 90 ms). **Hit-combo counter** HUD (right-middle, pops, gold while a riposte is primed; resets on taking a hit). **Anime impact frames** (inverted, high-contrast canvas flash) on Deathblows, Mikiri, Iai hits, deflect ×4, boss counters and Nova.

### Ultimate — Thousand-Cut Lysis (replaces the single 360° Severance blast; same X gate)
Charge (slow-mo raise) → **world freezes** → 10 blink-cuts across the target (boss in reach / locked swarm / self): each leaves a hanging diagonal light-slash in a stance colour, the T-Cell teleports to the end of each cut in its follow-through pose, cut SFX pitch climbs, camera holds on the centre and pulls back → **silent sheathe beat** (exposure drains to ~0.28, a single "kin") → every line flashes white and detonates: true-damage r=12 at the cut centre + the previous walls/pillars + impact frame. Verified live: Colossus 760 → 460 HP, exposure restored, world resumes.

### Bosses (`Boss.ts`)
- **Movement brain:** distance band + circle-strafe that flips direction / sometimes stands still every 1.1–3.1 s; Vanguard sprints to close gaps; 25–45 % of short recoveries end in a **backstep hop**; **Colossus footfalls** (shake + dust ring + sub thud per half-stride).
- **Move selection:** per-boss, per-phase weighted tables with per-move cooldowns and a ×0.2 repeat penalty (no more leap spam).
- **Colossus Phase 1** (was too easy): plain combo · *held* combo (+0.45 s on the slam) · combo → follow-up **perilous sweep** · combo → follow-up **thrust** · sweep · **Crushing Grab** (☣ jump/dash; 34 dmg + throw) · **Plate Barrage** (its orbiting plates hurled as 4 deflectable bolts, the last one delayed) · thrust.
- **Colossus Phase 2:** flurry combo · combo→sweep · leap (cd 9 s) · **Crimson Fissures** (3 floor cracks racing out toward and either side of you — sidestep) · **Spore Rain** (5 crimson discs, one under you) · Plate Barrage · grab · thrust. Live sample: 6 distinct moves in 8 picks, 0 leaps.
- **Hidden Phase — MRSA-Ω APOTHEOSIS:** the Deathblow on the last *visible* pip is a lie: "LYSED…?" → collapse → violet rise (3.6 s, impact frame, plates regenerate) → arena morphs to the Apotheosis theme, a **third Deathblow pip appears**, HP 85 %. It hovers and moves 1.4× faster; **Mirror Shield** re-tunes to your stance every 8 s; 5-hit combo with a long held 4th beat; **Phantom Step** (blink behind you + 2 slashes); **Blade Ring** (the plates become a double sweep on an off-beat: jump… jump); 4 fissures; 6-disc rain; and once below 45 % HP the **Apotheosis Nova**: it rises and charges 3.4 s while a cyan **sanctuary** appears across the arena; outside it = 45 dmg (new `nova` attack kind: jump doesn't save you, dash i-frames do), then it's grounded and EXHAUSTED for 2.6 s. Verified: inside 0 dmg / outside 45; victory only after the 3rd pip.
- **Vanguard (harder):** HP 380 / posture 190, **2 phases**. **Kasumi Counter Stance** (white sheathed edge; hit it → no damage + instant 0.2 s counter-cut to deflect on reflex; wait it out → 0.42 s ☣ Iai thrust). **Phase 2 "Twin-Fang"** (draws a visible off-hand wakizashi): 5-hit strings with a held 3rd beat, double Lightning Steps, more counters, mix-up thrusts. Verified: counter → no damage, 0.2 s wind-up; real Deathblow → phase 2, 2 pips, fang visible.

### Arenas (`Arena.ts`)
New theme 3 **Apotheosis** (violet void, falling ash) with its own set: a colossal spiked halo ring framing the sky (moved high/wide after it sliced across the view in testing), orbiting crystal shards, turning hexagon/triangle floor sigil. Vascular: 40 tumbling **red blood cells**. Dojo: 30 rising **paper-lantern spores**. Citadel + Apotheosis: random **lightning storms** (flickering hemi/key flash + thunder).

### Audio (`AudioSynth.ts`)
New voices: iaiReady, iai, chain(level), riposte, ultCut(i), ultSheathe, resurrect, counterStance, hazardWarn, hazardBoom, grab, bossStep, step(land), thunder.

### Also fixed
- `Input`: `setPointerCapture` could throw (inactive pointer) *before* the press registered → that click was lost. Press first, capture best-effort.

### Not verified
- Hands-on human feel/balance of every new move (all verified by scripted state checks + screenshots, not by playing). Audio by ear. Pane FPS 77–130 with the new arenas (not measured on Intel UHD alone).

---

## hotfix(boot) — no blank screen, ever  ✅ (2026-12-14, `d699328`)

**Report:** on the live site `#stage` / `#hud` were empty (blank dark screen). **Not reproducible** in the built-in browser (it mounted fine there), but the code had one unguarded crash vector that matches the symptom exactly: `new THREE.WebGLRenderer()` was the first line of the `GameEngine` constructor, and `main.ts` had no `try`. On any machine where WebGL can't start (hardware acceleration off, blocklisted GPU or driver), it threw before anything mounted.
- `GameEngine.createRenderer()`: preferred settings, then a conservative retry (`powerPreference: 'default'`, `failIfMajorPerformanceCaveat: false`), then `WebGLUnavailableError`. `webglcontextlost` → `preventDefault`.
- Bloom (`EffectComposer` + `UnrealBloomPass`) is optional: init failure, or a runtime failure in `renderFrame`, drops to `renderer.render(scene, camera)` permanently.
- Animation loop guarded (a throw would otherwise stop three's rAF chain for good); errors are logged, throttled to one per 2 s.
- `main.ts`: `try/catch` around the engine, `error` / `unhandledrejection` handlers before boot, and a self-contained error card (inline styles) in `#hud` with a specific WebGL card (how to enable hardware acceleration) plus a Reload button.
- `index.html`: inline-styled boot title shown before the bundle parses, a 15 s "still loading" fallback, and `<noscript>`.
- `api/client.ts`: `safeWsUrl()` (an https page never opens `ws://`, `wss://` is always allowed, `ws://` only from local http pages), fast-fail for http API calls from https pages, 15 s timeouts for leaderboard and runs (Render cold start). `connectBackend` never throws; probe backoff 4 → 30 s.
- Title: **PLAY MISSION**, a one-line controls strip, and a badge (LOCAL INTEL / HOSTED / OFFLINE).
- **Found while verifying:** the Intel Dashboard dock (`z-40` on `body`) covered the PLAY button on narrow windows, because `#hud` is `position: fixed` and so has its own stacking layer. `IntelDashboard.setSuppressed()` hides the dock on the title screen only; it returns on `start()` and stays usable on the pause screen.

**Verified:** `npm run build` exit 0. `vite preview` :4173 with no backend: stage 1 / hud 15 / 2 canvases, boot card removed, badge OFFLINE, a real click on PLAY MISSION starts the mission (dock reappears, 143 FPS), console has no JS errors (only the browser's own `ERR_CONNECTION_REFUSED` network line for the absent :8000 API; it can't be suppressed from JS). Re-running the production bundle with `getContext('webgl*')` forced to `null` → "WebGL is unavailable" card, no blank screen. **Live after the Vercel redeploy:** bundle `index-sWnlKiV8.js`, stage 1 / hud 15 / 2 canvases, badge HOSTED, **0 console messages**.
**Not verified:** the bloom-failure fallback path (no way to force it on this GPU), and audio unlock by ear.

---

## Slice 4 — Deployment config + README  ✅ (2026-12-14)

### Files
- `frontend/vercel.json` — Vite framework, `npm ci` → `npm run build` → `dist`, SPA rewrite (except `/assets/`), immutable cache headers on hashed assets. Vercel project **Root Directory = `frontend`**; env `VITE_API_BASE=https://<render-service>.onrender.com`.
- `render.yaml` — Blueprint, one free Python web service: `pip install -r backend/requirements-hosted.txt`, `uvicorn backend.main:app --host 0.0.0.0 --port $PORT`, health check `/api/health`, `PYTHON_VERSION=3.11.9`, `LOCAL_INTEL_MODE=false`, and `DATABASE_URL` + `CORS_ORIGINS` as `sync: false` (set them in the dashboard). Without `DATABASE_URL`, the free tier's SQLite is wiped on every deploy.
- `README.md` — problem (GRAM 2019 AMR burden), game features, Mermaid architecture of both modes, the **real `docs/benchmarks.csv` table** plus the live in-game B=64 numbers, Windows 11 setup for Mode A / Mode B / tests, deploy steps, controls, honest notes (Claude Code AI-assisted development, PPO ≈ teacher, what's unverified, UHD vs Iris Xe), third-party license table.
- Requirements files were already pinned with `==` (hosted: 7 packages, zero ML; local: `-r hosted` + torch/openvino/nncf/onnx/numpy/psutil/gymnasium/websockets). Unchanged.

### Verified
- **Clean hosted start** (existing venv, `LOCAL_INTEL_MODE=false`, temp SQLite): `/api/health` → `{"status":"ok","mode":"hosted","engines":[]}`, `/api/benchmarks` → 8 rows, `POST /api/runs` → 201, leaderboard → 1 row.
- **Fresh-clone smoke check** (`git clone` of commit `5edce01` into scratch): `npm ci` + `npm run build` → exit 0 (same bundle hash as the working copy). A new venv with **only** `requirements-hosted.txt` → no `torch/openvino/nncf/onnx/stable_baselines3` installed. `pytest tests\test_api.py` → **24 passed**. uvicorn hosted start → health `hosted`, 8 benchmark rows.
- `frontend/vercel.json` parses as JSON.

### Not verified
- Real deploys to Render and Vercel (needs your accounts and a pushed remote). `render.yaml` was not run through Render's Blueprint validator.
- Note: the spec file is committed as `Claude.md` (it opens as CLAUDE.md on Windows' case-insensitive file system).

---

## polish-critique-2 — remaining critique flaws  ✅ (2026-12-14)

**Verify:** `npm --prefix frontend run build` → exit 0. Frontend-only.
- `Boss.ts`: perilous wind-ups vary (`PERIL_BASE 0.55` / `PERIL_HOLD 0.85` at 35%, "(HELD)" label; the sweep ring animates over `perilDur`). Combo → **mix-up thrust** feint (`FEINT_WINDUP 0.62`) after the 2nd blow: Vanguard 25%, Colossus Phase 2 22%.
- `types.ts` `glowMaterial(glow, opts, nearFade?)`: interleaved-gradient-noise dither discard by camera distance. Swarm meshes use `[2.2, 5.0]`.
- `ui/EndModal.ts`: `MIN_VERDICT_HITS = 15`. If one stance has > 85% of hits it gets a warning instead of stewardship praise.

**Verified live (pane visible, 1280×720):** Colossus Phase 2 over 20 s → 5 perilous attacks: 3 standard, 1 held, 1 mix-up feint. 2 `glow-fade` shader programs compiled, no shader or console errors (only the backend-offline probes). Pinned swarmers at 3–4 u from the camera render see-through, one at 7 u is solid. The end modal returns the right text for all 4 cases (3 hits / 93% one stance / balanced / 78% resisted). 128-agent stress test: 128 alive, 86 FPS.
**Not verified:** how held perilous attacks and feints feel by hand. The dither pattern was only seen in compressed screenshots.

---

## polish-critique — QA critique + top-5 fairness/readability fixes  ✅ (2026-12-14)

**Verify:** `npm --prefix frontend run build` → exit 0. The critique, with scores and evidence, is in `docs/GAMER_CRITIQUE.md` (overall 5.75/10 before fixes). Frontend-only; `/ws/swarm` contract, Intel Dashboard engines and 32/64/128 stress test unchanged.

### Fixes
1. **Parry cue rings no longer fill the screen** (`ParticleFX.cueEnd`): radius ≤ 0.075 × distance to camera, thinner ring.
2. **No silent, off-screen rear attacks** (`SwarmManager.update`): melee swarmers/elites may only start a swing inside ±105° of the player's facing. Close ones behind orbit toward the front. Swarmer wind-ups now play a soft `AudioSynth.swarmWindup` tick.
3. **I-frames during your own Deathblow / Severance** (`Player.resolve`): `lockT > 0 || ultPhase > 0` → `'evade'`.
4. **Tall-boss lock-on framing** (`GameEngine.computeCameraGoal`, new smoothed `camTall`): for the Colossus the boom pulls back about 3 u, the pivot and look target rise, and the shoulder offset widens. ☣ glyph clamped to `centerY + 2.2` (`Boss.render`).
5. **HUD collisions** (`HudOverlay`, `IntelDashboard.onVisibility`): the banner moved to `top-17%`, `text-4xl`, so it no longer sits over the player or reticle. The capture hint moved to `top-77%`. The controls card shows only while the dashboard is hidden with Tab (previously the two panels overlapped at 1280×720).
- Extra guard: `GameEngine.start()` hides any open start modal.

### Verified (browser pane visible, 1280×720)
Deathblow/Severance hits → `evade`, HP unchanged. 32-agent run over 6 s: **21 wind-ups started in front, 0 behind**. The Wave 2 cue ring is small and on the Vanguard blade. The Wave 3 locked frame shows the whole Colossus, head and crown included, with the glyph at y 5.5 in frame. The controls card is hidden while the dock is shown. 128-agent stress test: 128 alive, 87 FPS, attackers 3 → 2 after exit. Mission FPS 95–100. Console on the current load: only the expected backend-offline probes. One `setControlsVisible is not a function` came from a hot-reload *between* two edits (stale module) and does not occur on a clean load.

### Not fixed (listed in the critique)
Identical 0.55 s perilous wind-ups (no feints), no camera-occluder fade for swarmers near the lens, and the end-modal "stewardship" praise after very short runs.

---

## polish-bosses — Tighter duel swarms + signature boss moves  ✅ (2026-12-14)

**Verify:** `npm --prefix frontend run build` → exit 0, zero TypeScript errors. Frontend-only (`GameEngine.ts`, `SwarmManager.ts`, `Boss.ts`, `AudioSynth.ts`); `/backend`, `/ml`, `/ws/swarm` and the 32/64/128 stress test untouched.

### Swarms (deliberate dueling, not kiting)
- Wave 1: **9 stalkers (≤5 on field) + 1 Horned Elite**. Wave 2: **7 flankers + 4 spore-shooters** around the Vanguard duel. Wave 3: **no continuous spawns**; the Colossus summons a **9-pathogen pack at its Phase 2 transition** and an 8-pack only after that pack is cleared (20 s cooldown). Phase 1 has no summons.
- `SwarmManager.maxSwarmAttackers` = **2 during the mission**, 3 in the stress test (restored on MISSION/exit). Verified: 128 agents still spawn from `stressTest(128)`.

### Bio-Ronin Vanguard (assassin kit)
- **Lightning Step:** 0.36 s crouch + blade glint (ting) → blinks behind / beside the player (based on player facing, wall-aware) → one 0.44 s gold-telegraphed heavy slash; a deflect does **30% posture** ("CLANG! STEP READ").
- **Spore-Kunai Volley:** 3 amber needles 0.34 s apart (speed 17, slight lead). A deflect sends each one back at the Vanguard (`SwarmManager.bossAimHook`) for **20% posture** each.
- **Piercing Thrust:** ☣ → Mikiri = 35% posture + "PINNED" for a 1.9 s opening (was 1.4 s).

### MRSA-Omega Colossus
- Phase 1: slash → slash → **delayed heavy slam** (0.5 / 0.55 / **0.95 s**). Plates now **visibly tear off** and spin outward on an arc before bursting (1/3, 2/3, and the rest on the Deathblow).
- Phase 2: **4-hit accelerating flurry** (0.56 / 0.44 / 0.34 / 0.27 s; later deflects in the chain do more posture), **Leaping Shockwave Slam** (☣ 0.62 s, landing marker tracks you until the last 0.2 s; 7.5 u arc; a direct landing hit plus a 10 u ring; jump or dash to evade; then a **1.9 s "buried sword" punish window**), **Chromatic AMR Shield**: every **15 s** it re-tunes to the stance you are holding, so you have to swap. It flickers through all three colours for 2 s before each shift.
- New SFX: `glint`, `blink`, `kunai`, `leap`, `quake`, `chroma`.

### Verified in the browser pane (dev handle)
Wave totals [10, 11, 0]; blink moved the Vanguard 16 u to 2.9 u from the player and went into the blink slash; 3 kunai fired, and the aim hook returns the Vanguard's position; phase 2 → summon 9 → shield tuned to the held stance (CYAN); leap → airborne (y 5.9) → `leap_land`; plates 6 → 3. No console errors apart from the expected backend-offline probes.

### Not verified
- Hands-on feel and balance of the new moves (e.g. 3 reflected kunai = 60% of the Vanguard's posture). Sound only checked in code, not by ear.

---

## polish-1 — Grounded visuals, martial-arts animation, 2 bosses, 3 morphing arenas  ✅ (2026-12-14)

**Verify:** `cd frontend; npm run build` → exit 0, zero TypeScript errors. Frontend-only (`/backend`, `/ml`, `/ws/swarm` untouched).
Two polish specs were given; where they conflicted the later one won (restrained bloom, non-glowing katana).

### Look
- **Bloom** restrained: `UnrealBloomPass(strength 0.42, radius 0.35, threshold 0.72)`, still half-res, pixel ratio ≤ 1.5. All emissives, particles, rings, cues, reticles re-tuned so only accents/parry sparks glow; big AoE moments still duck bloom.
- **Player** (`Models.ts` `PlayerModel`): tapered beveled segments with real upper-arm→elbow→forearm and thigh→knee→shin chains, broad chest + layered plates, stance-coloured vents/spine, 3-layer o-sode pauldrons, 6 kusazuri waist plates, kabuto with flared neck guard, mask + optic slit and sharp kuwagata horns, 5-segment scarf, ground contact shadow + subtle stance ring. **Katana:** wrapped tsuka with bronze bands, bronze tsuba, habaki, 4-segment curved obsidian blade (`metalness .85 / roughness .25`) and only a razor-thin stance edge (`emissiveIntensity 0.9`).
- **Animation:** low chudan guard (knees ~15°, torso ~12° forward, two-handed — measured hand gap 0.20 u, blade 20° up toward the opponent's throat). Every slash drives hips + torso + shoulders through **coil → snap → follow-through** (25/30.5/44.5% of the swing = 0.09/0.11/0.16 s at Cyan: Cyan 0.36 s, Amber 0.50 s, Emerald 0.20 s, blade connects at 40%). Run with knee/elbow bends + hip sway, idle breathing, braced diagonal guard, front-foot lunge on attacks.
- **Slash trail:** translucent tapered ribbon (NormalBlending, alpha ≤ 0.32, muted stance tint, 10 frames, fast fade). Flat ground crescents removed.
- **Swarmers:** armored mantis (low thorax + abdomen, wedge head + optic slit, antennae, twin raptorial scythes whose edges glint gold on wind-up). Stalking motion (no bobbing, stride sway, coiled twist wind-up, lunge, deflect recoil). **Spore-shooters:** two counter-rotating toxin rings. **Elites:** low predatory stride, dark blades with thin glowing edges, floating mini posture bars. Instanced contact shadows under every pathogen.
- **Deflect:** 65 ms hit-stop, focused sharp gold spark sprays + small crisp star flash, gold screen-edge pulse, camera micro-kick, layered FM CLANG with a long high ringing tail.
- **Lock-on:** floating 3D diamond reticle (white outer, crimson inner, counter-rotating).

### Arenas (`Arena.ts`, 1.5 s morphs)
- **Vascular Chamber** (Wave 1): dark-slate floor, central dais lip + engraved ring, 8 flowing crimson arterial conduits, steel bio-rib arches with cyan veins, light shafts, cyan spores.
- **Synaptic Dojo** (Vanguard spawn): rib arches sink while 8 obsidian hexagonal torii-style monolith gates rise; muted gold/amber floor geometry, warm dusk fog, gold motes.
- **Necrotic Citadel** (Colossus spawn): 20 jagged basalt spires with crimson fissures, rising embers, crimson rim light, overhead spotlight on the dais.
- **Mood:** Colossus Phase 2 or any active AMR resistance ≥ 60% blends fog/rim toward crimson-violet.

### Bosses (`Boss.ts` — one class, `BossDef`, shared skeleton)
- **Bio-Ronin Vanguard** (~3.0 u, 1 Deathblow): drops in 10 s into Wave 2, fast 3-hit deflectable combo (0.42/0.48/0.58 s wind-ups, last = heavy overhead) + Perilous Thrust. **Wave 3 waits for the duel to end.**
- **MRSA-Omega Colossus** (~5.8 u, 2 Deathblows): ribcage core, floating dark-crown halo, 6 plates that **shatter as posture breaks** (1/3, 2/3, rest on the Deathblow), 5-unit greatsword with crimson edge. Phase 1: right cleave → left sweep → delayed overhead slam (0.5/0.55/0.7 s) + Thrust + Sweep. **Phase 2** (after 1st Deathblow): shockwave wall + swarm knockback + player knockback, crimson mood, summons, **4-hit combo** (0.42/0.45/0.5/0.62 s), **rotating AMR resistance aura** every 6 s.
- **Sekiro boss HUD:** nameplate, slim HP bar, prominent centre-filling posture bar, crimson Deathblow pips (1 or 2) that shatter (CSS) when a phase is lysed.

### Verified in the browser pane
- Chudan hand positions/blade direction measured; slash ribbon checked in slow-mo; Dojo morph + Vanguard lock-on; Citadel morph + Colossus + boss HUD; forced Phase 2: phase 2, pips [lit, shattered], plates 6→5 at 40% posture → 3 after Deathblow, mood 1.0, 4-hit combo, resist aura 1→2.
- **Perf (pane visible):** empty arena 143 FPS; **128 mantis swarmers 134.7 FPS avg, worst frame 20.7 ms**. (A hidden pane throttles to 30 FPS — not a regression.)
- **Found + fixed:** PowerShell `Get-Content`/`Set-Content` bulk edits had turned UTF-8 text into mojibake (the ☣ glyph rendered as "â˜£", "MRSA-Ω" etc.) in GameEngine.ts, SwarmManager.ts and Weapons.ts — repaired with a targeted cp1252→utf-8 re-decode; grep for `â|Ã|Â` is now clean.

### Not verified
- Hands-on feel of the new slash timings and the Vanguard duel; FPS on Intel UHD alone (this machine's pane GPU unknown).

---

## Slice 3 — Frontend WS Integration + Intel Dashboard + End Modal  ✅ (2026-12-13)

**Verify:** `cd frontend; npm run build` → exit 0. Hosted tests still 24 passed.
**Run the full local demo:**
```
$env:LOCAL_INTEL_MODE='true'; .venv\Scripts\python.exe -m uvicorn backend.main:app --port 8000
npm --prefix frontend run dev      # http://localhost:5173
```

### What exists
- `frontend/src/api/client.ts` — `getHealth / getLeaderboard / getBenchmarks / postRun` with timeouts; `API_BASE` = `VITE_API_BASE` or `http://localhost:8000`; `WS_URL` = `VITE_WS_URL` or derived `ws://…/ws/swarm`.
- `ai/IntelWebSocketSwarmProvider.ts` — sends the exact contract at the 20 Hz AI tick (one request in flight, 300 ms resend timeout), linearly interpolates each agent's action over one 50 ms tick so motion stays smooth at 60 FPS, reconnects with backoff (1→5 s). **Auto-fallback:** a `LocalHeuristicSwarmProvider` is ticked every time; if the socket is down or replies are > 500 ms old, `getAction` serves the heuristic.
- `GameEngine` probes `/api/health` on load: `local_intel` → swaps the swarm onto the Intel provider (default `openvino_cpu_int8`) and loads `/api/benchmarks`; unreachable → stays on the heuristic and re-probes every 4 s (start the backend after the page and it upgrades live); `hosted` → heuristic.
- `ui/IntelDashboard.ts` (right dock, **Tab** toggles): 4 engine pills (disabled + "Hosted Fallback Active" without local backend), 32/64/128 stress test + MISSION (resume waves), hero latency (colour Red > 40 / Amber 18–40 / Emerald < 18 ms), **speedup badge computed live** from this session's per-engine EMA at the same batch bucket once PyTorch has been sampled, otherwise from `docs/benchmarks.csv` labelled "offline bench"; 60-tick sparkline with threshold guides; Render FPS · AI Tick Hz · CPU % · device · "100% ON-DEVICE • OFFLINE READY". Hotkeys that work while the mouse is captured: **B** cycles engine, **N** cycles stress 32→64→128→mission.
- `ui/EndModal.ts` — Victory/Defeat **AMR clinical breakdown**: per-stance share of hits + peak resistance vs the 60% line, a verdict naming the over-used stance (MRSA analogy) or praising stewardship, GRAM 2019 AMR burden note; name entry → `POST /api/runs` (mode `hosted`/`local_intel`), top-15 leaderboard with the new run highlighted; offline state if the backend is unreachable. Name remembered in localStorage; game hotkeys suppressed while typing.
- `Weapons.peakPer / hitsPer` per-stance tracking; HUD AI label shows the live brain; old `HudOverlay.showEnd` removed.

### Verified in the browser pane against the real local backend (scratch DB)
- Health → `LOCAL INTEL MODE · LIVE`; 64-agent stress test driven by OpenVINO INT8 at a measured 20.1 Hz AI tick.
- **Live mid-combat engine switching through all 4 engines** (pills): served engine + device follow on the next tick, tick ≈ 20 Hz. With WebGL running on the same laptop, B=64 avg infer: PyTorch 9.35 ms · OV FP32 6.45 ms (1.4×) · OV FP16 UHD iGPU 5.32 ms (1.9×) · OV INT8 4.18 ms (2.1×) — the badge switched from "offline bench" to live numbers after PyTorch was sampled. (Lower than the idle `benchmarks.csv` speedups because the game shares the CPU/iGPU.)
- Killing the backend mid-game → badge "RECONNECTING · HEURISTIC FALLBACK", swarm keeps moving; restarting it → reconnects and goes live again by itself.
- Defeat → clinical breakdown rendered; submitted run saved and highlighted on the leaderboard (INTEL tag).
- Hosted fallback (no backend) shows disabled pills + "Hosted Fallback Active".

### Not verified
- A full human play-through of the mission against the RL swarm (balance/feel vs the heuristic).
- Dashboard clicks while the mouse is captured need Esc first (by design); B/N hotkeys cover the demo.

---

## Slice 2 — Local Intel WebSocket Server  ✅ (2026-12-13)

**Verify:**
- `$env:LOCAL_INTEL_MODE='true'; .venv\Scripts\python.exe -m pytest tests\test_ws_swarm.py -v` → **11 passed** (all 4 engines at B=64)
- `$env:LOCAL_INTEL_MODE='false'; .venv\Scripts\python.exe -m pytest tests -q` → 24 passed, WS file skipped
- Run: `$env:LOCAL_INTEL_MODE='true'; .venv\Scripts\python.exe -m uvicorn backend.main:app --port 8000`

### What exists
- `backend/intel_swarm.py` (imported only inside the `LOCAL_INTEL_MODE` guard): `mount(app)` adds **WS `/ws/swarm`**, `available_engines()` lists engines whose artifacts + device exist.
  - Engines built lazily on first use and cached: `pytorch_cpu`, `openvino_cpu_fp32`, `openvino_cpu_int8`, `openvino_igpu_fp16` (iGPU chosen by `DEVICE_TYPE == INTEGRATED` → GPU.0 UHD).
  - OpenVINO via `ov.AsyncInferQueue`, `PERFORMANCE_HINT=LATENCY`, `CACHE_DIR = ml/models/ov_cache` (override `OV_CACHE_DIR`).
  - Live switching per message (`"engine"`); omitting it keeps the last choice; unknown engine → `DEFAULT_ENGINE` (`openvino_cpu_int8`) + `"warning"`.
  - Per tick: NumPy `ml.grid_encoder.encode` (same math as training) → inference in a worker thread (`asyncio.to_thread`, global lock so engines don't fight over CPU/iGPU) → `actions [[id, move_x, move_z, aggression, dodge]]` + telemetry `infer_ms, encode_ms, batch_size, tick_fps, cpu_pct, engine, device` — all measured (`perf_counter`, `psutil.cpu_percent`, real inter-message interval).
  - Robustness: agents capped at 128 (IR range), bullets at 32, empty agents → `[]`, malformed JSON / bad shapes / non-finite values → `{"error": ...}` and the socket stays open.
- `tests/test_ws_swarm.py` — health lists 4 engines; per-engine B=64 contract (ids mapped back, actions in [-1,1], telemetry keys/values, iGPU never NVIDIA); cross-engine MAE vs PyTorch < 0.05; live switching on one socket; 128 cap + truncation; empty batch; unknown-engine fallback; malformed messages. Module auto-skips unless `LOCAL_INTEL_MODE=true` and models exist.
- `tests/test_api.py` hosted-mode health assertion now skips under local mode so the full suite runs in either mode.
- `backend/requirements-local.txt` + `websockets==17.4` — **uvicorn needs it to serve WS** (TestClient didn't reveal this; the live check did). Hosted list unchanged (no WS needed there).

### Measured
AsyncInferQueue split (1 vs 2 parallel requests, mean ms): CPU FP32 B64 2.06 vs 2.26, B128 3.26 vs 3.61 · CPU INT8 B64 1.10 vs 1.10, B128 1.61 vs 1.75 · iGPU FP16 B64 1.82 vs 3.31, B128 2.47 vs 3.68 → **1 request, no splitting** for every engine (`QUEUE_PLAN`).

Live uvicorn, real socket, B=64 at ~20 Hz (client-paced; tick_fps 18.1–18.3):

| Engine | infer ms | round-trip p50 ms |
|---|---:|---:|
| pytorch_cpu | 4.10 | 10.14 |
| openvino_cpu_fp32 | 3.01 | 8.28 |
| openvino_cpu_int8 | 1.98 | 7.44 |
| openvino_igpu_fp16 (UHD) | 2.34 | 7.63 |

`cpu_pct` is system-wide since the previous tick, so between 20 Hz ticks it reads low for OpenVINO (1–5%) and high for PyTorch (~70%, its thread pool spins).

### Next (Slice 3)
Frontend `IntelWebSocketSwarmProvider` speaks exactly this protocol: send `{engine, player, bullets, agents}` at 20 Hz, map `actions` by id (resist_type −1 = unmutated is already supported).

---

## Slice 1C — ML Policy + Training + OpenVINO + Benchmark  ✅ (2026-12-13)

**Reproduce (≈ 8 min total):**
```
.venv\Scripts\python.exe -m ml.train_rl          # BC + PPO on CUDA -> ml/models/swarm_policy.pt
.venv\Scripts\python.exe -m ml.export_openvino   # ONNX + IR FP32/FP16/INT8 + accuracy checks
.venv\Scripts\python.exe -m ml.benchmark         # -> docs/benchmarks.csv + Markdown table
```
Checks: `python ml/model.py` (354,180 params), `python ml/grid_encoder.py` (NumPy↔torch parity + timing), `python -m ml.env` (env speed + gym wrapper).

### Files
- `ml/model.py` — `SwarmSpatialPolicy` exactly per §7 (3 conv + 3 FC, Tanh) = **354,180 params**; `ValueNet` critic (training only).
- `ml/grid_encoder.py` — single source of truth for observations. NumPy `encode()` (server) + batched torch `encode_torch()` (training), parity **4.8e-7**. Ch0 player blob ∪ soft wall, ch1 threats swept 0–0.3 s, ch2 density of each agent's **24 nearest** allies; scalars per §7 (`resist_match` = resist ≥ 0 and == player stance).
- `ml/env.py` — `SwarmArenaVec` (E arenas × M agents in torch, 20 Hz, scripted T-Cell player with slash fronts + reflected bolts, shaped reward: approach, engagement ring, flank vs frontal cone, clumping, threat hits, suicide charges, aggression/dodge shaping) + `teacher_actions()` (vectorised port of the client heuristic) + `SwarmArenaGymEnv` (gymnasium.Env).
- `ml/train_rl.py` — BC (40k teacher-labelled samples, 25% exploratory steps) → PPO (GAE, clip 0.2, learnable σ, separate critic, small BC anchor), saves the better of BC/PPO by fixed-seed evaluation.
- `ml/export_openvino.py` — legacy TorchScript ONNX export (`dynamo=False`; torch 2.14 defaults to dynamo which needs onnxscript), opset 17, IR reshaped to batch **[1..128]**; FP32 saved with `compress_to_fp16=False` (OV saves FP16 by default!); NNCF INT8 with 200 real encoded arena batches; accuracy on 50 held-out batches.
- `ml/benchmark.py` — 20 warm-up + 200 timed sync inferences per engine at B=64/128, `perf_counter` latency, `psutil` CPU %, MAE vs PyTorch FP32 on the same batch. iGPU picked by `DEVICE_TYPE == INTEGRATED` → **GPU.0 (UHD)**, never GPU.1 (NVIDIA).
- `backend/requirements-local.txt` — pinned local stack (`-r requirements-hosted.txt` + torch 2.14.1+cu126, openvino 2026.5.1, nncf 3.5.0, onnx 1.23.2, numpy 2.4.6, psutil 7.2.2, gymnasium 1.4.0).
- `docs/train_log.json`, `docs/export_report.json` — copies of the measured training/export reports (models themselves stay gitignored in `ml/models/`).

### Measured results (this laptop)
Training (RTX 3050, 411 s total; BC 15 s, PPO 80 iterations / 5.2 M transitions in 350 s). Fixed-seed eval, reward/step:
teacher **+0.0006**, BC **−0.0164**, PPO **−0.0018** (chosen). PPO: in-ring 0.198 (teacher 0.213), clump 0.51 (0.43), suicide-charge 0.033 (0.041), hits 9.5 / 1k agent-steps (7.9). Honest read: PPO recovers almost all of the teacher's quality from a BC start and charges less suicidally, but is not yet better than the scripted teacher; BC val MSE plateaus ≈ 0.05 (teacher's ±1 dodge flag is discontinuous).

Export: PyTorch vs OV FP32 max |Δ| 4.1e-6 · FP16 MAE 7.7e-5 · **INT8 MAE mean 0.0083, worst batch 0.0198 (< 0.05 ✅)** · sizes FP32 1.40 MB / FP16 0.72 MB / INT8 0.39 MB.

| Engine | B | Mean ms | P95 ms | Agents/s | Speedup | CPU % |
|---|---:|---:|---:|---:|---:|---:|
| pytorch_cpu | 64 | 3.876 | 4.428 | 16,510 | 1.00× | 79.9 |
| openvino_cpu_fp32 | 64 | 1.951 | 2.879 | 32,811 | 1.99× | 62.0 |
| openvino_cpu_int8 | 64 | 1.196 | 1.531 | 53,490 | 3.24× | 20.6 |
| openvino_igpu_fp16 (UHD) | 64 | 1.690 | 2.014 | 37,878 | 2.29× | 15.7 |
| pytorch_cpu | 128 | 6.209 | 6.947 | 20,617 | 1.00× | 79.1 |
| openvino_cpu_fp32 | 128 | 3.452 | 4.242 | 37,081 | 1.80× | 52.4 |
| openvino_cpu_int8 | 128 | 1.919 | 2.878 | 66,705 | 3.24× | 25.4 |
| openvino_igpu_fp16 (UHD) | 128 | 2.168 | 2.467 | 59,029 | 2.86× | 17.2 |

Encoder (NumPy, this CPU): B=64 ≤ 1.0 ms and B=128 ≤ 1.95 ms with ≤ 8 threats; worst case B=128 × 32 threats = 5.3 ms.

### Notes for Slice 2
- Use `ml.grid_encoder.encode(player, bullets, agents)` verbatim; map actions straight back by agent id.
- CPU % is system-wide `psutil.cpu_percent()` over the timed window (includes other processes).
- Compile GPU with `CACHE_DIR = ml/models/ov_cache` (first GPU compile is slow; cached after).

---

## Slice 1B — Hosted-safe Backend + DB  ✅ (2026-12-13)

**Verify:** `$env:LOCAL_INTEL_MODE='false'; .venv\Scripts\python.exe -m pytest tests\test_api.py -v` → **24 passed**, exit 0.
Run server: `.venv\Scripts\python.exe -m uvicorn backend.main:app --port 8000`

### What exists
- `backend/requirements-hosted.txt` — 7 pinned packages, zero ML: fastapi 0.168.0, uvicorn 0.56.0, SQLAlchemy 2.1.10, psycopg[binary] 3.3.10, pydantic 2.14.4, pytest 9.2.0, httpx 0.29.0.
- `backend/db.py` — SQLite at `backend/immune_zero.db` by default (gitignored, offline-capable); `DATABASE_URL` → Postgres with `postgres://`/`postgresql://` normalised to `postgresql+psycopg://`, small pool for Neon/Supabase. `configure(url)` lets tests isolate a temp DB.
- `backend/models.py` — `RunRecord` ORM (`runs` table, indexed score, UTC `created_at`); `RunCreate` (strict: extra fields rejected, name 1–24 visible chars with whitespace/control chars cleaned, score 0–10M, duration 0–3600, peak 0–100, mode `hosted|local_intel`), `RunOut`, `HealthOut`.
- `backend/main.py` — `GET /api/health`, `POST /api/runs` (201), `GET /api/leaderboard` (top 15, score desc, ties by earliest), `GET /api/benchmarks` (parses `docs/benchmarks.csv`, `[]` if missing; `BENCHMARKS_CSV` env override). CORS from `CORS_ORIGINS` (default Vite dev origins). `intel_swarm` is imported **only** inside `if os.getenv("LOCAL_INTEL_MODE", "false").lower() == "true":` and is expected to expose `mount(app)` + `available_engines()` (Slice 2).
- `pytest.ini` (repo-root `pythonpath`), `tests/test_api.py` — health, run round-trip, name cleaning, 10 invalid-body cases, leaderboard ordering/limit/ties, persistence, benchmarks missing + parsed, CORS allow/deny, and hosted-safety guards (no ML packages in requirements, all pinned, < 10; clean-interpreter import loads no ML module; intel import sits inside the guard).
- Live smoke on uvicorn (temp SQLite): health/post/leaderboard/benchmarks all correct.

### Notes
- `LOCAL_INTEL_MODE=true` will fail to import until Slice 2 adds `backend/intel_swarm.py`.
- Starlette prints a deprecation warning about `httpx` in TestClient — harmless for now.
- Frontend `api/client.ts` is not wired yet (Slice 3).

---

## Slice 1A.3 — Combat feel, crowd control, audio, Phage Severance  ✅ (2026-12-13)

**Verify:** `cd frontend; npm run build` → exit 0, zero TypeScript errors.

### Parry (Sekiro feel)
- RMB instantly cancels any slash / whirlwind wind-up or recovery into guard (never locked out).
- Perfect-deflect window **240 ms** (Emerald 280 ms), **200° frontal arc**; anti-mash penalty kept.
- **Parry cues** (`ParticleFX.cue`): shrinking gold ring on the attacker's weapon starting 0.45 s before impact — swarmers, elites, and the boss's cleaver hand.
- Deflect: 60 ms hit-stop, radial gold spark fountain + ring, camera micro-kick, attacker recoils 0.5 s with 1.35× deflect posture; spore bolts still reflect.
- **Breath of Life:** every Lysis Deathblow heals +15 (boss phases included).

### Sword weight & boss duel
- Combo lunge-steps raised (6.5 / 8.5 / 4.5); slash 3 is now a heavy horizontal (twist + follow-through) instead of a full spin; 28-sample ribbon trail starting at the tsuba; swarmers hit are knocked back 10 u/s and interrupted (even mid-strike).
- MRSA-Ω combo = **right slash (0.5 s wind-up) → 0.55 s → left slash → 0.7 s → heavy overhead cleave** (measured 0.51 / 0.56 / 0.71 s). Heavy cleave hits harder; deflecting it rocks the boss back 0.5 s. Thrust (Mikiri) and sweep (Jump) unchanged.

### Crowd control
- **Attack-token pacing:** max 3 swarmers in wind-up/strike at once (verified: max 3 of 128 over 3 s); token-less swarmers inside 3.4 u circle outward.
- **R — Cytokine Shockwave (8 s):** cyan 3D wall r=9, knockback, vaporizes enemy spores, AoE posture, boss posture.
- **C — Phage Whirlwind (6 s):** 0.5 s double 360° spin, two full-circle cuts (r 4.4) with stance-coloured trail.
- HUD bottom-centre: [R] icon · posture + Bio-Resolve · [C] icon with conic cooldown sweeps.

### Phage Severance (X)
- `Weapons.resolve` (0–100) gains only from skill: deflect +18, Mikiri +25, air slam +25, deathblow +30, unresisted slash +5. `Weapons.harmony` = stances that landed hits this cycle; **needs 100% AND 2+ stances**.
- 0.25 s real-time charge at 0.35× with katana raised (tri-colour blade), micro push-in; then 360° true-damage blast r=12 (swarm: 140 HP / 220 posture through any shield; boss: 150 HP, +40% posture, 1.5 s stun or posture break), vaporizes spores, **all AMR meters −35%**, 3 coloured walls + rings + spiral light pillars, sub-bass drop + triple-harmonic FM chime. Resolve + harmony reset after use.
- HUD: `[X] PHAGE SEVERANCE` bar with Cyan/Amber/Emerald harmony pips; gold pulse + "READY" when both gates are met (plus chime + banner on becoming ready).

### Audio
- `AudioSynth.installUnlock()` creates/resumes the context on the first `pointerdown`/`keydown` anywhere (verified `running` after first click). `M` toggles mute; top-right speaker button + volume slider.
- New/rewritten voices: whoosh, flesh/chitin hit, FM deflect CLANG, resisted thud, perilous sting, Mikiri bass boom (soft-clipped), deathblow shatter, shockwave, whirlwind, dash, Severance charge/release.

### Fixes found while verifying
- Severance used the low deathblow camera → blast walls crossed the lens (white-out). Now a high micro push-in; light pillars skip the camera's spot; short bloom-duck on Severance/Shockwave; mass kills share the particle budget; hit flash softened.
- X press during hit-stun was lost → ultimate input buffered 0.4 s.
- Bottom-centre cluster was covered by side panels on narrow viewports → raised z-order; controls card hides below 1150 px.

### Not verified
- Sound by ear (only that the context runs); hands-on feel of the 240 ms window/cue timing; FPS on Intel UHD alone.

---

## Slice 1A.2 — Third-person camera + articulated models  ✅ (2026-12-13)

**Verify:** `cd frontend; npm run build` → exit 0, zero TypeScript errors.

### What changed (all gameplay / AMR / SwarmProvider interfaces unchanged)
- **Camera (`GameEngine.ts`)**: over-the-shoulder chase cam — FOV 58, boom 8.5, height 3.4, right shoulder 0.8, look-ahead at y 1.6. Pointer Lock on canvas click / Begin / Resume; Esc releases the cursor → auto-pause with a RESUME button. Mouse orbit yaw/pitch. **Lock-on `F` / middle-click** (boss first, else best enemy in view; hops to the next target when one dies; auto-locks the boss on spawn). FOV punch 58→65 on dash + Mikiri, pull-back recoil on deflect/guard, low-angle close zoom on deathblows.
- **Movement (`Player.ts`)**: WASD is camera-relative; attacks/guard face the camera (or lock target); free running faces the move direction. `Player.update` signature is now `(dt, input, camYaw, lockYaw|null, stance, tryDeathblow)`.
- **`game/Models.ts` (new)**: `PlayerModel` (~2.0 u cyber-samurai: tapered slate torso, stance-coloured spine core, pauldrons, kabuto helmet + optic slit, articulated arms/legs with run stride / dash lean / jump tuck, 3-segment velocity-lagged energy scarf, 2.5 u Phage-Katana with `BladeTrail` ribbon, 3 slash arcs — diagonal, rising cleave, 360° spin finisher — and a diagonal cross-chest guard with gold parry flare); merged-geometry swarmer (~1.7 u spiked stalker, twin scythes) and spore-shooter for `InstancedMesh`; `EliteRig` (~2.5 u horned blade-pathogen, blade raised overhead during the 0.42 s telegraph).
- **Swarm (`SwarmManager.ts`)**: vertex-coloured merged geometries (dark chitin vs glowing parts take the instance tint), wind-up rear-back / strike lunge tilt; up to 4 elites drawn with `EliteRig`, overflow falls back to an instanced elite mesh. New lock helpers `findLockTarget / isAlive / idOf / centerY`.
- **Boss (`Boss.ts`)**: ~5.5 u biomechanical colossus — legs, ribcage rings around a glowing core, crown, claw arm, massive energy cleaver whose edge carries the telegraph colour; per-state poses (overhead + side combo, drawn-back thrust, crouched 360° sweep, summon, kneeling stagger, collapse). 6 plates now orbit at chest height.
- **Environment**: 12 translucent bio-vascular pillars with glowing veins + bulbs, 6 membrane arches, dark outer tissue ground to r=160, 9 distant giant cells in fog, `FogExp2(0.018)` (floor shader fogs to match), GPU-animated spore points (900). PixelRatio ≤1.5 and half-res bloom kept.
- The top-down ground crescent is now a faint reach hint; the katana ribbon trail carries the slash read.

### Verified in browser pane
- No console errors; scripted checks: guard pose blade up-left across the chest with the hand on the right; slash + trail in slow-mo; boss lock-on held through intro; boss cycles idle/combo windup/strike/recover with lock framing.
- Stress test 128 swarmers: **142.8 FPS avg, worst frame 14.1 ms** over 5 s (pane at display cap; GPU used by the pane not confirmed — must re-measure on Intel UHD only).
- **Not verified:** pointer-lock mouse-look by hand (synthetic events can't drive it), feel/sensitivity, a full human play-through.

---

## Slice 1A — Three.js Sekiro-style Combat Game  ✅ (2026-12-13)

**Verify:** `cd frontend; npm run build` → exit 0 (tsc strict + vite). Dev server: `npm --prefix frontend run dev` → http://localhost:5173 (also `.claude/launch.json` → `frontend-dev`).

**Stack (pinned exact):** three `0.187.0`, @types/three `0.187.0`, vite `8.4.2`, typescript `7.0.2`, tailwindcss + @tailwindcss/vite `4.3.5`.

### What exists
- `game/GameEngine.ts` — scene, half-res `UnrealBloomPass(0.9, 0.4, 0.22)`, radial shader floor, action camera `(0,26,22)` FOV 48 with lock-on tilt, deathblow zoom, directional shake, hit-stop / slow-mo, 3-wave mission timeline, `stressTest(n)` hook, Esc pause.
- `game/Player.ts` — WASD, 3/2/4-hit stance combos, RMB deflect (180 ms, Emerald 220 ms, anti-mash penalty) / held guard (fills posture, guard break), Shift Mikiri dash (0.20 s i-frames), Space jump (0.45 s) + LMB plunge slam.
- `game/Weapons.ts` — the 3 Phage-Blade stances + AMR meters (+2.2/hit, −3.5 %/s others, ≥60 % → resisted: posture ×0.3 / HP ×0.6; other stance vs mutated → EFFECTIVE ×1.25 posture). Mutations dormant in Wave 1, active from Wave 2.
- `game/SwarmManager.ts` — SoA typed arrays, one `InstancedMesh` per type (Swarmer / Elite / Spore-Shooter) + aura, reticle, bolt meshes; telegraphed 0.42 s white-gold wind-ups, Elite ☣ perilous thrust, deflectable/reflectable spore-bolts, posture break → deathblow, max 3 simultaneous attackers.
- `game/Boss.ts` — MRSA-Ω, 2 deathblow phases, 6 orbiting plates (3 shatter per phase), 3-hit rhythmic combo (4 in phase 2), Perilous Thrust (Mikiri), Perilous Sweep (Jump), summons, AMR adaptation.
- `ai/SwarmProvider.ts` + `LocalHeuristicSwarmProvider.ts` — provider ticks at 20 Hz on the exact `/ws/swarm` observation shape; SwarmManager smooths to frame rate.
- `game/AudioSynth.ts` (all procedural), `game/ParticleFX.ts` (instanced, swap-remove), `ui/HudOverlay.ts` (HP, Sekiro posture bar, 3 AMR bars, boss bar + phase nodes, floating text, banners, start / pause / minimal end screen).

### Verified in browser (built-in pane, this laptop)
- No console errors. Slashes register hits, score, AMR meter rises.
- Scripted checks via dev handle `window.__immune`: perfect deflect → `deflect`, late guard → `guard`, no guard → `hit`, dash into thrust → `mikiri`, jump vs sweep → `evade`, grounded vs sweep → `hit`; boss cycles combo/thrust/sweep/recover; deathblow #1 → phase 2, deathblow #2 → victory end screen.
- Stress test 128 agents: 142.6 FPS measured over 4 s (pane capped at display refresh; GPU used by the pane not confirmed — re-measure on Iris Xe-only for the demo).
- **Not done:** a full human 60 s hands-on play session (needs you on mouse + keyboard), balance tuning.

### Design decisions (resolving §5 ambiguities)
- `E` is contextual: Deathblow when a posture-broken target is in reach, otherwise next stance. `Q` = previous stance. `F` toggles boss lock-on (auto-on when the boss spawns).
- WS contract unchanged: `bullets` slot now carries **threats** — active slash fronts + reflected bolts `[x,z,vx,vz]`. `resist_type` is **−1 when unmutated** (Slice 2 encoder must handle −1).
- Action vector (4 × Tanh): `[move_x, move_z, aggression, dodge]`. Attack timing/telegraphs stay client-side so parry windows are frame-exact regardless of AI latency.
- `Weapons.ts` keeps its filename but now holds stances + AMR + slash crescents (no projectiles).
- `HudOverlay.showEnd` is a stand-in; Slice 3's `EndModal.ts` replaces it.

---

## Slice 0 — Scaffold & Hardware Check  ✅ (2026-12-13)

**Verify:** `.venv\Scripts\python.exe ml\check_intel_env.py` → `RESULT: PASS`, exit 0.

### Done
- Project-local git repo initialised in `immune-zero-3d/` (the only pre-existing repo was rooted at `C:\Users\Prateek`, so it was not used).
- Folder tree from CLAUDE.md §3 (`docs/`, `frontend/src/{game,ai,ui,api}`, `backend/`, `ml/models/`, `tests/`).
- `.gitignore` (venv, `.env`, SQLite, `ml/models/*` weights, `ov_cache/`, `node_modules/`, `dist/`).
- `.env.example` (`LOCAL_INTEL_MODE`, `DATABASE_URL`, `CORS_ORIGINS`, `DEFAULT_ENGINE`, `OV_CACHE_DIR`, Vite vars).
- `ml/check_intel_env.py` — Python, CPU/psutil, Torch + real CUDA matmul, OpenVINO devices + capabilities, NNCF.
- CLAUDE.md §5 replaced with the Sekiro-style melee combat spec.

### Measured environment (real output)
| Component | Value |
|---|---|
| Python | 3.11.9 (`.venv`) |
| CPU | 12th Gen Intel Core i5-12500H, 12 physical / 16 logical, 15.6 GiB RAM |
| torch | `2.14.1+cu126`, CUDA 12.6, RTX 3050 Laptop 4 GiB — matmul OK |
| openvino | `2026.5.1` — devices `CPU`, `GPU.0`, `GPU.1` |
| nncf | `3.5.0` |
| numpy / psutil | `2.4.6` / `7.2.2` |

Pins for `requirements-local.txt` (Slice 4): `torch==2.14.1` (index `https://download.pytorch.org/whl/cu126`), `openvino==2026.5.1`, `nncf==3.5.0`, `numpy==2.4.6`, `psutil==7.2.2`.

### ⚠ Notes for next slices
- **OpenVINO `GPU` is ambiguous on this laptop:** `GPU.0` = Intel UHD Graphics (iGPU), `GPU.1` = NVIDIA RTX 3050 (dGPU). The `openvino_igpu_fp16` engine **must** compile on `GPU.0` (or pick the device whose `DEVICE_TYPE` is integrated), never bare `"GPU"`, or the demo could silently run on NVIDIA.
- Windows/OpenVINO report the iGPU as **"Intel UHD Graphics"**, not "Iris Xe" (typical with single-channel RAM). Dashboard device label should display the real `FULL_DEVICE_NAME`, not a hardcoded "Iris Xe".
- Open design questions from new §5: `E` is bound to both stance-cycle and Deathblow; Section 3 `Weapons.ts` still describes projectiles; WS `bullets` / grid Ch 1 threat map need a melee interpretation (plan: feed slash arcs + reflected spore-bolts into the same slot).

### Next
Slice 1A (frontend game), 1B (hosted backend), 1C (ML pipeline) — independent, can run in parallel.
