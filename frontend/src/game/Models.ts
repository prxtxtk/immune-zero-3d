import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/**
 * Procedural character models — zero external assets.
 * Convention: +Z is "forward", y = 0 is the ground, `rotation.y = yaw` faces (sin yaw, cos yaw).
 * Arm/hip/torso poses are authored "toward the character's right = +"; the right side is local -X,
 * so every Y/Z rotation is applied mirrored (negated).
 */

// ------------------------------------------------------------------ shared helpers

const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();

function mtx(px: number, py: number, pz: number, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1): THREE.Matrix4 {
  return new THREE.Matrix4().compose(_p.set(px, py, pz), _q.setFromEuler(_e.set(rx, ry, rz)), _s.set(sx, sy, sz));
}

type RGB = readonly [number, number, number];

/** Non-indexed, uv-less, vertex-coloured copy so heterogeneous parts can be merged. */
function part(geo: THREE.BufferGeometry, color: RGB, m: THREE.Matrix4): THREE.BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo.clone();
  geo.dispose();
  g.deleteAttribute('uv');
  g.applyMatrix4(m);
  const n = g.attributes.position.count;
  const c = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    c[i * 3] = color[0];
    c[i * 3 + 1] = color[1];
    c[i * 3 + 2] = color[2];
  }
  g.setAttribute('color', new THREE.BufferAttribute(c, 3));
  return g;
}

function merge(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const g = mergeGeometries(parts, false);
  if (!g) throw new Error('mergeGeometries failed');
  g.computeBoundingSphere();
  return g;
}

/** Vertex-colour tiers: dark chitin barely takes the instance tint; EDGE/GLOW parts take more of it. */
const CHITIN: RGB = [0.1, 0.04, 0.07];
const PLATE: RGB = [0.22, 0.1, 0.16];
const EDGE: RGB = [0.55, 0.42, 0.42];
const GLOW: RGB = [1, 1, 1];

// ------------------------------------------------------------------ instanced swarm geometries

/** Armored mantis stalker (~1.7 u): low thorax, wedge head with optic slit, twin raptorial scythes. */
export function buildSwarmerGeometry(): THREE.BufferGeometry {
  const P: THREE.BufferGeometry[] = [];
  // abdomen (behind, low) + armored thorax (forward, raised)
  P.push(part(new THREE.IcosahedronGeometry(0.42, 1), CHITIN, mtx(0, 0.72, -0.45, -0.25, 0, 0, 0.78, 0.6, 1.35)));
  P.push(part(new THREE.CylinderGeometry(0.2, 0.3, 0.8, 6), PLATE, mtx(0, 0.95, 0.1, 1.05, 0, 0)));
  for (let k = 0; k < 3; k++) P.push(part(new THREE.BoxGeometry(0.42 - k * 0.06, 0.06, 0.22), CHITIN, mtx(0, 0.9 - k * 0.06, -0.25 - k * 0.24, -0.3, 0, 0)));
  // wedge head + mandibles + optic slit
  P.push(part(new THREE.ConeGeometry(0.2, 0.5, 4), PLATE, mtx(0, 1.32, 0.52, Math.PI / 2 + 0.35, Math.PI / 4, 0, 1, 1, 0.75)));
  P.push(part(new THREE.BoxGeometry(0.3, 0.035, 0.04), GLOW, mtx(0, 1.38, 0.5, 0.35, 0, 0)));
  for (const s of [-1, 1]) {
    P.push(part(new THREE.ConeGeometry(0.03, 0.22, 3), EDGE, mtx(s * 0.08, 1.18, 0.74, 2.2, 0, s * 0.3)));
    P.push(part(new THREE.ConeGeometry(0.025, 0.45, 3), CHITIN, mtx(s * 0.1, 1.6, 0.35, -0.5, 0, s * -0.4))); // antennae
  }
  // twin raptorial scythes: coxa + femur + edge blade (the edge takes the gold glint on wind-up)
  for (const s of [-1, 1]) {
    P.push(part(new THREE.CylinderGeometry(0.06, 0.05, 0.45, 5), PLATE, mtx(s * 0.24, 1.15, 0.42, 0.9, 0, s * -0.35)));
    P.push(part(new THREE.BoxGeometry(0.05, 0.85, 0.12), CHITIN, mtx(s * 0.34, 1.12, 0.78, 2.35, 0, s * -0.15)));
    P.push(part(new THREE.BoxGeometry(0.02, 0.85, 0.035), EDGE, mtx(s * 0.34, 1.07, 0.84, 2.35, 0, s * -0.15)));
    P.push(part(new THREE.ConeGeometry(0.05, 0.25, 3), EDGE, mtx(s * 0.34, 0.75, 1.03, 2.9, 0, 0)));
  }
  // four stalking legs (bent)
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      P.push(part(new THREE.CylinderGeometry(0.045, 0.035, 0.55, 4), CHITIN, mtx(sx * 0.34, 0.75, sz * 0.25 - 0.15, 0, 0, sx * -1.0)));
      P.push(part(new THREE.ConeGeometry(0.04, 0.62, 4), CHITIN, mtx(sx * 0.6, 0.33, sz * 0.25 - 0.15, Math.PI + sz * 0.15, 0, sx * 0.25)));
    }
  }
  return merge(P);
}

/** Bulbous spore-launcher sac on three stalks (~1.7 u). Toxin rings are a separate instanced mesh. */
export function buildShooterGeometry(): THREE.BufferGeometry {
  const P: THREE.BufferGeometry[] = [];
  P.push(part(new THREE.IcosahedronGeometry(0.6, 1), PLATE, mtx(0, 1.15, 0, 0, 0, 0, 1, 1.12, 1)));
  P.push(part(new THREE.CylinderGeometry(0.18, 0.26, 0.32, 8), EDGE, mtx(0, 1.2, 0.56, Math.PI / 2, 0, 0)));
  P.push(part(new THREE.CylinderGeometry(0.1, 0.1, 0.05, 8), GLOW, mtx(0, 1.2, 0.73, Math.PI / 2, 0, 0)));
  for (let k = 0; k < 7; k++) {
    const a = (k / 7) * Math.PI * 2;
    P.push(part(new THREE.IcosahedronGeometry(0.09, 0), EDGE, mtx(Math.cos(a) * 0.54, 1.45 + Math.sin(k * 2.1) * 0.2, Math.sin(a) * 0.54 - 0.1)));
  }
  P.push(part(new THREE.ConeGeometry(0.12, 0.45, 5), CHITIN, mtx(0, 1.85, -0.05)));
  for (let k = 0; k < 3; k++) {
    const a = (k / 3) * Math.PI * 2 + 0.5;
    P.push(part(new THREE.ConeGeometry(0.08, 0.9, 4), CHITIN, mtx(Math.cos(a) * 0.32, 0.42, Math.sin(a) * 0.32, Math.PI + Math.sin(a) * 0.35, 0, -Math.cos(a) * 0.35)));
  }
  return merge(P);
}

