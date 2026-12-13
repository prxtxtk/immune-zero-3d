"""Fast batched combat-arena environment for training the swarm policy.

`SwarmArenaVec` simulates E arenas × M pathogen agents entirely in torch (CUDA when available) at the
same 20 Hz tick the game's /ws/swarm loop uses. Observations come from `grid_encoder.encode_torch`,
the exact math the inference server uses (NumPy `encode`), so the trained policy sees identical inputs.

The scripted T-Cell player wanders, turns toward the nearest pathogen, swings slash fronts at agents
in its frontal cone and occasionally fires reflected spore-bolts — the "bullets" (threats) channel.

Reward (per agent, per tick):
  + closing distance while far, + holding the 1.8–4.5 u engagement ring (flank/surround)
  + side/back positions, − loitering in the player's frontal cone up close
  − clumping (allies within 1.3 u)
  − 1.0 per threat hit (dodge incoming slashes/bolts), extra − on death
  − linear suicide charges (fast, straight at the player, from the front)
  shaping on the aggression / dodge action channels

`SwarmArenaGymEnv` wraps one arena as a standard `gymnasium.Env` (multi-agent observations).
"""

from __future__ import annotations

import math
from typing import Any

import gymnasium as gym
import numpy as np
import torch

from ml.grid_encoder import ARENA_RADIUS, encode_torch

DT = 1.0 / 20.0
AGENT_SPEED = 6.6  # swarmer speed in SwarmManager.ts
DODGE_MUL = 1.7
VEL_LERP = 1.0 - math.exp(-DT * 7.0)
PLAYER_SPEED = 7.0
N_THREATS = 6
SLASH_SPEED = 18.0
SLASH_LIFE = 0.3
BOLT_SPEED = 25.0
BOLT_LIFE = 1.2
HIT_RADIUS = 0.9
GOLDEN = 2.399963229728653


