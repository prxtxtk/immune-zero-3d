# HANDOFF — Immune Zero 3D

Updated after every slice. Newest entry on top.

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
