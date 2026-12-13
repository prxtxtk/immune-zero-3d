"""Ego-centric tactical grid encoder — the single source of truth for policy observations.

Contract input (WS /ws/swarm, CLAUDE.md §6):
  player  [x, z, vx, vz, active_stance]
  bullets up to 32 threats [x, z, vx, vz]   (melee: slash fronts + reflected spore-bolts)
  agents  [id, x, z, vx, vz, hp, resist_type]  (resist_type = -1 when unmutated)

Output per agent:
  grid    (3, 16, 16) world-aligned patch spanning ±14 units around the agent (cell = 1.75 u)
          ch0 player gaussian blob ∪ soft arena-wall mask
          ch1 incoming threat map (positions swept 0–0.3 s along their velocity)
          ch2 neighbouring ally density (self excluded)
  scalars (8,) [rel_player_dx/28, rel_player_dz/28, dist/28, hp/100, resist_match, vx/10, vz/10, 1]

Two implementations share every constant:
  encode()          NumPy, used by the local inference server (fully vectorised; separable gaussians)
  encode_torch()    batched torch (E arenas × M agents), used on CUDA for training
`python ml/grid_encoder.py` checks NumPy↔torch parity and times B=64/128.
"""

from __future__ import annotations

import time
from collections.abc import Sequence

import numpy as np

ARENA_RADIUS = 28.0
HALF = 14.0
N = 16
CELL = 2 * HALF / N  # 1.75
OFFSETS = ((np.arange(N, dtype=np.float32) + 0.5) * CELL - HALF).astype(np.float32)
SIGMA_PLAYER = 1.6
SIGMA_POINT = 1.1
THREAT_TIMES = np.array([0.0, 0.1, 0.2, 0.3], dtype=np.float32)
THREAT_WEIGHTS = np.array([1.0, 0.8, 0.6, 0.4], dtype=np.float32)
MAX_THREATS = 32
# ally density uses each agent's K nearest neighbours (density saturates at CH2_CLIP anyway) -> O(n·K) not O(n²)
MAX_NEIGHBORS = 24
CH1_CLIP = 2.0
CH2_CLIP = 3.0


EXP_FLOOR = -30.0  # exp(-30) ≈ 1e-13: keeps far points out of the (very slow) denormal float range


def _g1d(d: np.ndarray, sigma: float) -> np.ndarray:
    """1-D gaussian of offsets vs displacement d: (...,) -> (..., 16)."""
    arg = OFFSETS - d[..., None].astype(np.float32, copy=False)
    np.multiply(arg, arg, out=arg)  # in-place square (np.power is a slow generic path)
    arg *= np.float32(-1.0 / (2.0 * sigma * sigma))
    np.maximum(arg, np.float32(EXP_FLOOR), out=arg)
    return np.exp(arg, out=arg)


