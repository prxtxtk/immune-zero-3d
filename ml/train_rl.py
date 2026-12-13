"""Train SwarmSpatialPolicy: Phase 1 Behaviour Cloning + Phase 2 batched PPO, on CUDA (RTX 3050).

    .venv\\Scripts\\python.exe -m ml.train_rl                       # defaults: 40k BC samples, ~2 + 6 min
    .venv\\Scripts\\python.exe -m ml.train_rl --ppo-minutes 1        # quick run

Outputs
  ml/models/swarm_policy.pt   {"state_dict", "meta"}  (best of BC vs PPO by held-out evaluation)
  ml/models/train_log.json    every phase's measured numbers
"""

from __future__ import annotations

import argparse
import json
import math
import time
from pathlib import Path
from typing import Any

import torch
from torch import nn

from ml.env import SwarmArenaVec
from ml.model import SwarmSpatialPolicy, ValueNet, count_params

MODELS_DIR = Path(__file__).resolve().parent / "models"


def pick_device() -> torch.device:
    return torch.device("cuda" if torch.cuda.is_available() else "cpu")


# ------------------------------------------------------------------ evaluation


@torch.no_grad()
def evaluate(policy: nn.Module | None, device: torch.device, seed: int = 1234, episodes: int = 2) -> dict[str, float]:
    """Deterministic rollout on fixed seeds. policy=None evaluates the scripted teacher."""
    env = SwarmArenaVec(32, 32, device, seed=seed)
    grid, scal = env.observe()
    tot_r = hits = ring = clump = suicide = 0.0
    steps = episodes * env.episode_len
    for _ in range(steps):
        act = env.teacher_actions() if policy is None else policy(grid, scal)
        (grid, scal), r, _, info = env.step(act)
        tot_r += r.mean().item()
        hits += info["hits"]
        ring += info["in_ring"]
        clump += info["clump"]
        suicide += info["suicide"]
    n = steps * env.E * env.M
    return {
        "reward_per_step": tot_r / steps,
        "hits_per_1k_agent_steps": hits / n * 1000,
        "in_ring_frac": ring / steps,
        "clump": clump / steps,
        "suicide_frac": suicide / steps,
    }


# ------------------------------------------------------------------ Phase 1: behaviour cloning


def collect_bc(n_samples: int, device: torch.device, seed: int) -> tuple[torch.Tensor, torch.Tensor, torch.Tensor]:
    """Teacher-labelled states. 25% of steps act randomly so off-policy states are covered too."""
    env = SwarmArenaVec(64, 32, device, seed=seed)
    grid, scal = env.observe()
    per_step = 256
    G, S, Y = [], [], []
    got = 0
    g = torch.Generator(device=device).manual_seed(seed + 7)
    while got < n_samples:
        label = env.teacher_actions()
        idx = torch.randint(0, label.shape[0], (per_step,), generator=g, device=device)
        G.append(grid[idx].clone())
        S.append(scal[idx].clone())
        Y.append(label[idx].clone())
        got += per_step
        explore = torch.rand(label.shape[0], 1, generator=g, device=device) < 0.25
        act = torch.where(explore, torch.rand(label.shape, generator=g, device=device) * 2 - 1, label)
        (grid, scal), _, _, _ = env.step(act)
    return torch.cat(G)[:n_samples], torch.cat(S)[:n_samples], torch.cat(Y)[:n_samples]