/** Single-mesh elite fallback when more elites are alive than articulated rigs exist. */
export function buildEliteGeometry(): THREE.BufferGeometry {
  const P: THREE.BufferGeometry[] = [];
  P.push(part(new THREE.CylinderGeometry(0.45, 0.3, 0.85, 6), CHITIN, mtx(0, 1.6, 0)));
  P.push(part(new THREE.IcosahedronGeometry(0.15, 0), GLOW, mtx(0, 1.7, 0.33)));
  P.push(part(new THREE.DodecahedronGeometry(0.26, 0), PLATE, mtx(0, 2.2, 0.05)));
  for (const s of [-1, 1]) {
    P.push(part(new THREE.ConeGeometry(0.06, 0.55, 4), PLATE, mtx(s * 0.2, 2.5, 0, 0, 0, s * -0.6)));
    P.push(part(new THREE.BoxGeometry(0.18, 1.1, 0.2), CHITIN, mtx(s * 0.22, 0.6, 0, 0, 0, s * 0.08)));
  }
  P.push(part(new THREE.BoxGeometry(0.08, 1.6, 0.2), EDGE, mtx(-0.65, 1.5, 0.6, 0.9, 0, 0)));
  return merge(P);
}

// ------------------------------------------------------------------ blade-ribbon trail

const TRAIL_N = 30;
/** samples inserted per frame: the arc between two frames is interpolated, so fast swings stay round */
const TRAIL_SUB = 3;

/**
 * Sleek translucent ribbon swept between a blade's base and tip over the last few frames.
 * Each frame is sub-sampled along the swing (tip direction re-normalised around the hilt so the
 * in-between samples follow the blade's arc, not a straight chord). Normal blending, tapered alpha,
 * whitening toward the newest edge.
 */
export class BladeTrail {
  readonly mesh: THREE.Mesh;
  private readonly pos: Float32Array;
  private readonly col: Float32Array;
  private readonly base = new Float32Array(TRAIL_N * 3);
  private readonly tip = new Float32Array(TRAIL_N * 3);
  private readonly power = new Float32Array(TRAIL_N);
  private readonly geo: THREE.BufferGeometry;
  private primed = false;

  constructor(scene: THREE.Scene) {
    this.geo = new THREE.BufferGeometry();
    this.pos = new Float32Array(TRAIL_N * 2 * 3);
    this.col = new Float32Array(TRAIL_N * 2 * 4);
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('color', new THREE.BufferAttribute(this.col, 4).setUsage(THREE.DynamicDrawUsage));
    const idx: number[] = [];
    for (let i = 0; i < TRAIL_N - 1; i++) {
      const a = i * 2;
      idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    this.geo.setIndex(idx);
    this.mesh = new THREE.Mesh(
      this.geo,
      new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.NormalBlending }),
    );
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 5;
    scene.add(this.mesh);
  }

  /** Push this frame's blade segment. `power` 0 lets the ribbon fade out. */
  push(b: THREE.Vector3, t: THREE.Vector3, power: number, color: THREE.Color): void {
    if (!this.primed) {
      for (let i = 0; i < TRAIL_N; i++) {
        this.base.set([b.x, b.y, b.z], i * 3);
        this.tip.set([t.x, t.y, t.z], i * 3);
      }
      this.primed = true;
    }
    // previous newest sample (start of this frame's arc)
    const pbx = this.base[0];
    const pby = this.base[1];
    const pbz = this.base[2];
    const ptx = this.tip[0] - pbx;
    const pty = this.tip[1] - pby;
    const ptz = this.tip[2] - pbz;
    const plen = Math.hypot(ptx, pty, ptz) || 1;
    const ctx = t.x - b.x;
    const cty = t.y - b.y;
    const ctz = t.z - b.z;
    const clen = Math.hypot(ctx, cty, ctz) || 1;
    const p0 = this.power[0];
    this.base.copyWithin(3 * TRAIL_SUB, 0, (TRAIL_N - TRAIL_SUB) * 3);
    this.tip.copyWithin(3 * TRAIL_SUB, 0, (TRAIL_N - TRAIL_SUB) * 3);
    this.power.copyWithin(TRAIL_SUB, 0, TRAIL_N - TRAIL_SUB);
    for (let s = 0; s < TRAIL_SUB; s++) {
      // s = 0 is the newest (this frame); higher s steps back toward last frame
      const k = 1 - s / TRAIL_SUB;
      const bx = pbx + (b.x - pbx) * k;
      const by = pby + (b.y - pby) * k;
      const bz = pbz + (b.z - pbz) * k;
      // blade direction: lerp then re-normalise to the interpolated length → follows the arc
      let dx = ptx / plen + (ctx / clen - ptx / plen) * k;
      let dy = pty / plen + (cty / clen - pty / plen) * k;
      let dz = ptz / plen + (ctz / clen - ptz / plen) * k;
      const dl = Math.hypot(dx, dy, dz) || 1;
      const L = plen + (clen - plen) * k;
      dx = (dx / dl) * L;
      dy = (dy / dl) * L;
      dz = (dz / dl) * L;
      const o = s * 3;
      this.base[o] = bx;
      this.base[o + 1] = by;
      this.base[o + 2] = bz;
      this.tip[o] = bx + dx;
      this.tip[o + 1] = by + dy;
      this.tip[o + 2] = bz + dz;
      this.power[s] = p0 + (power - p0) * k;
    }
    for (let i = 0; i < TRAIL_N; i++) {
      const o = i * 6;
      this.pos[o] = this.base[i * 3];
      this.pos[o + 1] = this.base[i * 3 + 1];
      this.pos[o + 2] = this.base[i * 3 + 2];
      this.pos[o + 3] = this.tip[i * 3];
      this.pos[o + 4] = this.tip[i * 3 + 1];
      this.pos[o + 5] = this.tip[i * 3 + 2];
      const age = i / TRAIL_N;
      const fade = this.power[i] * Math.pow(1 - age, 1.8);
      // the newest edge whitens (hot leading edge), older samples keep the stance tint
      const w = Math.max(0, 1 - age * 4) * 0.55;
      const c = i * 8;
      this.col[c] = color.r;
      this.col[c + 1] = color.g;
      this.col[c + 2] = color.b;
      this.col[c + 3] = 0.03 * fade;
      this.col[c + 4] = color.r + (1 - color.r) * w;
      this.col[c + 5] = color.g + (1 - color.g) * w;
      this.col[c + 6] = color.b + (1 - color.b) * w;
      this.col[c + 7] = 0.42 * fade;
    }
    (this.geo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (this.geo.attributes.color as THREE.BufferAttribute).needsUpdate = true;
  }

  reset(): void {
    this.primed = false;
    this.power.fill(0);
    this.col.fill(0);
    (this.geo.attributes.color as THREE.BufferAttribute).needsUpdate = true;
  }
}

// ------------------------------------------------------------------ full-body pose

