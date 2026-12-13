import type { SwarmAction, SwarmObservation, SwarmProvider } from './SwarmProvider';

const GOLDEN = 2.399963229728653;

/**
 * Client-side tactical flocking brain (hosted fallback, zero ML).
 * Flank slots around the player, neighbour separation, threat dodging, wall avoidance
 * and anti-"linear suicide charge" orbiting — the same behaviours the RL teacher uses.
 */
export class LocalHeuristicSwarmProvider implements SwarmProvider {
  readonly name = 'Local Heuristic Swarm';
  readonly kind = 'heuristic' as const;
  private readonly actions = new Map<number, Float32Array>();
  private t = 0;

  tick(obs: SwarmObservation, dt: number): void {
    this.t += dt;
    const p = obs.player;
    const px = p[0];
    const pz = p[1];
    const pvx = p[2];
    const pvz = p[3];
    const agents = obs.agents;
    const threats = obs.bullets;
    const n = agents.length;

    for (let i = 0; i < n; i++) {
      const a = agents[i];
      const id = a[0];
      const x = a[1];
      const z = a[2];
      const hp = a[5];

      const dx = px - x;
      const dz = pz - z;
      const d = Math.hypot(dx, dz) || 1e-3;

      // flank slot on a ring around the predicted player position
      const dir = id % 2 === 0 ? 1 : -1;
      const slot = id * GOLDEN + this.t * 0.35 * dir;
      // big swarms spread over several concentric flank rings instead of one blob
      const crowd = n > 16 ? (id % 6) * Math.min(1.8, n / 40) : 0;
      const ring = 2.4 + (id % 3) * 0.8 + crowd;
      const lead = Math.min(0.5, d / 20);
      const tx = px + pvx * lead + Math.cos(slot) * ring;
      const tz = pz + pvz * lead + Math.sin(slot) * ring;
      let sx = tx - x;
      let sz = tz - z;
      const sl = Math.hypot(sx, sz) || 1;
      sx /= sl;
      sz /= sl;

      // orbit tangentially when close instead of charging straight in
      if (d < 7) {
        const w = (1 - d / 7) * 0.8;
        sx += (-dz / d) * dir * w;
        sz += (dx / d) * dir * w;
      }

      // separation from neighbours
      let rx = 0;
      let rz = 0;
      for (let j = 0; j < n; j++) {
        if (j === i) continue;
        const b = agents[j];
        const ox = x - b[1];
        const oz = z - b[2];
        const dd = ox * ox + oz * oz;
        if (dd < 2.6 && dd > 1e-6) {
          const inv = 1 / Math.sqrt(dd);
          const w = (1.6 - Math.sqrt(dd)) / 1.6;
          rx += ox * inv * w;
          rz += oz * inv * w;
        }
      }
      sx += rx * 1.4;
      sz += rz * 1.4;

      // threat dodge: step perpendicular out of incoming slash fronts / reflected bolts
      let dodge = 0;
      for (let k = 0; k < threats.length; k++) {
        const b = threats[k];
        const bvx = b[2];
        const bvz = b[3];
        const bs = Math.hypot(bvx, bvz);
        if (bs < 1e-3) continue;
        const ux = bvx / bs;
        const uz = bvz / bs;
        const ox = x - b[0];
        const oz = z - b[1];
        const along = ox * ux + oz * uz;
        if (along <= 0 || along > 7) continue;
        const perpX = ox - along * ux;
        const perpZ = oz - along * uz;
        const pd = Math.hypot(perpX, perpZ);
        if (pd > 2.2) continue;
        const w = (1 - pd / 2.2) * (1 - along / 7);
        const nx = pd > 1e-3 ? perpX / pd : -uz;
        const nz = pd > 1e-3 ? perpZ / pd : ux;
        sx += nx * w * 2.6;
        sz += nz * w * 2.6;
        dodge = Math.max(dodge, w);
      }

      // wall avoidance
      const r = Math.hypot(x, z);
      if (r > 23) {
        const w = (r - 23) / 4;
        sx -= (x / r) * w;
        sz -= (z / r) * w;
      }

      const ol = Math.hypot(sx, sz) || 1;
      let act = this.actions.get(id);
      if (!act) {
        act = new Float32Array(4);
        this.actions.set(id, act);
      }
      act[0] = sx / ol;
      act[1] = sz / ol;
      // engage when close; wounded agents get cautious
      act[2] = Math.max(-1, Math.min(1, 1.2 - d / 8 - (hp < 15 ? 0.6 : 0)));
      act[3] = dodge > 0.35 ? 1 : -1;
    }
  }

  getAction(id: number): SwarmAction | undefined {
    return this.actions.get(id);
  }

  forget(id: number): void {
    this.actions.delete(id);
  }

  dispose(): void {
    this.actions.clear();
  }
}