def train_bc(policy: nn.Module, data: tuple[torch.Tensor, ...], minutes: float, log: dict[str, Any]) -> None:
    G, S, Y = data
    n = G.shape[0]
    n_val = n // 10
    perm = torch.randperm(n, device=G.device)
    vi, ti = perm[:n_val], perm[n_val:]
    opt = torch.optim.Adam(policy.parameters(), lr=1e-3)
    t0 = time.perf_counter()
    epoch = 0
    hist = []
    while time.perf_counter() - t0 < minutes * 60 and epoch < 40:
        policy.train()
        order = ti[torch.randperm(len(ti), device=G.device)]
        for b in range(0, len(order), 512):
            j = order[b : b + 512]
            loss = nn.functional.mse_loss(policy(G[j], S[j]), Y[j])
            opt.zero_grad(set_to_none=True)
            loss.backward()
            opt.step()
        policy.eval()
        with torch.no_grad():
            val = nn.functional.mse_loss(policy(G[vi], S[vi]), Y[vi]).item()
        epoch += 1
        hist.append(round(val, 5))
        print(f"  BC epoch {epoch:2d}  val MSE {val:.5f}  ({time.perf_counter() - t0:5.1f}s)")
    log["bc"] = {"samples": n, "epochs": epoch, "val_mse": hist, "seconds": round(time.perf_counter() - t0, 1)}


# ------------------------------------------------------------------ Phase 2: PPO


def train_ppo(policy: SwarmSpatialPolicy, device: torch.device, minutes: float, seed: int, log: dict[str, Any], n_envs: int, n_agents: int) -> None:
    env = SwarmArenaVec(n_envs, n_agents, device, seed=seed + 100)
    critic = ValueNet().to(device)
    log_std = nn.Parameter(torch.full((4,), math.log(0.25), device=device))
    opt = torch.optim.Adam(
        [
            {"params": policy.parameters(), "lr": 1e-4},
            {"params": [log_std], "lr": 1e-3},
            {"params": critic.parameters(), "lr": 5e-4},
        ]
    )
    T = 32
    N = env.E * env.M
    gamma, lam, clip, epochs, mb = 0.97, 0.95, 0.2, 4, 8192
    bc_coef = 0.05
    grid, scal = env.observe()
    t0 = time.perf_counter()
    it = 0
    hist = []
    while time.perf_counter() - t0 < minutes * 60:
        bG = torch.empty(T, N, 3, 16, 16, device=device)
        bS = torch.empty(T, N, 8, device=device)
        bA = torch.empty(T, N, 4, device=device)
        bLP = torch.empty(T, N, device=device)
        bV = torch.empty(T, N, device=device)
        bR = torch.empty(T, N, device=device)
        bY = torch.empty(T, N, 4, device=device)
        hits = 0.0
        with torch.no_grad():
            for t in range(T):
                mu = policy(grid, scal)
                std = log_std.exp()
                a = mu + std * torch.randn_like(mu)
                lp = torch.distributions.Normal(mu, std).log_prob(a).sum(-1)
                bG[t], bS[t], bA[t], bLP[t] = grid, scal, a, lp
                bV[t] = critic(grid, scal)
                bY[t] = env.teacher_actions()
                (grid, scal), r, _, info = env.step(a)
                bR[t] = r
                hits += info["hits"]
            last_v = critic(grid, scal)
            adv = torch.zeros(T, N, device=device)
            gae = torch.zeros(N, device=device)
            for t in reversed(range(T)):
                nv = last_v if t == T - 1 else bV[t + 1]
                delta = bR[t] + gamma * nv - bV[t]
                gae = delta + gamma * lam * gae
                adv[t] = gae
            ret = adv + bV
        fG, fS, fA, fLP = bG.reshape(-1, 3, 16, 16), bS.reshape(-1, 8), bA.reshape(-1, 4), bLP.reshape(-1)
        fAdv, fRet, fY = adv.reshape(-1), ret.reshape(-1), bY.reshape(-1, 4)
        fAdv = (fAdv - fAdv.mean()) / (fAdv.std() + 1e-8)
        for _ in range(epochs):
            order = torch.randperm(fG.shape[0], device=device)
            for b in range(0, len(order), mb):
                j = order[b : b + mb]
                mu = policy(fG[j], fS[j])
                dist = torch.distributions.Normal(mu, log_std.exp())
                ratio = (dist.log_prob(fA[j]).sum(-1) - fLP[j]).exp()
                pg = -torch.min(ratio * fAdv[j], ratio.clamp(1 - clip, 1 + clip) * fAdv[j]).mean()
                vloss = nn.functional.mse_loss(critic(fG[j], fS[j]), fRet[j])
                bc = nn.functional.mse_loss(mu, fY[j])
                loss = pg + 0.5 * vloss + bc_coef * bc
                opt.zero_grad(set_to_none=True)
                loss.backward()
                nn.utils.clip_grad_norm_(list(policy.parameters()) + list(critic.parameters()), 1.0)
                opt.step()
        it += 1
        mean_r = bR.mean().item()
        hist.append({"iter": it, "reward_per_step": round(mean_r, 5), "hits_per_1k": round(hits / (T * N) * 1000, 3), "std": [round(v, 3) for v in log_std.exp().tolist()]})
        if it % 10 == 0 or it == 1:
            print(f"  PPO iter {it:4d}  reward/step {mean_r:+.4f}  hits/1k {hits / (T * N) * 1000:6.2f}  std {log_std.exp().mean().item():.3f}  ({time.perf_counter() - t0:5.0f}s)")
    log["ppo"] = {"iterations": it, "transitions": it * T * N, "seconds": round(time.perf_counter() - t0, 1), "history": hist}