/** Full-body pose, all angles authored "toward the character's right = +". */
interface BodyPose {
  hipY: number; // offset from standing height
  hipYaw: number;
  torsoPitch: number;
  torsoYaw: number;
  rx: number;
  ry: number;
  rz: number;
  re: number;
  rwx: number;
  rwz: number;
  lx: number;
  ly: number;
  lz: number;
  le: number;
}

const P = (p: Partial<BodyPose>): BodyPose => ({
  hipY: -0.07,
  hipYaw: 0,
  torsoPitch: 0.21,
  torsoYaw: 0,
  rx: -0.55,
  ry: -0.48,
  rz: 0,
  re: -0.95,
  rwx: -0.7,
  rwz: 0.15,
  lx: -0.6,
  ly: 0.58,
  lz: 0,
  le: -1.05,
  ...p,
});

const KEYS: (keyof BodyPose)[] = ['hipY', 'hipYaw', 'torsoPitch', 'torsoYaw', 'rx', 'ry', 'rz', 're', 'rwx', 'rwz', 'lx', 'ly', 'lz', 'le'];

function lerpBody(out: BodyPose, a: BodyPose, b: BodyPose, k: number): BodyPose {
  for (const key of KEYS) out[key] = a[key] + (b[key] - a[key]) * k;
  return out;
}

const easeOutCubic = (k: number) => 1 - Math.pow(1 - k, 3);
const smoothstep = (k: number) => k * k * (3 - 2 * k);
/** strike: a short ease-in then a violent snap (most of the arc in the middle third) */
const easeSnap = (k: number) => (k < 0.3 ? 0.6 * k * k : k < 0.75 ? 0.054 + ((k - 0.3) / 0.45) * 0.86 : 0.914 + (1 - Math.pow(1 - (k - 0.75) / 0.25, 2)) * 0.086);
/** follow-through: slight overshoot past the end pose, then settle (weight) */
const easeOutBack = (k: number) => {
  const c1 = 1.4;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(k - 1, 3) + c1 * Math.pow(k - 1, 2);
};

function damp(cur: number, target: number, rate: number, dt: number): number {
  return cur + (target - cur) * (1 - Math.exp(-rate * dt));
}

/** Low two-handed chudan: knees bent ~15°, torso pitched ~12°, blade pointing at the opponent's throat. */
const CHUDAN = P({});
const RUN = P({ hipY: -0.05, torsoPitch: 0.32, rx: -0.3, ry: -0.15, re: -0.75, rwx: -0.85, lx: -0.2, ly: 0.05, le: -0.9 });
/** Braced diagonal blade-catch. */
const GUARD = P({ hipY: -0.13, torsoPitch: 0.14, torsoYaw: -0.25, rx: -1.15, ry: 0.2, re: -0.25, rwx: -1.15, rwz: -0.9, lx: -1.25, ly: 0.55, le: -1.15 });
// slash keyframes: [coil, strike, follow] — the hips/torso drive the swing
const SLASH: BodyPose[][] = [
  // A: high-right -> low-left diagonal
  [
    P({ hipYaw: 0.35, torsoYaw: 0.4, torsoPitch: 0.1, rx: -2.55, ry: 0.9, rz: 0.3, re: -0.55, rwx: -0.35, lx: -1.6, ly: 0.6, le: -1.3 }),
    P({ hipYaw: -0.3, torsoYaw: -0.4, torsoPitch: 0.34, hipY: -0.15, rx: -0.95, ry: -1.2, rz: -0.2, re: -0.12, rwx: -0.15, lx: -0.4, ly: -0.2, le: -0.5 }),
    P({ hipYaw: -0.45, torsoYaw: -0.6, torsoPitch: 0.38, hipY: -0.16, rx: -0.65, ry: -1.55, rz: -0.25, re: -0.2, rwx: -0.25, lx: -0.25, ly: -0.4, le: -0.4 }),
  ],
  // B: reverse upward cleave, low-left -> high-right
  [
    P({ hipYaw: -0.4, torsoYaw: -0.45, torsoPitch: 0.32, hipY: -0.15, rx: -0.55, ry: -1.15, re: -0.25, rwx: -0.2, lx: -0.5, ly: -0.1, le: -0.8 }),
    P({ hipYaw: 0.3, torsoYaw: 0.4, torsoPitch: 0.05, rx: -2.6, ry: 0.9, rz: 0.2, re: -0.1, rwx: -0.4, lx: -1.0, ly: 0.7, le: -0.7 }),
    P({ hipYaw: 0.42, torsoYaw: 0.55, torsoPitch: -0.02, rx: -2.85, ry: 1.15, rz: 0.25, re: -0.15, rwx: -0.5, lx: -0.8, ly: 0.8, le: -0.8 }),
  ],
  // C: heavy horizontal, wound far right -> carried through to the left
  [
    P({ hipYaw: 0.6, torsoYaw: 0.65, torsoPitch: 0.18, hipY: -0.12, rx: -1.45, ry: 1.55, rz: 0.1, re: -0.6, rwx: -0.15, lx: -1.3, ly: 0.9, le: -1.2 }),
    P({ hipYaw: -0.5, torsoYaw: -0.55, torsoPitch: 0.26, hipY: -0.17, rx: -1.55, ry: -1.35, rz: -0.1, re: -0.05, rwx: -0.05, lx: -0.6, ly: -0.6, le: -0.3 }),
    P({ hipYaw: -0.75, torsoYaw: -0.85, torsoPitch: 0.3, hipY: -0.18, rx: -1.5, ry: -1.85, rz: -0.1, re: -0.1, rwx: -0.1, lx: -0.4, ly: -0.8, le: -0.3 }),
  ],
];
const WHIRL = P({ torsoPitch: 0.15, rx: -1.55, ry: 0.35, re: -0.05, rwx: -0.05, lx: -1.3, ly: -0.9, le: -0.3 });
const ULT_RAISE = P({ hipY: -0.04, torsoPitch: -0.05, rx: -3.05, ry: -0.15, re: -0.1, rwx: -0.05, lx: -2.7, ly: 0.35, le: -0.5 });
const SHOCK = P({ torsoPitch: 0.25, torsoYaw: 0.25, rx: -0.6, ry: 0.6, re: -0.9, rwx: -0.9, lx: -1.55, ly: 0.2, le: 0 });

/** Slash phase split (anticipation / snap / follow-through ≈ 0.09 / 0.11 / 0.16 s at Cyan speed). */
export const SLASH_PHASES = [0.25, 0.305, 0.445] as const;

export interface PlayerAnimInput {
  dt: number;
  t: number;
  speed: number;
  /** -1..1 forward component of velocity relative to facing (for backpedal) */
  fwd: number;
  dashing: boolean;
  y: number;
  guarding: boolean;
  /** 0..1 slash progress, or -1 when not slashing */
  slash: number;
  combo: number;
  hurt: boolean;
  parryFlash: number;
  dead: boolean;
  stanceColor: THREE.Color;
  turnRate: number;
  whirl: number;
  shock: number;
  ultRaise: boolean;
  ultSpin: number;
}

