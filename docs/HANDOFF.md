# HANDOFF — Immune Zero 3D

Updated after every slice. Newest entry on top.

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