class SwarmArenaVec:
    def __init__(self, n_envs: int = 64, n_agents: int = 32, device: str | torch.device = "cpu", seed: int = 0, episode_len: int = 256) -> None:
        self.E = n_envs
        self.M = n_agents
        self.dev = torch.device(device)
        self.g = torch.Generator(device=self.dev).manual_seed(seed)
        self.episode_len = episode_len
        self.ids = torch.arange(self.M, device=self.dev, dtype=torch.float32).expand(self.E, self.M)
        self.amask = torch.ones(self.E, self.M, dtype=torch.bool, device=self.dev)
        self.reset()

    # ------------------------------------------------------------------ helpers

    def _rand(self, *shape: int) -> torch.Tensor:
        return torch.rand(*shape, generator=self.g, device=self.dev)

    def _randn(self, *shape: int) -> torch.Tensor:
        return torch.randn(*shape, generator=self.g, device=self.dev)

    def _edge_spawn(self, n: int) -> torch.Tensor:
        a = self._rand(n) * 2 * math.pi
        r = ARENA_RADIUS - 3 - self._rand(n) * 6
        return torch.stack([torch.cos(a) * r, torch.sin(a) * r], dim=-1)

    # ------------------------------------------------------------------ lifecycle

    def reset(self) -> tuple[torch.Tensor, torch.Tensor]:
        E, M = self.E, self.M
        self.t = 0
        self.time = 0.0
        a = self._rand(E) * 2 * math.pi
        r = self._rand(E) * 12
        self.p_pos = torch.stack([torch.cos(a) * r, torch.sin(a) * r], dim=-1)
        self.p_vel = torch.zeros(E, 2, device=self.dev)
        self.p_yaw = self._rand(E) * 2 * math.pi
        self.p_wander = self._rand(E) * 2 * math.pi
        self.p_stance = torch.randint(0, 3, (E,), generator=self.g, device=self.dev).float()
        self.slash_cd = self._rand(E) * 0.4
        # agents scattered over the arena (some already close so every regime is visited)
        aa = self._rand(E, M) * 2 * math.pi
        ar = torch.sqrt(self._rand(E, M)) * (ARENA_RADIUS - 2)
        self.a_pos = torch.stack([torch.cos(aa) * ar, torch.sin(aa) * ar], dim=-1)
        self.a_vel = self._randn(E, M, 2) * 2
        self.a_hp = 30 + self._rand(E, M) * 70
        self.a_resist = torch.randint(-1, 3, (E, M), generator=self.g, device=self.dev).float()
        self.th_pos = torch.zeros(E, N_THREATS, 2, device=self.dev)
        self.th_vel = torch.zeros(E, N_THREATS, 2, device=self.dev)
        self.th_life = torch.zeros(E, N_THREATS, device=self.dev)
        self.prev_dist = torch.linalg.norm(self.p_pos.unsqueeze(1) - self.a_pos, dim=-1)
        return self.observe()

    # ------------------------------------------------------------------ observation

    def contract(self) -> tuple[torch.Tensor, torch.Tensor, torch.Tensor, torch.Tensor, torch.Tensor]:
        """Tensors in the /ws/swarm contract layout (player, threats, tmask, agents, amask)."""
        player = torch.cat([self.p_pos, self.p_vel, self.p_stance.unsqueeze(-1)], dim=-1)
        threats = torch.cat([self.th_pos, self.th_vel], dim=-1)
        tmask = self.th_life > 0
        agents = torch.cat([self.ids.unsqueeze(-1), self.a_pos, self.a_vel, self.a_hp.unsqueeze(-1), self.a_resist.unsqueeze(-1)], dim=-1)
        return player, threats, tmask, agents, self.amask

    def observe(self) -> tuple[torch.Tensor, torch.Tensor]:
        return encode_torch(*self.contract())

    # ------------------------------------------------------------------ scripted teacher (BC labels)

    def teacher_actions(self) -> torch.Tensor:
        """Vectorised port of the client LocalHeuristicSwarmProvider: flank slots, orbit, separation,
        threat dodge, wall avoidance. Returns (E*M, 4) in [-1, 1]."""
        E, M = self.E, self.M
        p = self.p_pos.unsqueeze(1)  # (E,1,2)
        pv = self.p_vel.unsqueeze(1)
        x = self.a_pos
        d_vec = p - x
        d = torch.linalg.norm(d_vec, dim=-1).clamp_min(1e-3)  # (E,M)
        ids = self.ids
        sgn = torch.where(ids % 2 == 0, 1.0, -1.0)
        slot = ids * GOLDEN + self.time * 0.35 * sgn
        ring = 2.4 + (ids % 3) * 0.8 + (ids % 6) * min(1.8, M / 40) * float(M > 16)
        lead = torch.clamp(d / 20, max=0.5).unsqueeze(-1)
        target = p + pv * lead + torch.stack([torch.cos(slot), torch.sin(slot)], dim=-1) * ring.unsqueeze(-1)
        s = target - x
        s = s / torch.linalg.norm(s, dim=-1, keepdim=True).clamp_min(1e-3)
        # orbit tangentially when close
        w = torch.clamp(1 - d / 7, min=0) * 0.8
        tang = torch.stack([-d_vec[..., 1], d_vec[..., 0]], dim=-1) / d.unsqueeze(-1)
        s = s + tang * (w * sgn).unsqueeze(-1)
        # separation
        diff = x.unsqueeze(2) - x.unsqueeze(1)  # (E,M,M,2) self - other
        dd = torch.linalg.norm(diff, dim=-1)
        near = (dd < 1.6) & (dd > 1e-3)
        sep_w = torch.where(near, (1.6 - dd) / 1.6, torch.zeros_like(dd))
        s = s + 1.4 * (diff / dd.clamp_min(1e-3).unsqueeze(-1) * sep_w.unsqueeze(-1)).sum(2)
        # threat dodge
        dodge = torch.zeros(E, M, device=self.dev)
        live = self.th_life > 0
        spd = torch.linalg.norm(self.th_vel, dim=-1).clamp_min(1e-3)  # (E,T)
        u = self.th_vel / spd.unsqueeze(-1)
        rel = x.unsqueeze(2) - self.th_pos.unsqueeze(1)  # (E,M,T,2)
        along = (rel * u.unsqueeze(1)).sum(-1)
        perp = rel - along.unsqueeze(-1) * u.unsqueeze(1)
        pd = torch.linalg.norm(perp, dim=-1)
        hit = live.unsqueeze(1) & (along > 0) & (along < 7) & (pd < 2.2)
        wt = torch.where(hit, (1 - pd / 2.2) * (1 - along / 7), torch.zeros_like(pd))
        n_perp = torch.where((pd > 1e-3).unsqueeze(-1), perp / pd.clamp_min(1e-3).unsqueeze(-1), torch.stack([-u[..., 1], u[..., 0]], -1).unsqueeze(1).expand_as(perp))
        s = s + 2.6 * (n_perp * wt.unsqueeze(-1)).sum(2)
        dodge = wt.max(dim=2).values
        # wall avoidance
        r = torch.linalg.norm(x, dim=-1).clamp_min(1e-3)
        ww = torch.clamp((r - 23) / 4, min=0)
        s = s - x / r.unsqueeze(-1) * ww.unsqueeze(-1)
        s = s / torch.linalg.norm(s, dim=-1, keepdim=True).clamp_min(1e-3)
        agg = torch.clamp(1.2 - d / 8 - (self.a_hp < 15).float() * 0.6, -1, 1)
        dflag = torch.where(dodge > 0.35, 1.0, -1.0)
        return torch.cat([s, agg.unsqueeze(-1), dflag.unsqueeze(-1)], dim=-1).reshape(E * M, 4)

    # ------------------------------------------------------------------ dynamics

    def _player_step(self) -> None:
        E = self.E
        # wander + avoid crowds + stay inside the arena
        self.p_wander += self._randn(E) * 0.35
        want = torch.stack([torch.cos(self.p_wander), torch.sin(self.p_wander)], dim=-1)
        rel = self.a_pos - self.p_pos.unsqueeze(1)
        dist = torch.linalg.norm(rel, dim=-1).clamp_min(1e-3)
        crowd = (rel / dist.unsqueeze(-1) * torch.clamp(1 - dist / 5, min=0).unsqueeze(-1)).sum(1)
        want = want - crowd * 0.6
        r = torch.linalg.norm(self.p_pos, dim=-1, keepdim=True).clamp_min(1e-3)
        want = want - self.p_pos / r * torch.clamp((r - 18) / 6, min=0)
        want = want / torch.linalg.norm(want, dim=-1, keepdim=True).clamp_min(1e-3)
        self.p_vel += (want * PLAYER_SPEED - self.p_vel) * (1 - math.exp(-DT * 6))
        self.p_pos += self.p_vel * DT
        # face nearest pathogen
        nearest = dist.argmin(dim=1)
        nv = rel[torch.arange(E, device=self.dev), nearest]
        target_yaw = torch.atan2(nv[:, 0], nv[:, 1])
        dyaw = torch.remainder(target_yaw - self.p_yaw + math.pi, 2 * math.pi) - math.pi
        self.p_yaw += dyaw * (1 - math.exp(-DT * 10))
        # slash fronts at agents in the frontal cone
        self.slash_cd -= DT
        fwd = torch.stack([torch.sin(self.p_yaw), torch.cos(self.p_yaw)], dim=-1)
        cosang = (rel * fwd.unsqueeze(1)).sum(-1) / dist
        in_cone = ((dist < 4.0) & (cosang > 0.35)).any(dim=1)
        fire = in_cone & (self.slash_cd <= 0)
        bolt = (self._rand(E) < 0.025) & ~fire
        if bool(fire.any()) or bool(bolt.any()):
            slot = self.th_life.argmin(dim=1)  # reuse the oldest slot
            idx = torch.arange(E, device=self.dev)
            # reflected bolt toward a random agent
            pick = torch.randint(0, self.M, (E,), generator=self.g, device=self.dev)
            bdir = rel[idx, pick] / dist[idx, pick].unsqueeze(-1)
            vel = torch.where(fire.unsqueeze(-1), fwd * SLASH_SPEED, bdir * BOLT_SPEED)
            life = torch.where(fire, torch.full_like(self.slash_cd, SLASH_LIFE), torch.full_like(self.slash_cd, BOLT_LIFE))
            go = fire | bolt
            sel = idx[go]
            self.th_pos[sel, slot[go]] = self.p_pos[go]
            self.th_vel[sel, slot[go]] = vel[go]
            self.th_life[sel, slot[go]] = life[go]
            self.slash_cd = torch.where(fire, 0.35 + self._rand(E) * 0.3, self.slash_cd)

    def step(self, actions: torch.Tensor) -> tuple[tuple[torch.Tensor, torch.Tensor], torch.Tensor, bool, dict[str, Any]]:
        """actions (E*M, 4) in [-1,1]. Returns (obs, reward (E*M,), episode_done, info)."""
        E, M = self.E, self.M
        act = actions.reshape(E, M, 4).clamp(-1, 1)
        self.time += DT
        self._player_step()

        # agent motion (mirrors SwarmManager: lerp toward dir*speed, dodge burst)
        mv = act[..., :2]
        mv = mv / torch.linalg.norm(mv, dim=-1, keepdim=True).clamp_min(1e-3)
        dodge = act[..., 3] > 0
        speed = AGENT_SPEED * torch.where(dodge, DODGE_MUL, 1.0)
        self.a_vel += (mv * speed.unsqueeze(-1) - self.a_vel) * VEL_LERP
        old = self.a_pos.clone()
        self.a_pos += self.a_vel * DT
        r = torch.linalg.norm(self.a_pos, dim=-1, keepdim=True).clamp_min(1e-3)
        self.a_pos = torch.where(r > ARENA_RADIUS - 0.8, self.a_pos / r * (ARENA_RADIUS - 0.8), self.a_pos)

        # threats advance; swept hit test against each agent
        live = self.th_life > 0
        th_old = self.th_pos.clone()
        self.th_pos += self.th_vel * DT
        self.th_life -= DT
        seg = (self.th_pos - th_old).unsqueeze(1)  # (E,1,T,2)
        rel = self.a_pos.unsqueeze(2) - th_old.unsqueeze(1)  # (E,M,T,2)
        tproj = ((rel * seg).sum(-1) / (seg * seg).sum(-1).clamp_min(1e-6)).clamp(0, 1)
        closest = th_old.unsqueeze(1) + seg * tproj.unsqueeze(-1)
        hitd = torch.linalg.norm(self.a_pos.unsqueeze(2) - closest, dim=-1)
        hits = (live.unsqueeze(1) & (hitd < HIT_RADIUS)).float().sum(-1)  # (E,M)
        self.a_hp -= hits * 34
        dead = self.a_hp <= 0

        # ---- reward
        rel_p = self.p_pos.unsqueeze(1) - self.a_pos
        dist = torch.linalg.norm(rel_p, dim=-1).clamp_min(1e-3)
        approach = torch.where(self.prev_dist > 4.5, (self.prev_dist - dist).clamp(-1, 1) * 0.15, torch.zeros_like(dist))
        in_ring = ((dist > 1.8) & (dist < 4.5)).float()
        fwd = torch.stack([torch.sin(self.p_yaw), torch.cos(self.p_yaw)], dim=-1).unsqueeze(1)
        cosf = (-rel_p * fwd).sum(-1) / dist  # >0: agent in front of the player
        frontal_close = ((cosf > 0.7) & (dist < 5)).float()
        flank = in_ring * (0.06 - 0.05 * frontal_close + 0.03 * (cosf < 0).float())
        diff = self.a_pos.unsqueeze(2) - self.a_pos.unsqueeze(1)
        nd = torch.linalg.norm(diff, dim=-1)
        clump = ((nd < 1.3).float().sum(-1) - 1).clamp_min(0)
        vnorm = torch.linalg.norm(self.a_vel, dim=-1).clamp_min(1e-3)
        straight = (self.a_vel * rel_p).sum(-1) / (vnorm * dist)
        suicide = ((dist < 6) & (straight > 0.92) & (vnorm > 5) & (cosf > 0.5)).float()
        threat_near = (live.unsqueeze(1) & (torch.linalg.norm(rel, dim=-1) < 3.5)).any(-1).float()
        agg = act[..., 2]
        dflag = act[..., 3]
        shaping = 0.02 * agg * in_ring * (1 - frontal_close) * (1 - threat_near) - 0.02 * agg.clamp_min(0) * threat_near
        shaping = shaping + 0.02 * dflag * threat_near - 0.01 * dflag.clamp_min(0) * (1 - threat_near)
        reward = approach + flank - 0.03 * clump - 1.0 * hits - 0.5 * dead.float() - 0.04 * suicide + shaping

        # respawn the dead at the rim
        if bool(dead.any()):
            n = int(dead.sum())
            self.a_pos[dead] = self._edge_spawn(n)
            self.a_vel[dead] = 0
            self.a_hp[dead] = 30 + self._rand(n) * 70
        self.prev_dist = torch.linalg.norm(self.p_pos.unsqueeze(1) - self.a_pos, dim=-1)
        del old

        self.t += 1
        done = self.t >= self.episode_len
        info = {"hits": hits.sum().item(), "in_ring": in_ring.mean().item(), "clump": clump.mean().item(), "suicide": suicide.mean().item()}
        obs = self.reset() if done else self.observe()
        return obs, reward.reshape(E * M), done, info