/**
 * T-Cell Ronin (~2.0 u): armored cyber-samurai with tapered beveled segments, layered pauldrons,
 * kusazuri waist plates, horned kabuto, 5-segment energy scarf and an obsidian katana with a bronze
 * tsuba and a razor-thin stance-coloured edge.
 */
export class PlayerModel {
  readonly root = new THREE.Group();
  /** ground-anchored decorations (contact shadow + stance ring), positioned by the caller */
  readonly ground = new THREE.Group();
  private readonly spinner = new THREE.Group();
  private readonly hips = new THREE.Group();
  private readonly torso = new THREE.Group();
  private readonly head = new THREE.Group();
  private readonly armR = new THREE.Group();
  private readonly elbowR = new THREE.Group();
  private readonly wristR = new THREE.Group();
  private readonly armL = new THREE.Group();
  private readonly elbowL = new THREE.Group();
  private readonly thighL = new THREE.Group();
  private readonly thighR = new THREE.Group();
  private readonly kneeL = new THREE.Group();
  private readonly kneeR = new THREE.Group();
  private readonly scarf: THREE.Group[] = [];
  private readonly bladeBase = new THREE.Object3D();
  private readonly bladeTip = new THREE.Object3D();
  readonly armorMat: THREE.MeshStandardMaterial;
  private readonly glowMat: THREE.MeshStandardMaterial;
  private readonly edgeMat: THREE.MeshStandardMaterial;
  private readonly scarfMat: THREE.MeshStandardMaterial;
  private readonly ringMat: THREE.MeshBasicMaterial;
  private readonly flare: THREE.Mesh;
  private readonly flareMat: THREE.MeshBasicMaterial;
  readonly trail: BladeTrail;

  private stride = 0;
  private readonly cur: BodyPose = P({});
  private readonly tmp: BodyPose = P({});
  /** pose captured at the start of each slash: the coil blends from here (no snap when chaining) */
  private readonly slashFrom: BodyPose = P({});
  private prevSlash = -1;
  private prevCombo = -1;
  private readonly swooshPivot = new THREE.Group();
  private readonly swoosh: THREE.Mesh;
  private readonly swooshMat: THREE.MeshBasicMaterial;
  private swooshT = 1;
  private swooshScale = 1;
  private readonly white = new THREE.Color(1, 1, 1);
  private scarfLift = 0;
  private scarfSway = 0;
  private readonly vB = new THREE.Vector3();
  private readonly vT = new THREE.Vector3();
  private readonly tmpCol = new THREE.Color();
  private readonly gold = new THREE.Color(1.0, 0.78, 0.35);
  private readonly gray = new THREE.Color(0.6, 0.65, 0.7);
  static readonly STAND_HIP = 0.98;

