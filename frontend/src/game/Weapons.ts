import * as THREE from 'three';
import { STANCE_COLORS, clamp, type DamageTag } from './types';

/**
 * Phage-Blade stances (the AMR "weapons") and the Antimicrobial Resistance meters.
 * Melee replaces projectiles: each stance is a different slash profile.
 */
export interface StanceDef {
  readonly name: string;
  readonly short: string;
  readonly color: number;
  /** HP damage per hit. */
  readonly hpDmg: number;
  /** Posture damage per hit. */
  readonly postureDmg: number;
  /** Seconds per slash. */
  readonly dur: number;
  /** Fraction of `dur` at which the blade connects. */
  readonly activeAt: number;
  /** Full arc width in radians. */
  readonly arc: number;
  readonly range: number;
  readonly comboLen: number;
  /** Perfect-deflect window in seconds. */
  readonly deflectWindow: number;
  /** Forward step on each swing. */
  readonly lunge: number;
  /** Heavy hits break guarding elites / stagger harder. */
  readonly breaksGuard: boolean;
}

export const STANCES: readonly StanceDef[] = [
  {
    name: 'Broad-Spectrum',
    short: 'CYAN',
    color: STANCE_COLORS[0],
    hpDmg: 15,
    postureDmg: 16,
    dur: 0.36,
    activeAt: 0.4,
    arc: (125 * Math.PI) / 180,
    range: 3.7,
    comboLen: 3,
    deflectWindow: 0.24,
    lunge: 6.5,
    breaksGuard: false,
  },
  {
    name: 'Phage-Breaker',
    short: 'AMBER',
    color: STANCE_COLORS[1],
    // heavy guard-breaker: biggest single hit, but slower and no longer the best at everything
    hpDmg: 21,
    postureDmg: 30,
    dur: 0.56,
    activeAt: 0.4,
    arc: (175 * Math.PI) / 180,
    range: 4.3,
    comboLen: 2,
    deflectWindow: 0.24,
    lunge: 8.5,
    breaksGuard: true,
  },
  {
    name: 'CRISPR-Tempo',
    short: 'EMERALD',
    color: STANCE_COLORS[2],
    // tempo: highest damage per second and the widest deflect window, in small bites
    hpDmg: 9.5,
    postureDmg: 12,
    dur: 0.2,
    activeAt: 0.4,
    arc: (95 * Math.PI) / 180,
    range: 3.3,
    comboLen: 4,
    deflectWindow: 0.28,
    lunge: 4.5,
    breaksGuard: false,
  },
];

/** AMR tuning (CLAUDE.md §5). */
export const RESIST_GAIN_PER_HIT = 2.8;
export const RESIST_DECAY_PER_SEC = 3.5;
export const RESIST_THRESHOLD = 60;
/** Resisted stance posture damage multiplier (‑70%). */
export const RESISTED_POSTURE_MUL = 0.3;
export const RESISTED_HP_MUL = 0.6;
export const EFFECTIVE_POSTURE_MUL = 1.25;

/** Bio-Resolve gains — earned only through skilled play (never passive time). */
export const RESOLVE_GAIN = {
  deflect: 18,
  mikiri: 25,
  airSlam: 25,
  deathblow: 30,
  unresistedHit: 5,
} as const;
/** Phage Severance: AMR purify drop on all three meters. */
export const SEVERANCE_PURIFY = 35;
/** Distinct stances needed in the current charge cycle (Tri-Stance Harmony). */
export const HARMONY_NEEDED = 2;

const SLASH_POOL = 4;

export interface DamageResult {
  hp: number;
  posture: number;
  tag: DamageTag;
}

export class Weapons {
  stance = 0;
  readonly resist = [0, 0, 0];
  peakResist = 0;
  /** per-stance peak resistance and landed hits (clinical breakdown) */
  readonly peakPer = [0, 0, 0];
  readonly hitsPer = [0, 0, 0];
  switches = 0;
  /** Mutations only kick in from Wave 2 onward. */
  mutationsEnabled = false;
  /** Bio-Resolve meter 0..100 (ultimate charge). */
  resolve = 0;
  /** Stances that landed hits during the current charge cycle. */
  readonly harmony = [false, false, false];

  private readonly slashMeshes: THREE.Mesh[] = [];
  private readonly slashT = new Float32Array(SLASH_POOL);
  private readonly slashDur = new Float32Array(SLASH_POOL);
  private slashNext = 0;
  private readonly geos: THREE.RingGeometry[];

  constructor(scene: THREE.Scene) {
    // One swept-crescent geometry per stance (arc width differs).
    this.geos = STANCES.map((s) => {
      const g = new THREE.RingGeometry(s.range * 0.35, s.range, 40, 1, -s.arc / 2, s.arc);
      g.rotateX(-Math.PI / 2);
      return g;
    });
    for (let i = 0; i < SLASH_POOL; i++) {
      const m = new THREE.Mesh(
        this.geos[0],
        new THREE.MeshBasicMaterial({
          transparent: true,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          side: THREE.DoubleSide,
          toneMapped: false,
        }),
      );
      m.visible = false;
      scene.add(m);
      this.slashMeshes.push(m);
    }
  }

  get def(): StanceDef {
    return STANCES[this.stance];
  }

  setStance(k: number): boolean {
    const n = ((k % 3) + 3) % 3;
    if (n === this.stance) return false;
    this.stance = n;
    this.switches++;
    return true;
  }

  // ------------------------------------------------------------------ Phage Severance (ultimate)

