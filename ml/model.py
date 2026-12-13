"""SwarmSpatialPolicy — spatial-perception ConvNet policy (CLAUDE.md §7).

Inputs
  grid    float32 (B, 3, 16, 16)  ego-centric tactical patch (ch0 player+walls, ch1 threats, ch2 allies)
  scalars float32 (B, 8)          [dx/28, dz/28, dist/28, hp/100, resist_match, vx/10, vz/10, 1]
Output
  actions float32 (B, 4) in [-1, 1]  [move_x, move_z, aggression, dodge]  (frontend SwarmAction contract)
"""

from __future__ import annotations

import torch
from torch import nn

GRID_C = 3
GRID_N = 16
N_SCALARS = 8
N_ACTIONS = 4


class SwarmSpatialPolicy(nn.Module):
    def __init__(self) -> None:
        super().__init__()
        self.conv = nn.Sequential(
            nn.Conv2d(GRID_C, 32, 3, padding=1),
            nn.ReLU(),
            nn.MaxPool2d(2),  # (32, 8, 8)
            nn.Conv2d(32, 64, 3, padding=1),
            nn.ReLU(),
            nn.MaxPool2d(2),  # (64, 4, 4)
            nn.Conv2d(64, 64, 3, padding=1),
            nn.ReLU(),
            nn.Flatten(),  # 1024
        )
        self.head = nn.Sequential(
            nn.Linear(64 * 4 * 4 + N_SCALARS, 256),
            nn.ReLU(),
            nn.Linear(256, 128),
            nn.ReLU(),
            nn.Linear(128, N_ACTIONS),
            nn.Tanh(),
        )

    def forward(self, grid: torch.Tensor, scalars: torch.Tensor) -> torch.Tensor:
        return self.head(torch.cat([self.conv(grid), scalars], dim=1))


class ValueNet(nn.Module):
    """PPO critic (training only — never exported). Same perception trunk shape, scalar output."""

    def __init__(self) -> None:
        super().__init__()
        self.conv = nn.Sequential(
            nn.Conv2d(GRID_C, 16, 3, padding=1),
            nn.ReLU(),
            nn.MaxPool2d(2),
            nn.Conv2d(16, 32, 3, padding=1),
            nn.ReLU(),
            nn.MaxPool2d(2),
            nn.Flatten(),  # 512
        )
        self.head = nn.Sequential(nn.Linear(32 * 4 * 4 + N_SCALARS, 128), nn.ReLU(), nn.Linear(128, 1))

    def forward(self, grid: torch.Tensor, scalars: torch.Tensor) -> torch.Tensor:
        return self.head(torch.cat([self.conv(grid), scalars], dim=1)).squeeze(-1)


def count_params(m: nn.Module) -> int:
    return sum(p.numel() for p in m.parameters())


if __name__ == "__main__":
    net = SwarmSpatialPolicy()
    out = net(torch.zeros(2, GRID_C, GRID_N, GRID_N), torch.zeros(2, N_SCALARS))
    print(f"SwarmSpatialPolicy params: {count_params(net):,}  output: {tuple(out.shape)}")