  constructor(scene: THREE.Scene) {
    this.armorMat = new THREE.MeshStandardMaterial({ color: 0x46505e, metalness: 0.75, roughness: 0.34, flatShading: true });
    const plateMat = new THREE.MeshStandardMaterial({ color: 0x5c6878, metalness: 0.8, roughness: 0.28, flatShading: true });
    const darkMat = new THREE.MeshStandardMaterial({ color: 0x0e1116, metalness: 0.5, roughness: 0.6, flatShading: true });
    const bronze = new THREE.MeshStandardMaterial({ color: 0x6e5532, metalness: 0.9, roughness: 0.35, flatShading: true });
    const bladeMat = new THREE.MeshStandardMaterial({ color: 0x1b1e24, metalness: 0.85, roughness: 0.25 });
    this.glowMat = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0x22e6ff, emissiveIntensity: 0.9 });
    this.edgeMat = new THREE.MeshStandardMaterial({ color: 0x0a0a0a, emissive: 0x22e6ff, emissiveIntensity: 0.9, metalness: 0.9, roughness: 0.2 });
    this.scarfMat = new THREE.MeshStandardMaterial({ color: 0x0a1418, emissive: 0x22e6ff, emissiveIntensity: 0.35, transparent: true, opacity: 0.9, side: THREE.DoubleSide, roughness: 0.8 });
    const M = (g: THREE.BufferGeometry, m: THREE.Material, parent: THREE.Object3D, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) => {
      const o = new THREE.Mesh(g, m);
      o.position.set(x, y, z);
      o.rotation.set(rx, ry, rz);
      o.scale.set(sx, sy, sz);
      parent.add(o);
      return o;
    };

    this.root.add(this.spinner);
    this.spinner.add(this.hips);
    this.hips.position.y = PlayerModel.STAND_HIP;

    // pelvis + kusazuri (layered waist plates)
    M(new THREE.CylinderGeometry(0.2, 0.24, 0.2, 8), darkMat, this.hips, 0, 0, 0, 0, 0, 0, 1, 1, 0.8);
    for (let k = 0; k < 6; k++) {
      const a = (k / 6) * Math.PI * 2 + Math.PI / 6;
      const front = Math.abs(Math.sin(a) - 1) < 0.6;
      M(new THREE.BoxGeometry(0.2, 0.34, 0.035), k % 2 ? plateMat : this.armorMat, this.hips, Math.cos(a) * 0.24, -0.17, Math.sin(a) * 0.2, 0.22, -a + Math.PI / 2, 0, 1, front ? 0.85 : 1, 1);
      M(new THREE.BoxGeometry(0.2, 0.025, 0.04), bronze, this.hips, Math.cos(a) * 0.27, -0.33, Math.sin(a) * 0.22, 0.22, -a + Math.PI / 2, 0);
    }

    // legs: thigh -> knee -> shin -> foot (tapered octagonal segments + armor plates)
    for (const [thigh, knee, s] of [
      [this.thighL, this.kneeL, 1],
      [this.thighR, this.kneeR, -1],
    ] as const) {
      thigh.position.set(s * 0.12, -0.06, 0);
      this.hips.add(thigh);
      M(new THREE.CylinderGeometry(0.1, 0.075, 0.42, 8), darkMat, thigh, 0, -0.21, 0);
      M(new THREE.BoxGeometry(0.15, 0.3, 0.05), this.armorMat, thigh, 0, -0.2, 0.085, -0.05, 0, 0);
      knee.position.y = -0.43;
      thigh.add(knee);
      M(new THREE.IcosahedronGeometry(0.075, 0), plateMat, knee, 0, 0, 0.05);
      M(new THREE.CylinderGeometry(0.075, 0.055, 0.42, 8), darkMat, knee, 0, -0.21, 0);
      M(new THREE.BoxGeometry(0.13, 0.36, 0.05), this.armorMat, knee, 0, -0.2, 0.07, 0.05, 0, 0);
      M(new THREE.BoxGeometry(0.11, 0.07, 0.26), plateMat, knee, 0, -0.45, 0.05);
    }

    // torso: abdomen + broad tapered chest, layered plates, stance vents, spine
    this.torso.position.y = 0.1;
    this.hips.add(this.torso);
    M(new THREE.CylinderGeometry(0.18, 0.2, 0.2, 8), darkMat, this.torso, 0, 0.08, 0);
    M(new THREE.CylinderGeometry(0.32, 0.2, 0.44, 8), this.armorMat, this.torso, 0, 0.38, 0, 0, 0, 0, 1, 1, 0.72);
    M(new THREE.BoxGeometry(0.44, 0.2, 0.05), plateMat, this.torso, 0, 0.47, 0.17, -0.18, 0, 0);
    M(new THREE.BoxGeometry(0.38, 0.12, 0.05), this.armorMat, this.torso, 0, 0.32, 0.16, -0.05, 0, 0);
    for (const s of [-1, 1]) M(new THREE.BoxGeometry(0.03, 0.12, 0.02), this.glowMat, this.torso, s * 0.13, 0.33, 0.19); // vents
    M(new THREE.BoxGeometry(0.04, 0.34, 0.03), this.glowMat, this.torso, 0, 0.36, -0.17); // spine
    // layered samurai pauldrons (o-sode)
    for (const s of [-1, 1]) {
      for (let k = 0; k < 3; k++) {
        M(new THREE.BoxGeometry(0.26, 0.04, 0.3), k === 1 ? plateMat : this.armorMat, this.torso, s * (0.36 + k * 0.03), 0.6 - k * 0.075, 0, 0, 0, s * -(0.35 + k * 0.18));
      }
      M(new THREE.BoxGeometry(0.22, 0.015, 0.02), bronze, this.torso, s * 0.42, 0.45, 0.14, 0, 0, s * -0.7);
    }

    // kabuto helmet: bowl, flared neck guard, mask with optic slit, sharp kuwagata horns
    this.head.position.y = 0.64;
    this.torso.add(this.head);
    M(new THREE.CylinderGeometry(0.06, 0.08, 0.1, 6), darkMat, this.head, 0, 0.02, 0);
    M(new THREE.SphereGeometry(0.16, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2), this.armorMat, this.head, 0, 0.16, -0.01);
    M(new THREE.CylinderGeometry(0.17, 0.27, 0.12, 8, 1, true), plateMat, this.head, 0, 0.12, -0.03);
    M(new THREE.BoxGeometry(0.22, 0.13, 0.05), darkMat, this.head, 0, 0.13, 0.13);
    M(new THREE.BoxGeometry(0.17, 0.022, 0.02), this.glowMat, this.head, 0, 0.16, 0.16);
    for (const s of [-1, 1]) {
      M(new THREE.ConeGeometry(0.022, 0.4, 4), bronze, this.head, s * 0.1, 0.42, 0.1, 0.32, 0, s * -0.5);
      M(new THREE.ConeGeometry(0.03, 0.14, 4), bronze, this.head, s * 0.05, 0.3, 0.14, 0.2, 0, s * -0.3);
    }
    M(new THREE.ConeGeometry(0.025, 0.16, 4), bronze, this.head, 0, 0.34, 0.16, 0.25, 0, 0);

    // arms: shoulder -> upper arm -> elbow -> forearm/bracer -> hand
    const buildArm = (shoulder: THREE.Group, elbow: THREE.Group, x: number) => {
      shoulder.position.set(x, 0.54, 0);
      this.torso.add(shoulder);
      M(new THREE.SphereGeometry(0.08, 8, 6), darkMat, shoulder);
      M(new THREE.CylinderGeometry(0.072, 0.062, 0.3, 8), darkMat, shoulder, 0, -0.16, 0);
      elbow.position.y = -0.31;
      shoulder.add(elbow);
      M(new THREE.IcosahedronGeometry(0.06, 0), plateMat, elbow);
      M(new THREE.CylinderGeometry(0.066, 0.052, 0.28, 8), darkMat, elbow, 0, -0.15, 0);
      M(new THREE.BoxGeometry(0.11, 0.2, 0.1), this.armorMat, elbow, 0, -0.15, 0);
      M(new THREE.BoxGeometry(0.08, 0.08, 0.09), darkMat, elbow, 0, -0.32, 0);
    };
    buildArm(this.armR, this.elbowR, -0.34);
    buildArm(this.armL, this.elbowL, 0.34);

    // katana (2.5 u): wrapped tsuka, bronze tsuba, habaki, curved obsidian blade, thin glowing edge
    this.wristR.position.y = -0.32;
    this.elbowR.add(this.wristR);
    M(new THREE.CylinderGeometry(0.032, 0.035, 0.42, 8), darkMat, this.wristR, 0, 0.1, 0);
    for (let k = 0; k < 4; k++) M(new THREE.CylinderGeometry(0.037, 0.037, 0.018, 8), bronze, this.wristR, 0, 0.27 - k * 0.11, 0);
    M(new THREE.CylinderGeometry(0.1, 0.1, 0.022, 10), bronze, this.wristR, 0, -0.13, 0);
    M(new THREE.CylinderGeometry(0.085, 0.085, 0.03, 10), darkMat, this.wristR, 0, -0.15, 0);
    M(new THREE.BoxGeometry(0.03, 0.06, 0.07), bronze, this.wristR, 0, -0.19, 0);
    let seg: THREE.Object3D = this.wristR;
    let segY = -0.22;
    const SEG_LEN = 0.52;
    for (let k = 0; k < 4; k++) {
      const holder = new THREE.Group();
      holder.position.y = segY;
      holder.rotation.x = k === 0 ? 0 : 0.045; // gentle sori (curvature)
      seg.add(holder);
      M(new THREE.BoxGeometry(0.022, SEG_LEN, 0.075 - k * 0.006), bladeMat, holder, 0, -SEG_LEN / 2, 0);
      M(new THREE.BoxGeometry(0.008, SEG_LEN, 0.01), this.edgeMat, holder, 0, -SEG_LEN / 2, 0.04 - k * 0.003);
      seg = holder;
      segY = -SEG_LEN;
    }
    M(new THREE.ConeGeometry(0.03, 0.12, 4), bladeMat, seg, 0, -SEG_LEN - 0.05, 0.005, Math.PI, 0, 0, 0.7, 1, 1);
    this.bladeBase.position.y = -0.22;
    this.wristR.add(this.bladeBase);
    this.bladeTip.position.y = -SEG_LEN - 0.1;
    seg.add(this.bladeTip);
    this.flareMat = new THREE.MeshBasicMaterial({ color: 0xffd34d, transparent: true, opacity: 0, depthWrite: false, toneMapped: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending });
    this.flare = M(new THREE.CircleGeometry(0.35, 4), this.flareMat, this.wristR, 0, -0.9, 0.05);

    // 5-segment flowing energy scarf
    let parent: THREE.Object3D = this.torso;
    const segGeo = new THREE.PlaneGeometry(0.22, 0.24);
    segGeo.translate(0, -0.12, 0);
    for (let i = 0; i < 5; i++) {
      const g = new THREE.Group();
      if (i === 0) g.position.set(0, 0.6, -0.17);
      else g.position.set(0, -0.24, 0);
      parent.add(g);
      const m = M(segGeo, this.scarfMat, g);
      m.scale.x = 1 - i * 0.13;
      this.scarf.push(g);
      parent = g;
    }

    // ground decorations: contact shadow + subtle stance ring
    const shadow = new THREE.Mesh(new THREE.CircleGeometry(0.62, 28), new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.55, depthWrite: false }));
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.y = 0.03;
    this.ground.add(shadow);
    this.ringMat = new THREE.MeshBasicMaterial({ color: 0x22e6ff, transparent: true, opacity: 0.35, depthWrite: false, toneMapped: false });
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.78, 0.84, 48), this.ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.035;
    this.ground.add(ring);
    scene.add(this.ground);

    this.trail = new BladeTrail(scene);

    // anime swoosh: a crescent of light in the plane of each cut (bright outer edge, comet tail)
    const arc = new THREE.RingGeometry(1.15, 2.55, 40, 2, -Math.PI / 2 - 1.25, 2.5);
    arc.rotateX(-Math.PI / 2); // lie in the horizontal plane; the arc spans the character's front
    const n = arc.attributes.position.count;
    const rgba = new Float32Array(n * 4);
    const pa = arc.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < n; i++) {
      const x = pa.getX(i);
      const z = pa.getZ(i);
      const r = Math.hypot(x, z);
      const radial = Math.pow(Math.min(1, Math.max(0, (r - 1.15) / 1.4)), 2.2); // bright at the outer edge
      const th = Math.atan2(-z, x); // ring angle
      const along = Math.min(1, Math.max(0, (th - (-Math.PI / 2 - 1.25)) / 2.5)); // 0 tail → 1 head
      const a = radial * Math.pow(along, 1.6);
      rgba[i * 4] = rgba[i * 4 + 1] = rgba[i * 4 + 2] = 1;
      rgba[i * 4 + 3] = a;
    }
    arc.setAttribute('color', new THREE.BufferAttribute(rgba, 4));
    this.swooshMat = new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    this.swoosh = new THREE.Mesh(arc, this.swooshMat);
    this.swoosh.renderOrder = 6;
    this.swooshPivot.position.set(0, 1.3, 0.15);
    this.swooshPivot.add(this.swoosh);
    this.swoosh.visible = false;
    this.root.add(this.swooshPivot);
    scene.add(this.root);
  }

  /**
   * Fire the swoosh for combo cut `combo` (A high-right→low-left, B rising, C flat heavy).
   * Mirrored so the bright head always leads in the direction of the swing.
   */
  private startSwoosh(combo: number, color: THREE.Color): void {
    const c = combo % 3;
    this.swooshT = 0;
    this.swoosh.visible = true;
    // roll the cut plane about the forward axis; mirror for right→left vs left→right
    // A and B share the diagonal plane (right side high) and differ only in direction (mirror)
    this.swooshPivot.rotation.set(c === 2 ? 0.08 : 0.15, 0, c === 0 ? -0.75 : c === 1 ? -0.62 : 0.05);
    this.swoosh.scale.set(c === 1 ? -1 : 1, 1, 1);
    this.swooshScale = c === 2 ? 1.12 : 1;
    this.swooshMat.color.copy(color).lerp(this.white, 0.35).multiplyScalar(1.6);
  }

  setStanceColor(c: THREE.Color): void {
    this.edgeMat.emissive.copy(c);
    this.glowMat.emissive.copy(c);
    this.scarfMat.emissive.copy(c);
    this.ringMat.color.copy(c).multiplyScalar(0.6);
  }

  /** World positions of both hands (for tuning / tests). */
  handPositions(r: THREE.Vector3, l: THREE.Vector3): void {
    this.root.updateMatrixWorld(true);
    this.wristR.getWorldPosition(r);
    this.elbowL.localToWorld(l.set(0, -0.32, 0));
  }

  animate(a: PlayerAnimInput): void {
    const dt = a.dt;
    this.setStanceColor(a.stanceColor);
    this.edgeMat.emissiveIntensity = a.parryFlash > 0.5 ? 1.6 : 0.9;
    if (a.parryFlash > 0.5) this.edgeMat.emissive.copy(this.gold);

    const air = a.y > 0.05;
    const moving = a.speed > 0.6 && !air && !a.dashing;
    this.stride += dt * (moving ? 2.4 + a.speed * 0.95 : 0) * (a.fwd < -0.3 ? -1 : 1);
    const runK = Math.min(1, a.speed / 8);
    const s = Math.sin(this.stride);
    const c = Math.cos(this.stride);

    // ---------------- upper body target pose
    let target: BodyPose = moving ? lerpBody(this.tmp, CHUDAN, RUN, runK) : CHUDAN;
    let direct = false;
    let spin = 0;
    if (a.guarding) target = GUARD;
    if (a.slash >= 0) {
      const v = SLASH[a.combo % 3];
      const [pc, ps] = SLASH_PHASES;
      const p = a.slash;
      // a new slash began (fresh, or chained off the previous one): coil from wherever the body IS
      if (this.prevSlash < 0 || p < this.prevSlash - 0.05 || a.combo !== this.prevCombo) {
        for (const k of KEYS) this.slashFrom[k] = this.cur[k];
      }
      // swoosh fires the instant the blade snaps through
      if (p >= pc && (this.prevSlash < pc || a.combo !== this.prevCombo)) this.startSwoosh(a.combo, a.stanceColor);
      if (p < pc) lerpBody(this.tmp, this.slashFrom, v[0], smoothstep(p / pc)); // gentle start, settles into the coil
      else if (p < pc + ps) lerpBody(this.tmp, v[0], v[1], easeSnap((p - pc) / ps));
      else lerpBody(this.tmp, v[1], v[2], easeOutBack((p - pc - ps) / (1 - pc - ps)));
      target = this.tmp;
      direct = true;
    }
    this.prevSlash = a.slash;
    this.prevCombo = a.slash >= 0 ? a.combo : -1;
    // swoosh: sweeps ~0.5 rad along the cut while expanding and fading (0.2 s)
    if (this.swoosh.visible) {
      this.swooshT += dt / 0.2;
      const k = Math.min(1, this.swooshT);
      this.swoosh.rotation.y = (this.swoosh.scale.x > 0 ? 1 : -1) * (0.45 - k * 0.6);
      const s = this.swooshScale * (0.88 + 0.22 * easeOutCubic(k));
      this.swoosh.scale.set(Math.sign(this.swoosh.scale.x) * s, 1, s);
      this.swooshMat.opacity = k < 0.25 ? k / 0.25 : Math.pow(1 - (k - 0.25) / 0.75, 1.5);
      if (k >= 1) this.swoosh.visible = false;
    }
    if (a.whirl >= 0) {
      target = WHIRL;
      spin = -a.whirl * Math.PI * 4;
      direct = true;
    }
    if (a.shock >= 0) target = SHOCK;
    if (a.ultRaise) target = ULT_RAISE;
    if (a.ultSpin >= 0) {
      target = WHIRL;
      spin = -easeOutCubic(a.ultSpin) * Math.PI * 2;
      direct = true;
    }
    if (a.dashing) target = RUN;
    const rate = a.guarding ? 38 : 20;
    for (const k of KEYS) this.cur[k] = direct ? target[k] : damp(this.cur[k], target[k], rate, dt);
    const b = this.cur;

    // ---------------- legs: low athletic stance, real knee bends, lunge on attacks
    let thL = -0.16;
    let thR = -0.16;
    let knL = 0.3;
    let knR = 0.3;
    if (moving) {
      thL = -0.16 - s * 0.75 * runK;
      thR = -0.16 + s * 0.75 * runK;
      knL = 0.3 + Math.max(0, c) * 1.15 * runK;
      knR = 0.3 + Math.max(0, -c) * 1.15 * runK;
    }
    if (a.slash >= 0 || a.guarding) {
      // front (left) foot steps in, rear (right) leg braces
      thL = -0.55;
      knL = 0.5;
      thR = 0.3;
      knR = 0.32;
    }
    if (air) {
      thL = thR = -1.05;
      knL = knR = 1.7;
    }
    if (a.dashing) {
      thL = -0.7;
      thR = 0.6;
      knL = 0.6;
      knR = 1.1;
    }
    const lr = 22;
    this.thighL.rotation.x = damp(this.thighL.rotation.x, thL, lr, dt);
    this.thighR.rotation.x = damp(this.thighR.rotation.x, thR, lr, dt);
    this.kneeL.rotation.x = damp(this.kneeL.rotation.x, knL, lr, dt);
    this.kneeR.rotation.x = damp(this.kneeR.rotation.x, knR, lr, dt);

    // ---------------- hips / torso: breathing, hip sway, run lean
    const breath = Math.sin(a.t * 2.1) * 0.012;
    const bob = moving ? Math.abs(s) * 0.05 * runK : breath;
    this.hips.position.y = PlayerModel.STAND_HIP + b.hipY + bob - (air ? 0.15 : 0);
    this.hips.rotation.y = -(b.hipYaw + (moving ? s * 0.12 * runK : 0));
    this.hips.rotation.z = moving ? c * 0.04 * runK : 0;
    let pitch = b.torsoPitch;
    if (a.dashing) pitch = 0.6;
    if (a.hurt) pitch = -0.35;
    this.torso.rotation.x = pitch + breath * 0.5;
    this.torso.rotation.y = -(b.torsoYaw - b.hipYaw * 0.4);
    this.spinner.rotation.y = spin;

    // ---------------- arms (mirrored: authored right-positive)
    this.armR.rotation.set(b.rx, -b.ry, -b.rz, 'YXZ');
    this.elbowR.rotation.x = b.re;
    this.wristR.rotation.set(b.rwx, 0, -b.rwz);
    const runSwing = moving && a.slash < 0 && !a.guarding ? s * 0.5 * runK : 0;
    this.armL.rotation.set(b.lx + runSwing, -b.ly, -b.lz, 'YXZ');
    this.elbowL.rotation.x = b.le;

    // ---------------- scarf: lifts with speed, sways with turning, flutters
    const lift = Math.min(1.3, a.speed / 7) + (a.dashing ? 0.4 : 0);
    this.scarfLift = damp(this.scarfLift, lift, 5, dt);
    this.scarfSway = damp(this.scarfSway, -a.turnRate * 0.06, 4, dt);
    for (let i = 0; i < this.scarf.length; i++) {
      const seg = this.scarf[i];
      const flutter = Math.sin(a.t * (6 + i * 1.5) - i * 0.8) * (0.08 + this.scarfLift * 0.12);
      seg.rotation.x = (i === 0 ? -0.3 - this.scarfLift * 0.85 : -this.scarfLift * 0.14) + flutter;
      seg.rotation.y = this.scarfSway * (i + 1) * 0.3;
    }

    // ---------------- parry flare (small, crisp)
    this.flareMat.opacity = Math.min(0.9, a.parryFlash);
    this.flare.scale.setScalar(0.4 + a.parryFlash * 0.8);
    this.flare.rotation.z += dt * 9;

    this.hips.rotation.x = a.dead ? damp(this.hips.rotation.x, -1.3, 3, dt) : 0;
    this.armorMat.emissive.setRGB(a.hurt ? 0.5 : 0, 0, a.hurt ? 0.04 : 0);

    // ---------------- blade trail (slashes, whirlwind, severance)
    this.root.updateMatrixWorld(true);
    this.bladeBase.getWorldPosition(this.vB);
    this.bladeTip.getWorldPosition(this.vT);
    const [pc] = SLASH_PHASES;
    const power = (a.slash >= pc * 0.8 && a.slash <= 0.9) || a.whirl >= 0 || a.ultSpin >= 0 ? 1 : 0;
    this.tmpCol.copy(a.stanceColor).lerp(this.gray, 0.35);
    this.trail.push(this.vB, this.vT, power, this.tmpCol);
  }
}