class SwarmArenaGymEnv(gym.Env):  # type: ignore[misc]
    """Single-arena Gymnasium view (multi-agent): obs = per-agent grids/scalars, action = (M, 4)."""

    metadata = {"render_modes": []}

    def __init__(self, n_agents: int = 32, seed: int = 0) -> None:
        super().__init__()
        self.M = n_agents
        self.vec = SwarmArenaVec(1, n_agents, "cpu", seed)
        self.observation_space = gym.spaces.Dict(
            {
                "grid": gym.spaces.Box(0.0, 3.0, (n_agents, 3, 16, 16), np.float32),
                "scalars": gym.spaces.Box(-np.inf, np.inf, (n_agents, 8), np.float32),
            }
        )
        self.action_space = gym.spaces.Box(-1.0, 1.0, (n_agents, 4), np.float32)

    def _obs(self, grid: torch.Tensor, scal: torch.Tensor) -> dict[str, np.ndarray]:
        return {"grid": grid.numpy(), "scalars": scal.numpy()}

    def reset(self, *, seed: int | None = None, options: dict[str, Any] | None = None):  # type: ignore[override]
        super().reset(seed=seed)
        if seed is not None:
            self.vec.g.manual_seed(seed)
        return self._obs(*self.vec.reset()), {}

    def step(self, action: np.ndarray):  # type: ignore[override]
        (grid, scal), rew, done, info = self.vec.step(torch.as_tensor(action, dtype=torch.float32))
        return self._obs(grid, scal), float(rew.mean()), False, done, info


if __name__ == "__main__":
    import time

    dev = "cuda" if torch.cuda.is_available() else "cpu"
    env = SwarmArenaVec(64, 32, dev)
    obs = env.observe()
    t0 = time.perf_counter()
    total = 0.0
    for _ in range(100):
        a = env.teacher_actions()
        obs, r, _, info = env.step(a)
        total += r.mean().item()
    if dev == "cuda":
        torch.cuda.synchronize()
    dt = time.perf_counter() - t0
    print(f"{dev}: 100 steps x {env.E * env.M} agents in {dt:.2f}s ({100 * env.E * env.M / dt:,.0f} agent-steps/s); teacher mean reward/step {total / 100:+.4f}")
    g = SwarmArenaGymEnv(16)
    o, _ = g.reset(seed=1)
    o, r, term, trunc, _ = g.step(g.action_space.sample())
    print("gym obs:", {k: v.shape for k, v in o.items()}, "reward", round(r, 4))