def encode(
    player: Sequence[float],
    bullets: Sequence[Sequence[float]],
    agents: Sequence[Sequence[float]] | np.ndarray,
) -> tuple[np.ndarray, np.ndarray]:
    """NumPy encoder. Returns grid (n,3,16,16) float32 and scalars (n,8) float32."""
    A = np.asarray(agents, dtype=np.float32).reshape(-1, 7)
    n = A.shape[0]
    grid = np.zeros((n, 3, N, N), dtype=np.float32)
    scal = np.zeros((n, 8), dtype=np.float32)
    if n == 0:
        return grid, scal
    px, pz = float(player[0]), float(player[1])
    stance = int(player[4])
    ax, az = A[:, 1], A[:, 2]

    # ch0: player blob ∪ wall mask
    dxp = px - ax
    dzp = pz - az
    gx = _g1d(dxp, SIGMA_PLAYER)
    gz = _g1d(dzp, SIGMA_PLAYER)
    blob = gz[:, :, None] * gx[:, None, :]
    wx = ax[:, None] + OFFSETS
    wz = az[:, None] + OFFSETS
    r = np.sqrt(wz[:, :, None] ** 2 + wx[:, None, :] ** 2)
    wall = np.clip(r - (ARENA_RADIUS - 0.5), 0.0, 1.0)
    grid[:, 0] = np.maximum(blob, wall)

    # ch1: threats swept along velocity
    B = np.asarray(bullets, dtype=np.float32).reshape(-1, 4)[:MAX_THREATS]
    if B.shape[0] > 0:
        tx = (B[:, 0:1] + B[:, 2:3] * THREAT_TIMES).reshape(-1)  # (P,)
        tz = (B[:, 1:2] + B[:, 3:4] * THREAT_TIMES).reshape(-1)
        w = np.tile(THREAT_WEIGHTS, B.shape[0])  # (P,)
        gxt = _g1d(tx[None, :] - ax[:, None], SIGMA_POINT) * w[None, :, None]  # (n,P,16)
        gzt = _g1d(tz[None, :] - az[:, None], SIGMA_POINT)
        grid[:, 1] = np.clip(np.matmul(gzt.transpose(0, 2, 1), gxt), 0.0, CH1_CLIP)

    # ch2: ally density from the K nearest neighbours (self excluded)
    if n > 1:
        ddx = ax[None, :] - ax[:, None]  # (n,n): [self, other]
        ddz = az[None, :] - az[:, None]
        d2 = ddx * ddx + ddz * ddz
        np.fill_diagonal(d2, np.inf)
        k = min(MAX_NEIGHBORS, n - 1)
        nb = np.argpartition(d2, k - 1, axis=1)[:, :k] if k < n - 1 else np.argsort(d2, axis=1)[:, :k]
        rows = np.arange(n)[:, None]
        gxa = _g1d(ddx[rows, nb], SIGMA_POINT)  # (n,k,16)
        gza = _g1d(ddz[rows, nb], SIGMA_POINT)
        grid[:, 2] = np.clip(np.matmul(gza.transpose(0, 2, 1), gxa), 0.0, CH2_CLIP)

    dist = np.sqrt(dxp * dxp + dzp * dzp)
    resist = A[:, 6].astype(np.int32)
    scal[:, 0] = dxp / ARENA_RADIUS
    scal[:, 1] = dzp / ARENA_RADIUS
    scal[:, 2] = dist / ARENA_RADIUS
    scal[:, 3] = A[:, 5] / 100.0
    scal[:, 4] = ((resist >= 0) & (resist == stance)).astype(np.float32)
    scal[:, 5] = A[:, 3] / 10.0
    scal[:, 6] = A[:, 4] / 10.0
    scal[:, 7] = 1.0
    return grid, scal


# ------------------------------------------------------------------ torch (training)


def encode_torch(player, threats, tmask, agents, amask):  # type: ignore[no-untyped-def]
    """Batched torch encoder (same math as `encode`).

    player (E,5)  threats (E,T,4)  tmask (E,T) bool  agents (E,M,7)  amask (E,M) bool
    -> grid (E*M,3,16,16), scalars (E*M,8). Rows for masked-out agents are garbage; ignore them.
    """
    import torch

    dev = agents.device
    E, M, _ = agents.shape
    off = torch.as_tensor(OFFSETS, device=dev)
    tt = torch.as_tensor(THREAT_TIMES, device=dev)
    tw = torch.as_tensor(THREAT_WEIGHTS, device=dev)

    def g1d(d: torch.Tensor, sigma: float) -> torch.Tensor:
        return torch.exp(torch.clamp(-((off - d.unsqueeze(-1)) ** 2) / (2.0 * sigma * sigma), min=EXP_FLOOR))

    ax = agents[..., 1]
    az = agents[..., 2]
    px = player[:, 0:1]
    pz = player[:, 1:2]
    dxp = px - ax  # (E,M)
    dzp = pz - az
    blob = g1d(dzp, SIGMA_PLAYER).unsqueeze(-1) * g1d(dxp, SIGMA_PLAYER).unsqueeze(-2)  # (E,M,16,16)
    wx = ax.unsqueeze(-1) + off
    wz = az.unsqueeze(-1) + off
    r = torch.sqrt(wz.unsqueeze(-1) ** 2 + wx.unsqueeze(-2) ** 2)
    wall = torch.clamp(r - (ARENA_RADIUS - 0.5), 0.0, 1.0)
    ch0 = torch.maximum(blob, wall)

    T = threats.shape[1]
    if T > 0:
        tx = (threats[..., 0:1] + threats[..., 2:3] * tt).reshape(E, -1)  # (E,P)
        tz = (threats[..., 1:2] + threats[..., 3:4] * tt).reshape(E, -1)
        w = (tw.repeat(T).unsqueeze(0) * tmask.repeat_interleave(len(THREAT_TIMES), dim=1).float())  # (E,P)
        gxt = g1d(tx.unsqueeze(1) - ax.unsqueeze(2), SIGMA_POINT) * w.unsqueeze(1).unsqueeze(-1)  # (E,M,P,16)
        gzt = g1d(tz.unsqueeze(1) - az.unsqueeze(2), SIGMA_POINT)
        ch1 = torch.clamp(torch.matmul(gzt.transpose(-1, -2), gxt), 0.0, CH1_CLIP)
    else:
        ch1 = torch.zeros_like(ch0)

    ddx = ax.unsqueeze(1) - ax.unsqueeze(2)  # (E,M,M): [e, self, other]
    ddz = az.unsqueeze(1) - az.unsqueeze(2)
    d2 = ddx * ddx + ddz * ddz
    invalid = (~amask).unsqueeze(1) | torch.eye(M, dtype=torch.bool, device=dev).unsqueeze(0)
    d2 = d2.masked_fill(invalid, float("inf"))
    k = max(1, min(MAX_NEIGHBORS, M - 1))
    nd2, nb = torch.topk(d2, k, dim=-1, largest=False)  # K nearest valid neighbours
    valid = torch.isfinite(nd2).float().unsqueeze(-1)
    gxa = g1d(torch.gather(ddx, -1, nb), SIGMA_POINT) * valid
    gza = g1d(torch.gather(ddz, -1, nb), SIGMA_POINT)
    ch2 = torch.clamp(torch.matmul(gza.transpose(-1, -2), gxa), 0.0, CH2_CLIP)

    grid = torch.stack([ch0, ch1, ch2], dim=2).reshape(E * M, 3, N, N)
    dist = torch.sqrt(dxp * dxp + dzp * dzp)
    stance = player[:, 4:5].round()
    resist = agents[..., 6].round()
    scal = torch.stack(
        [
            dxp / ARENA_RADIUS,
            dzp / ARENA_RADIUS,
            dist / ARENA_RADIUS,
            agents[..., 5] / 100.0,
            ((resist >= 0) & (resist == stance)).float(),
            agents[..., 3] / 10.0,
            agents[..., 4] / 10.0,
            torch.ones_like(dist),
        ],
        dim=-1,
    ).reshape(E * M, 8)
    return grid, scal