// ------------------------------------------------------------------ elite rig

export const RigPose = { Walk: 0, Windup: 1, Strike: 2, PerilWindup: 3, Thrust: 4, Stagger: 5, Recover: 6, Spawn: 7 } as const;
export type RigPoseId = (typeof RigPose)[keyof typeof RigPose];

/** Dark-crimson horned blade-pathogen (~2.5 u): low stalking stride, coiled shoulder-twist wind-ups. */
export class EliteRig {
  readonly root = new THREE.Group();
  private readonly hips = new THREE.Group();
  private readonly torso = new THREE.Group();
  private readonly armR = new THREE.Group();
  private readonly armL = new THREE.Group();
  private readonly thighs: THREE.Group[] = [];
  private readonly knees: THREE.Group[] = [];
  readonly bodyMat: THREE.MeshStandardMaterial;
  /** blade edge + core: carries the telegraph glint */
  readonly glowMat: THREE.MeshStandardMaterial;
  private stride = 0;

  constructor(scene: THREE.Scene) {
    this.bodyMat = new THREE.MeshStandardMaterial({ color: 0x3a0a12, metalness: 0.6, roughness: 0.32, flatShading: true });
    const darkMat = new THREE.MeshStandardMaterial({ color: 0x140406, metalness: 0.4, roughness: 0.6, flatShading: true });
    const bladeMat = new THREE.MeshStandardMaterial({ color: 0x1a1214, metalness: 0.85, roughness: 0.25 });
    this.glowMat = new THREE.MeshStandardMaterial({ color: 0x080202, emissive: 0xff5a20, emissiveIntensity: 1.0 });
    const M = (g: THREE.BufferGeometry, m: THREE.Material, p: THREE.Object3D, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) => {
      const o = new THREE.Mesh(g, m);
      o.position.set(x, y, z);
      o.rotation.set(rx, ry, rz);
      p.add(o);
      return o;
    };
    this.root.add(this.hips);
    this.hips.position.y = 1.08;
    M(new THREE.CylinderGeometry(0.24, 0.28, 0.25, 6), darkMat, this.hips);
    for (const s of [-1, 1]) {
      const th = new THREE.Group();
      th.position.set(s * 0.2, -0.05, 0);
      this.hips.add(th);
      M(new THREE.CylinderGeometry(0.13, 0.08, 0.6, 6), this.bodyMat, th, 0, -0.3, 0.05, -0.25, 0, 0);
      const kn = new THREE.Group();
      kn.position.set(0, -0.58, 0.18);
      th.add(kn);
      M(new THREE.CylinderGeometry(0.08, 0.05, 0.62, 6), darkMat, kn, 0, -0.28, -0.1, 0.35, 0, 0);
      M(new THREE.ConeGeometry(0.07, 0.3, 4), this.bodyMat, kn, 0, -0.56, 0.05, Math.PI / 2, 0, 0);
      this.thighs.push(th);
      this.knees.push(kn);
    }
    this.hips.add(this.torso);
    M(new THREE.CylinderGeometry(0.46, 0.28, 0.85, 6), this.bodyMat, this.torso, 0, 0.45, 0);
    M(new THREE.IcosahedronGeometry(0.13, 0), this.glowMat, this.torso, 0, 0.5, 0.36);
    for (let k = 0; k < 3; k++) M(new THREE.ConeGeometry(0.07, 0.4, 4), darkMat, this.torso, 0, 0.75 - k * 0.2, -0.38, -1.0, 0, 0);
    M(new THREE.DodecahedronGeometry(0.25, 0), darkMat, this.torso, 0, 1.08, 0.08);
    M(new THREE.BoxGeometry(0.26, 0.03, 0.05), this.glowMat, this.torso, 0, 1.1, 0.3);
    for (const s of [-1, 1]) {
      M(new THREE.ConeGeometry(0.06, 0.6, 4), this.bodyMat, this.torso, s * 0.2, 1.38, 0, 0.3, 0, s * -0.55);
      M(new THREE.ConeGeometry(0.16, 0.42, 4), this.bodyMat, this.torso, s * 0.52, 0.86, 0, 0, 0, s * -1.1);
    }
    // right arm + dark blade with a thin glowing edge
    this.armR.position.set(-0.55, 0.8, 0);
    this.torso.add(this.armR);
    M(new THREE.CylinderGeometry(0.09, 0.07, 0.75, 6), this.bodyMat, this.armR, 0, -0.37, 0);
    M(new THREE.BoxGeometry(0.05, 1.7, 0.18), bladeMat, this.armR, 0, -1.55, 0.05);
    M(new THREE.BoxGeometry(0.015, 1.7, 0.02), this.glowMat, this.armR, 0, -1.55, 0.15);
    M(new THREE.ConeGeometry(0.09, 0.3, 3), bladeMat, this.armR, 0, -2.5, 0.05, Math.PI, 0, 0);
    this.armL.position.set(0.55, 0.8, 0);
    this.torso.add(this.armL);
    M(new THREE.CylinderGeometry(0.09, 0.07, 0.75, 6), this.bodyMat, this.armL, 0, -0.37, 0);
    for (let k = -1; k <= 1; k++) M(new THREE.ConeGeometry(0.03, 0.3, 3), darkMat, this.armL, k * 0.06, -0.85, 0.05, Math.PI, 0, 0);
    this.root.visible = false;
    scene.add(this.root);
  }