# ------------------------------------------------------------------ main


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--bc-samples", type=int, default=40_000)
    ap.add_argument("--bc-minutes", type=float, default=2.0)
    ap.add_argument("--ppo-minutes", type=float, default=6.0)
    ap.add_argument("--envs", type=int, default=64)
    ap.add_argument("--agents", type=int, default=32)
    ap.add_argument("--seed", type=int, default=0)
    args = ap.parse_args()

    torch.manual_seed(args.seed)
    device = pick_device()
    MODELS_DIR.mkdir(parents=True, exist_ok=True)
    log: dict[str, Any] = {"device": str(device), "args": vars(args)}
    if device.type == "cuda":
        log["gpu"] = torch.cuda.get_device_name(0)
    print(f"device: {device} {log.get('gpu', '')}")

    policy = SwarmSpatialPolicy().to(device)
    log["params"] = count_params(policy)
    print(f"SwarmSpatialPolicy: {log['params']:,} params")

    t_all = time.perf_counter()
    print("Teacher baseline evaluation ...")
    log["eval_teacher"] = evaluate(None, device)
    print("  ", log["eval_teacher"])

    print(f"Phase 1: collecting {args.bc_samples:,} teacher-labelled samples ...")
    t0 = time.perf_counter()
    data = collect_bc(args.bc_samples, device, args.seed)
    log["bc_collect_seconds"] = round(time.perf_counter() - t0, 1)
    train_bc(policy, data, args.bc_minutes, log)
    del data
    policy.eval()
    log["eval_bc"] = evaluate(policy, device)
    print("  BC eval:", log["eval_bc"])
    bc_state = {k: v.detach().clone() for k, v in policy.state_dict().items()}

    print(f"Phase 2: PPO fine-tune for {args.ppo_minutes} min ...")
    policy.train()
    train_ppo(policy, device, args.ppo_minutes, args.seed, log, args.envs, args.agents)
    policy.eval()
    log["eval_ppo"] = evaluate(policy, device)
    print("  PPO eval:", log["eval_ppo"])

    chosen = "ppo"
    if log["eval_ppo"]["reward_per_step"] < log["eval_bc"]["reward_per_step"]:
        chosen = "bc"
        policy.load_state_dict(bc_state)
    log["chosen"] = chosen
    log["total_seconds"] = round(time.perf_counter() - t_all, 1)

    out = MODELS_DIR / "swarm_policy.pt"
    torch.save({"state_dict": {k: v.cpu() for k, v in policy.state_dict().items()}, "meta": {"chosen": chosen, "params": log["params"]}}, out)
    (MODELS_DIR / "train_log.json").write_text(json.dumps(log, indent=2), encoding="utf-8")
    print(f"saved {out} (chosen: {chosen}) in {log['total_seconds']:.0f}s total")


if __name__ == "__main__":
    main()