# ------------------------------------------------------------------ self-check


def random_scene(rng: np.random.Generator, n_agents: int, n_threats: int) -> tuple[list[float], np.ndarray, np.ndarray]:
    ang = rng.uniform(0, 2 * np.pi)
    rad = rng.uniform(0, 20)
    player = [rad * np.cos(ang), rad * np.sin(ang), rng.normal(0, 4), rng.normal(0, 4), float(rng.integers(0, 3))]
    a_ang = rng.uniform(0, 2 * np.pi, n_agents)
    a_rad = np.sqrt(rng.uniform(0, 1, n_agents)) * 26
    agents = np.stack(
        [
            np.arange(n_agents, dtype=np.float32),
            a_rad * np.cos(a_ang),
            a_rad * np.sin(a_ang),
            rng.normal(0, 4, n_agents),
            rng.normal(0, 4, n_agents),
            rng.uniform(5, 100, n_agents),
            rng.integers(-1, 3, n_agents).astype(np.float32),
        ],
        axis=1,
    ).astype(np.float32)
    threats = np.stack(
        [
            player[0] + rng.normal(0, 3, n_threats),
            player[1] + rng.normal(0, 3, n_threats),
            rng.normal(0, 15, n_threats),
            rng.normal(0, 15, n_threats),
        ],
        axis=1,
    ).astype(np.float32)
    return player, threats, agents


def _self_check() -> None:
    rng = np.random.default_rng(0)
    player, threats, agents = random_scene(rng, 48, 9)
    g, s = encode(player, threats, agents)
    try:
        import torch

        gt, st = encode_torch(
            torch.tensor([player], dtype=torch.float32),
            torch.tensor(threats[None]),
            torch.ones(1, len(threats), dtype=torch.bool),
            torch.tensor(agents[None]),
            torch.ones(1, len(agents), dtype=torch.bool),
        )
        print(f"parity numpy vs torch: grid max|Δ| = {np.abs(gt.numpy() - g).max():.2e}, scalars max|Δ| = {np.abs(st.numpy() - s).max():.2e}")
    except ImportError:
        print("torch not installed: parity check skipped")
    for b in (32, 64, 128):
        for nt in (4, 8, 32):
            player, threats, agents = random_scene(rng, b, nt)
            encode(player, threats, agents)
            t0 = time.perf_counter()
            reps = 50
            for _ in range(reps):
                encode(player, threats, agents)
            print(f"encode B={b:3d} threats={nt:2d}: {(time.perf_counter() - t0) / reps * 1000:.2f} ms")


if __name__ == "__main__":
    _self_check()