  addResolve(amount: number): void {
    this.resolve = Math.min(100, this.resolve + amount);
  }

  markHarmony(stance: number): void {
    this.harmony[stance] = true;
  }

  get harmonyCount(): number {
    return (this.harmony[0] ? 1 : 0) + (this.harmony[1] ? 1 : 0) + (this.harmony[2] ? 1 : 0);
  }

  /** Both gates: 100% Bio-Resolve AND Tri-Stance Harmony (2+ stances this cycle). */
  get severanceReady(): boolean {
    return this.resolve >= 100 && this.harmonyCount >= HARMONY_NEEDED;
  }

  /** Spend the charge: reset resolve + harmony and purify all AMR meters. */
  consumeSeverance(): void {
    this.resolve = 0;
    this.harmony[0] = this.harmony[1] = this.harmony[2] = false;
    for (let k = 0; k < 3; k++) this.resist[k] = Math.max(0, this.resist[k] - SEVERANCE_PURIFY);
  }

  isResisted(k: number): boolean {
    return this.resist[k] >= RESIST_THRESHOLD;
  }

  /** Stance the pathogens are currently mutating against, or -1. */
  dominantResist(): number {
    let best = -1;
    let v = RESIST_THRESHOLD;
    for (let k = 0; k < 3; k++) {
      if (this.resist[k] >= v) {
        v = this.resist[k];
        best = k;
      }
    }
    return best;
  }

  /** Register landed hits with stance k. */
  addHits(k: number, hits: number): void {
    if (hits <= 0) return;
    this.resist[k] = clamp(this.resist[k] + RESIST_GAIN_PER_HIT * Math.min(hits, 4), 0, 100);
    if (this.resist[k] > this.peakResist) this.peakResist = this.resist[k];
    if (this.resist[k] > this.peakPer[k]) this.peakPer[k] = this.resist[k];
    this.hitsPer[k] += hits;
  }

  /** Damage of the active stance against a target with `targetResist` (-1 none). */
  damageFor(k: number, targetResist: number, mul = 1): DamageResult {
    const s = STANCES[k];
    if (targetResist === k) {
      return { hp: s.hpDmg * RESISTED_HP_MUL * mul, posture: s.postureDmg * RESISTED_POSTURE_MUL * mul, tag: 'resisted' };
    }
    if (targetResist >= 0) {
      return { hp: s.hpDmg * mul, posture: s.postureDmg * EFFECTIVE_POSTURE_MUL * mul, tag: 'effective' };
    }
    return { hp: s.hpDmg * mul, posture: s.postureDmg * mul, tag: 'normal' };
  }

  update(dt: number): void {
    for (let k = 0; k < 3; k++) {
      if (k !== this.stance) this.resist[k] = Math.max(0, this.resist[k] - RESIST_DECAY_PER_SEC * dt);
    }
    for (let i = 0; i < SLASH_POOL; i++) {
      const m = this.slashMeshes[i];
      if (!m.visible) continue;
      this.slashT[i] += dt;
      const k = this.slashT[i] / this.slashDur[i];
      if (k >= 1) {
        m.visible = false;
        continue;
      }
      const mat = m.material as THREE.MeshBasicMaterial;
      mat.opacity = 0.6 * (k < 0.25 ? k / 0.25 : 1 - (k - 0.25) / 0.75);
      // the crescent "sweeps" by rotating through part of its arc
      m.rotation.y = (m.userData.baseYaw as number) + (m.userData.sweep as number) * (k - 0.5);
      const s = 0.85 + k * 0.25;
      m.scale.set(s, 1, s);
    }
  }

  /** Spawn the visual crescent for a swing. `yaw` is world facing angle (atan2(dx, dz)). */
  spawnSlash(x: number, y: number, z: number, yaw: number, stance: number, combo: number, dur: number): void {
    const m = this.slashMeshes[this.slashNext];
    this.slashNext = (this.slashNext + 1) % SLASH_POOL;
    m.geometry = this.geos[stance];
    m.visible = true;
    m.position.set(x, y + 0.08, z);
    // RingGeometry's arc is centered on +X; facing yaw uses +Z forward -> rotate by yaw - PI/2
    const dir = combo % 2 === 0 ? 1 : -1;
    m.userData.baseYaw = yaw - Math.PI / 2;
    m.userData.sweep = dir * 0.9;
    m.rotation.set(combo % 2 === 0 ? 0.12 : -0.12, m.userData.baseYaw as number, 0);
    // third-person: the katana ribbon trail is the hero; the crescent is just a faint reach hint
    (m.material as THREE.MeshBasicMaterial).color.setHex(STANCES[stance].color).multiplyScalar(0.35);
    this.slashT[this.slashNext === 0 ? SLASH_POOL - 1 : this.slashNext - 1] = 0;
    this.slashDur[this.slashNext === 0 ? SLASH_POOL - 1 : this.slashNext - 1] = Math.max(0.16, dur * 0.9);
  }

  reset(): void {
    this.stance = 0;
    this.resist[0] = this.resist[1] = this.resist[2] = 0;
    this.peakResist = 0;
    this.peakPer[0] = this.peakPer[1] = this.peakPer[2] = 0;
    this.hitsPer[0] = this.hitsPer[1] = this.hitsPer[2] = 0;
    this.switches = 0;
    this.mutationsEnabled = false;
    this.resolve = 0;
    this.harmony[0] = this.harmony[1] = this.harmony[2] = false;
    for (const m of this.slashMeshes) m.visible = false;
  }
}
