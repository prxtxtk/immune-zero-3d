# HANDOFF — Immune Zero 3D

Updated after every slice. Newest entry on top.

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