  update(x: number, y: number, z: number, yaw: number, speed: number, pose: RigPoseId, prog: number, t: number, dt: number, scale: number): void {
    this.root.visible = true;
    this.root.position.set(x, y, z);
    this.root.rotation.y = yaw;
    this.root.scale.setScalar(scale);
    const moving = speed > 0.5 && (pose === RigPose.Walk || pose === RigPose.Recover);
    this.stride += dt * (moving ? 1.8 + speed * 0.9 : 0);
    const s = Math.sin(this.stride);
    const runK = Math.min(1, speed / 4);
    let ax = -0.4;
    let ay = 0.15;
    let lx = 0.1;
    let lean = moving ? 0.32 : 0.18; // predatory forward pitch
    let twist = moving ? s * 0.1 : 0;
    let hipY = 1.02 + (moving ? Math.abs(s) * 0.025 : Math.sin(t * 2.2) * 0.01);
    let thA = moving ? s * 0.55 * runK : 0;
    let knee = 0.25;
    let rate = 12;
    switch (pose) {
      case RigPose.Windup:
        ax = -2.9 - 0.25 * prog; // blade coiled overhead with a shoulder twist
        ay = 0.35;
        twist = 0.45;
        lean = -0.2;
        lx = -0.6;
        rate = 22;
        break;
      case RigPose.Strike:
        ax = -0.5;
        ay = -0.25;
        twist = -0.35;
        lean = 0.6;
        hipY = 0.92;
        thA = 0.45;
        rate = 60;
        break;
      case RigPose.PerilWindup:
        ax = -1.35;
        ay = 0.95;
        twist = 0.5;
        lean = -0.05;
        lx = -1.2;
        rate = 20;
        break;
      case RigPose.Thrust:
        ax = -1.57;
        ay = -0.05;
        lean = 0.7;
        rate = 50;
        thA = 0.7;
        break;
      case RigPose.Recover:
        lean = 0.05;
        break;
      case RigPose.Stagger:
        ax = 0.2;
        lx = 0.2;
        lean = 0.75;
        hipY = 0.75;
        thA = -0.9;
        knee = 1.2;
        rate = 8;
        break;
      case RigPose.Spawn:
        lean = 0.9;
        hipY = 0.6;
        break;
      default:
        break;
    }
    this.hips.position.y = damp(this.hips.position.y, hipY, 12, dt);
    this.torso.rotation.x = damp(this.torso.rotation.x, lean, 10, dt);
    this.torso.rotation.y = damp(this.torso.rotation.y, -twist, rate * 0.6, dt);
    this.armR.rotation.set(damp(this.armR.rotation.x, ax, rate, dt), damp(this.armR.rotation.y, -ay, rate, dt), -0.15, 'YXZ');
    this.armL.rotation.set(damp(this.armL.rotation.x, lx + (moving ? -s * 0.45 : 0), 10, dt), 0, 0.2, 'YXZ');
    this.thighs[0].rotation.x = damp(this.thighs[0].rotation.x, pose === RigPose.Stagger ? thA : -thA, 14, dt);
    this.thighs[1].rotation.x = damp(this.thighs[1].rotation.x, thA, 14, dt);
    this.knees[0].rotation.x = damp(this.knees[0].rotation.x, knee + (moving ? Math.max(0, -s) * 0.5 : 0), 12, dt);
    this.knees[1].rotation.x = damp(this.knees[1].rotation.x, knee + (moving ? Math.max(0, s) * 0.5 : 0), 12, dt);
  }

  hide(): void {
    this.root.visible = false;
  }
}
