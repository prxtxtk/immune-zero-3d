import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/**
 * Procedural character models — zero external assets.
 * Convention: +Z is "forward", y = 0 is the ground, `rotation.y = yaw` faces (sin yaw, cos yaw).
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

/** Vertex-colour tiers: dark chitin barely takes the instance tint; GLOW parts take it fully (and bloom). */
const CHITIN: RGB = [0.13, 0.05, 0.1];
const MID: RGB = [0.38, 0.16, 0.28];
const GLOW: RGB = [1, 1, 1];

// ------------------------------------------------------------------ instanced swarm geometries

/** Hunched spiked bio-stalker with twin forward scythes, ~1.7 units tall. */
export function buildSwarmerGeometry(): THREE.BufferGeometry {
  const P: THREE.BufferGeometry[] = [];
  // hunched torso
  P.push(part(new THREE.IcosahedronGeometry(0.5, 1), CHITIN, mtx(0, 1.0, 0, 0.45, 0, 0, 0.9, 0.72, 1.35)));
  // glowing core
  P.push(part(new THREE.IcosahedronGeometry(0.2, 0), GLOW, mtx(0, 0.92, 0.38)));
  // head (cone pointing forward) + optic slit
  P.push(part(new THREE.ConeGeometry(0.22, 0.62, 5), MID, mtx(0, 1.18, 0.82, Math.PI / 2 + 0.25, 0, 0)));
  P.push(part(new THREE.BoxGeometry(0.34, 0.05, 0.05), GLOW, mtx(0, 1.26, 0.72, 0.25, 0, 0)));
  // dorsal spikes
  for (let k = 0; k < 4; k++) {
    P.push(part(new THREE.ConeGeometry(0.09, 0.5 - k * 0.06, 4), k === 0 ? MID : CHITIN, mtx(0, 1.42 - k * 0.06, 0.2 - k * 0.28, -0.45, 0, 0)));
  }
  // twin scythe blades sweeping forward-down from the shoulders
  for (const s of [-1, 1]) {
    P.push(part(new THREE.ConeGeometry(0.1, 1.25, 3), GLOW, mtx(s * 0.45, 1.12, 0.55, 2.05, 0, s * -0.25, 1, 1, 0.3)));
    P.push(part(new THREE.IcosahedronGeometry(0.13, 0), CHITIN, mtx(s * 0.42, 1.2, 0.25)));
  }
  // four spindly legs
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      P.push(part(new THREE.ConeGeometry(0.07, 1.05, 4), CHITIN, mtx(sx * 0.38, 0.5, sz * 0.3, Math.PI + sz * 0.25, 0, sx * -0.35)));
    }
  }
  return merge(P);
}

/** Bulbous spore-launcher sac on three stalks, ~1.7 units tall. */
export function buildShooterGeometry(): THREE.BufferGeometry {
  const P: THREE.BufferGeometry[] = [];
  P.push(part(new THREE.IcosahedronGeometry(0.62, 1), MID, mtx(0, 1.15, 0, 0, 0, 0, 1, 1.12, 1)));
  P.push(part(new THREE.CylinderGeometry(0.2, 0.26, 0.32, 8), GLOW, mtx(0, 1.2, 0.58, Math.PI / 2, 0, 0)));
  for (let k = 0; k < 7; k++) {
    const a = (k / 7) * Math.PI * 2;
    P.push(part(new THREE.IcosahedronGeometry(0.11, 0), GLOW, mtx(Math.cos(a) * 0.55, 1.45 + Math.sin(k * 2.1) * 0.2, Math.sin(a) * 0.55 - 0.1)));
  }
  P.push(part(new THREE.ConeGeometry(0.12, 0.45, 5), CHITIN, mtx(0, 1.85, -0.05)));
  for (let k = 0; k < 3; k++) {
    const a = (k / 3) * Math.PI * 2 + 0.5;
    P.push(part(new THREE.ConeGeometry(0.09, 0.9, 4), CHITIN, mtx(Math.cos(a) * 0.32, 0.42, Math.sin(a) * 0.32, Math.PI + Math.sin(a) * 0.35, 0, -Math.cos(a) * 0.35)));
  }
  return merge(P);
}

/** Single-mesh elite fallback when more elites are alive than articulated rigs exist. */
export function buildEliteGeometry(): THREE.BufferGeometry {
  const P: THREE.BufferGeometry[] = [];
  P.push(part(new THREE.CylinderGeometry(0.45, 0.3, 0.85, 6), CHITIN, mtx(0, 1.6, 0)));
  P.push(part(new THREE.IcosahedronGeometry(0.17, 0), GLOW, mtx(0, 1.7, 0.33)));
  P.push(part(new THREE.DodecahedronGeometry(0.26, 0), MID, mtx(0, 2.2, 0.05)));
  for (const s of [-1, 1]) {
    P.push(part(new THREE.ConeGeometry(0.06, 0.55, 4), MID, mtx(s * 0.2, 2.5, 0, 0, 0, s * -0.6)));
    P.push(part(new THREE.BoxGeometry(0.18, 1.1, 0.2), CHITIN, mtx(s * 0.22, 0.6, 0, 0, 0, s * 0.08)));
  }
  P.push(part(new THREE.BoxGeometry(0.08, 1.6, 0.2), GLOW, mtx(-0.65, 1.5, 0.6, 0.9, 0, 0)));
  return merge(P);
}

// ------------------------------------------------------------------ blade-ribbon trail

const TRAIL_N = 28;

/** Ribbon swept between a blade's base and tip over the last N frames. Additive: black = invisible. */
export class BladeTrail {
  readonly mesh: THREE.Mesh;
  private readonly pos: Float32Array;
  private readonly col: Float32Array;
  private readonly base: Float32Array = new Float32Array(TRAIL_N * 3);
  private readonly tip: Float32Array = new Float32Array(TRAIL_N * 3);
  private readonly power: Float32Array = new Float32Array(TRAIL_N);
  private readonly geo: THREE.BufferGeometry;
  private primed = false;

  constructor(scene: THREE.Scene, width = 1) {
    void width;
    this.geo = new THREE.BufferGeometry();
    this.pos = new Float32Array(TRAIL_N * 2 * 3);
    this.col = new Float32Array(TRAIL_N * 2 * 3);
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('color', new THREE.BufferAttribute(this.col, 3).setUsage(THREE.DynamicDrawUsage));
    const idx: number[] = [];
    for (let i = 0; i < TRAIL_N - 1; i++) {
      const a = i * 2;
      idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    this.geo.setIndex(idx);
    this.mesh = new THREE.Mesh(
      this.geo,
      new THREE.MeshBasicMaterial({
        vertexColors: true,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
        toneMapped: false,
      }),
    );
    this.mesh.frustumCulled = false;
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
    this.base.copyWithin(3, 0, (TRAIL_N - 1) * 3);
    this.tip.copyWithin(3, 0, (TRAIL_N - 1) * 3);
    this.power.copyWithin(1, 0, TRAIL_N - 1);
    this.base[0] = b.x;
    this.base[1] = b.y;
    this.base[2] = b.z;
    this.tip[0] = t.x;
    this.tip[1] = t.y;
    this.tip[2] = t.z;
    this.power[0] = power;
    for (let i = 0; i < TRAIL_N; i++) {
      const o = i * 6;
      this.pos[o] = this.base[i * 3];
      this.pos[o + 1] = this.base[i * 3 + 1];
      this.pos[o + 2] = this.base[i * 3 + 2];
      this.pos[o + 3] = this.tip[i * 3];
      this.pos[o + 4] = this.tip[i * 3 + 1];
      this.pos[o + 5] = this.tip[i * 3 + 2];
      const k = this.power[i] * (1 - i / TRAIL_N);
      const kb = k * 0.15;
      this.col[o] = color.r * kb;
      this.col[o + 1] = color.g * kb;
      this.col[o + 2] = color.b * kb;
      this.col[o + 3] = color.r * k;
      this.col[o + 4] = color.g * k;
      this.col[o + 5] = color.b * k;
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

// ------------------------------------------------------------------ pose helpers

export interface ArmPose {
  x: number;
  y: number;
  z: number;
  /** wrist pitch / roll (sword angle relative to the forearm) */
  wx: number;
  wz: number;
}

function lerpPose(out: ArmPose, a: ArmPose, b: ArmPose, k: number): ArmPose {
  out.x = a.x + (b.x - a.x) * k;
  out.y = a.y + (b.y - a.y) * k;
  out.z = a.z + (b.z - a.z) * k;
  out.wx = a.wx + (b.wx - a.wx) * k;
  out.wz = a.wz + (b.wz - a.wz) * k;
  return out;
}

function easeOutCubic(k: number): number {
  return 1 - Math.pow(1 - k, 3);
}

function damp(cur: number, target: number, rate: number, dt: number): number {
  return cur + (target - cur) * (1 - Math.exp(-rate * dt));
}

const POSE_IDLE: ArmPose = { x: -0.4, y: 0.2, z: 0.15, wx: -0.62, wz: 0 };
const POSE_RUN: ArmPose = { x: 0.35, y: 0.25, z: 0.2, wx: -0.5, wz: 0 };
// blade held diagonally across the chest (up-left), hand in front of the right breast
const POSE_GUARD: ArmPose = { x: -1.2, y: 0.25, z: 0, wx: -1.4, wz: -0.9 };
// slash A: high right -> low left diagonal
const SLASH_A0: ArmPose = { x: -2.55, y: 1.05, z: 0.35, wx: -0.35, wz: 0 };
const SLASH_A1: ArmPose = { x: -0.85, y: -1.35, z: -0.2, wx: -0.2, wz: 0 };
// slash B: reverse upward cleave, low left -> high right
const SLASH_B0: ArmPose = { x: -0.55, y: -1.1, z: 0, wx: -0.2, wz: 0 };
const SLASH_B1: ArmPose = { x: -2.75, y: 0.95, z: 0.25, wx: -0.45, wz: 0 };
// slash C: heavy horizontal finisher, wound far right, carried through to the left with a body twist
const SLASH_C0: ArmPose = { x: -1.5, y: 1.55, z: 0.1, wx: -0.1, wz: 0 };
const SLASH_C1: ArmPose = { x: -1.6, y: -1.7, z: -0.1, wx: -0.05, wz: 0 };
// abilities
const POSE_WHIRL: ArmPose = { x: -1.55, y: 0.35, z: 0, wx: -0.05, wz: 0 };
const POSE_ULT_RAISE: ArmPose = { x: -3.05, y: 0.1, z: 0, wx: -0.05, wz: 0 };
const POSE_SHOCK: ArmPose = { x: -0.9, y: 0.7, z: 0.4, wx: -0.9, wz: 0 };

export interface PlayerAnimInput {
  dt: number;
  t: number;
  /** planar speed in units/s */
  speed: number;
  /** -1..1 forward component of velocity relative to facing (for backpedal) */
  fwd: number;
  dashing: boolean;
  /** height above ground */
  y: number;
  guarding: boolean;
  /** 0..1 slash progress, or -1 when not slashing */
  slash: number;
  combo: number;
  hurt: boolean;
  parryFlash: number;
  dead: boolean;
  stanceColor: THREE.Color;
  /** yaw turn rate (rad/s), drives scarf sway */
  turnRate: number;
  /** Phage Whirlwind progress 0..1, or -1 */
  whirl: number;
  /** Cytokine Shockwave cast pose progress 0..1, or -1 */
  shock: number;
  /** Phage Severance: katana raised overhead (slow-mo charge) */
  ultRaise: boolean;
  /** Phage Severance 360° release progress 0..1, or -1 */
  ultSpin: number;
}

/**
 * T-Cell Ronin: ~2.0-unit cyber-samurai with articulated limbs, kabuto visor helmet,
 * 3-segment energy scarf and a 2.5-unit Phage-Katana with ribbon trail.
 */
export class PlayerModel {
  readonly root = new THREE.Group();
  /** visual-only yaw offset (spin finisher) applied under root */
  private readonly spinner = new THREE.Group();
  private readonly hips = new THREE.Group();
  private readonly torso = new THREE.Group();
  private readonly head = new THREE.Group();
  private readonly armR = new THREE.Group();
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
  private readonly glowMat: THREE.MeshBasicMaterial;
  private readonly bladeMat: THREE.MeshBasicMaterial;
  private readonly scarfMat: THREE.MeshBasicMaterial;
  private readonly flare: THREE.Mesh;
  private readonly flareMat: THREE.MeshBasicMaterial;
  readonly trail: BladeTrail;

  private stride = 0;
  private readonly arm: ArmPose = { ...POSE_IDLE };
  private readonly tmpPose: ArmPose = { ...POSE_IDLE };
  private scarfLift = 0;
  private scarfSway = 0;
  private readonly vB = new THREE.Vector3();
  private readonly vT = new THREE.Vector3();
  private readonly tmpCol = new THREE.Color();
  private readonly gold = new THREE.Color(3, 2.2, 0.7);

  constructor(scene: THREE.Scene) {
    this.armorMat = new THREE.MeshStandardMaterial({ color: 0x2a3444, metalness: 0.75, roughness: 0.32, flatShading: true });
    const trimMat = new THREE.MeshStandardMaterial({ color: 0x55657c, metalness: 0.85, roughness: 0.25, flatShading: true });
    const darkMat = new THREE.MeshStandardMaterial({ color: 0x111720, metalness: 0.5, roughness: 0.55, flatShading: true });
    this.glowMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.3, 1.9, 2.4), toneMapped: false });
    this.bladeMat = new THREE.MeshBasicMaterial({ color: 0x22e6ff, toneMapped: false });
    this.scarfMat = new THREE.MeshBasicMaterial({
      color: 0x22e6ff,
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    const mesh = (g: THREE.BufferGeometry, m: THREE.Material, parent: THREE.Object3D, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) => {
      const o = new THREE.Mesh(g, m);
      o.position.set(x, y, z);
      o.rotation.set(rx, ry, rz);
      parent.add(o);
      return o;
    };

    this.root.add(this.spinner);
    this.spinner.add(this.hips);
    this.hips.position.y = 0.98;

    // pelvis + armored tassets
    mesh(new THREE.CylinderGeometry(0.2, 0.24, 0.22, 6), darkMat, this.hips);
    mesh(new THREE.BoxGeometry(0.2, 0.34, 0.05), trimMat, this.hips, -0.17, -0.18, 0.15, 0.15, 0, 0.2);
    mesh(new THREE.BoxGeometry(0.2, 0.34, 0.05), trimMat, this.hips, 0.17, -0.18, 0.15, 0.15, 0, -0.2);
    mesh(new THREE.BoxGeometry(0.42, 0.3, 0.05), trimMat, this.hips, 0, -0.16, -0.17, -0.15, 0, 0);

    // legs
    for (const [thigh, knee, s] of [
      [this.thighL, this.kneeL, -1],
      [this.thighR, this.kneeR, 1],
    ] as const) {
      thigh.position.set(s * 0.13, -0.06, 0);
      this.hips.add(thigh);
      mesh(new THREE.CylinderGeometry(0.095, 0.075, 0.46, 6), this.armorMat, thigh, 0, -0.23, 0);
      knee.position.y = -0.46;
      thigh.add(knee);
      mesh(new THREE.IcosahedronGeometry(0.075, 0), trimMat, knee);
      mesh(new THREE.CylinderGeometry(0.075, 0.055, 0.44, 6), this.armorMat, knee, 0, -0.22, 0);
      mesh(new THREE.BoxGeometry(0.12, 0.07, 0.26), darkMat, knee, 0, -0.46, 0.05);
      mesh(new THREE.BoxGeometry(0.03, 0.3, 0.03), this.glowMat, knee, 0, -0.2, 0.075);
    }

    // torso (tapered) + spine core + chest plate
    this.torso.position.y = 0.1;
    this.hips.add(this.torso);
    mesh(new THREE.CylinderGeometry(0.29, 0.19, 0.58, 6), this.armorMat, this.torso, 0, 0.3, 0);
    mesh(new THREE.BoxGeometry(0.4, 0.28, 0.08), trimMat, this.torso, 0, 0.38, 0.17, -0.12, 0, 0);
    mesh(new THREE.BoxGeometry(0.06, 0.5, 0.05), this.glowMat, this.torso, 0, 0.3, -0.21).name = 'spine';
    mesh(new THREE.BoxGeometry(0.16, 0.05, 0.02), this.glowMat, this.torso, 0, 0.42, 0.22);
    // angled samurai pauldrons
    for (const s of [-1, 1]) {
      mesh(new THREE.BoxGeometry(0.3, 0.06, 0.34), trimMat, this.torso, s * 0.36, 0.6, 0, 0, 0, s * -0.45);
      mesh(new THREE.BoxGeometry(0.26, 0.05, 0.3), this.armorMat, this.torso, s * 0.4, 0.52, 0, 0, 0, s * -0.65);
    }

    // kabuto helmet with optic slit + crest
    this.head.position.y = 0.66;
    this.torso.add(this.head);
    mesh(new THREE.CylinderGeometry(0.07, 0.09, 0.1, 6), darkMat, this.head, 0, 0.02, 0);
    mesh(new THREE.DodecahedronGeometry(0.17, 0), this.armorMat, this.head, 0, 0.2, 0, 0, 0, 0);
    mesh(new THREE.ConeGeometry(0.3, 0.12, 8, 1, true), trimMat, this.head, 0, 0.24, -0.02);
    mesh(new THREE.BoxGeometry(0.24, 0.035, 0.05), this.glowMat, this.head, 0, 0.2, 0.15).name = 'optic';
    for (const s of [-1, 1]) mesh(new THREE.ConeGeometry(0.025, 0.3, 4), trimMat, this.head, s * 0.1, 0.42, 0.08, 0.35, 0, s * -0.55);
    mesh(new THREE.BoxGeometry(0.05, 0.12, 0.03), this.glowMat, this.head, 0, 0.36, 0.15);

    // right arm + Phage-Katana (character's right = local -X when facing +Z)
    this.armR.position.set(-0.37, 0.54, 0);
    this.torso.add(this.armR);
    mesh(new THREE.CylinderGeometry(0.07, 0.06, 0.62, 6), this.armorMat, this.armR, 0, -0.31, 0);
    mesh(new THREE.IcosahedronGeometry(0.08, 0), trimMat, this.armR, 0, -0.62, 0);
    this.wristR.position.y = -0.66;
    this.armR.add(this.wristR);
    // katana: blade continues along -Y of the wrist; total length ≈ 2.5
    mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.42, 6), darkMat, this.wristR, 0, 0.08, 0);
    mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.025, 8), this.glowMat, this.wristR, 0, -0.14, 0);
    const blade = mesh(new THREE.BoxGeometry(0.04, 2.05, 0.1), this.bladeMat, this.wristR, 0, -1.18, 0);
    blade.name = 'blade';
    mesh(new THREE.ConeGeometry(0.05, 0.18, 4), this.bladeMat, this.wristR, 0, -2.28, 0, Math.PI, 0, 0);
    this.bladeBase.position.y = -0.2; // wider ribbon: trail starts near the tsuba
    this.bladeTip.position.y = -2.3;
    this.wristR.add(this.bladeBase, this.bladeTip);
    this.flareMat = new THREE.MeshBasicMaterial({ color: 0xffd34d, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, side: THREE.DoubleSide });
    this.flare = mesh(new THREE.CircleGeometry(0.55, 4), this.flareMat, this.wristR, 0, -0.9, 0.05);

    // left arm with elbow
    this.armL.position.set(0.37, 0.54, 0);
    this.torso.add(this.armL);
    mesh(new THREE.CylinderGeometry(0.07, 0.06, 0.34, 6), this.armorMat, this.armL, 0, -0.17, 0);
    this.elbowL.position.y = -0.34;
    this.armL.add(this.elbowL);
    mesh(new THREE.IcosahedronGeometry(0.07, 0), trimMat, this.elbowL);
    mesh(new THREE.CylinderGeometry(0.06, 0.055, 0.32, 6), this.armorMat, this.elbowL, 0, -0.17, 0);
    mesh(new THREE.BoxGeometry(0.09, 0.1, 0.09), darkMat, this.elbowL, 0, -0.36, 0);

    // 3-segment energy scarf trailing from the neck
    let parent: THREE.Object3D = this.torso;
    const segGeo = new THREE.PlaneGeometry(0.26, 0.42);
    segGeo.translate(0, -0.21, 0);
    for (let i = 0; i < 3; i++) {
      const seg = new THREE.Group();
      if (i === 0) seg.position.set(0, 0.62, -0.18);
      else seg.position.set(0, -0.42, 0);
      parent.add(seg);
      const m = mesh(segGeo, this.scarfMat, seg);
      m.scale.x = 1 - i * 0.22;
      this.scarf.push(seg);
      parent = seg;
    }

    this.trail = new BladeTrail(scene);
    scene.add(this.root);
  }

  setStanceColor(c: THREE.Color): void {
    this.bladeMat.color.copy(c).multiplyScalar(2.4);
    this.scarfMat.color.copy(c).multiplyScalar(1.3);
    this.glowMat.color.copy(c).multiplyScalar(0.9);
  }

  animate(a: PlayerAnimInput): void {
    const dt = a.dt;
    this.setStanceColor(a.stanceColor);
    if (a.parryFlash > 0.5) this.bladeMat.color.copy(this.gold);

    const air = a.y > 0.05;
    const moving = a.speed > 0.6 && !air && !a.dashing;
    this.stride += dt * (moving ? 2.2 + a.speed * 0.95 : 0) * (a.fwd < -0.3 ? -1 : 1);
    const runK = Math.min(1, a.speed / 8);
    const s = Math.sin(this.stride);
    const c = Math.cos(this.stride);

    // ---- legs
    let thL = 0;
    let thR = 0;
    let knL = 0.08;
    let knR = 0.08;
    if (moving) {
      thL = -s * 0.8 * runK;
      thR = s * 0.8 * runK;
      knL = 0.1 + Math.max(0, c) * 1.2 * runK;
      knR = 0.1 + Math.max(0, -c) * 1.2 * runK;
    }
    if (air) {
      thL = thR = -1.05;
      knL = knR = 1.7;
    }
    if (a.dashing) {
      thL = -0.6;
      thR = 0.7;
      knL = 0.5;
      knR = 1.1;
    }
    if (a.guarding && !moving) {
      thL = -0.35;
      thR = 0.25;
      knL = 0.5;
      knR = 0.35;
    }
    const r = 18;
    this.thighL.rotation.x = damp(this.thighL.rotation.x, thL, r, dt);
    this.thighR.rotation.x = damp(this.thighR.rotation.x, thR, r, dt);
    this.kneeL.rotation.x = damp(this.kneeL.rotation.x, knL, r, dt);
    this.kneeR.rotation.x = damp(this.kneeR.rotation.x, knR, r, dt);

    // ---- hips / torso lean & bob
    const bob = moving ? Math.abs(s) * 0.07 * runK : Math.sin(a.t * 2) * 0.012;
    const crouch = a.guarding ? -0.1 : 0;
    this.hips.position.y = 0.98 + bob + crouch - (air ? 0.15 : 0);
    let lean = moving ? 0.22 * runK * Math.sign(a.fwd || 1) : 0;
    if (a.dashing) lean = 0.6;
    if (a.hurt) lean = -0.4;
    if (a.slash >= 0) lean = 0.25;
    this.torso.rotation.x = damp(this.torso.rotation.x, lean, 14, dt);
    this.torso.rotation.y = damp(this.torso.rotation.y, a.guarding ? -0.35 : moving ? s * 0.12 * runK : 0, 12, dt);

    // ---- right arm / katana
    let target: ArmPose = moving ? POSE_RUN : POSE_IDLE;
    let snap = 14;
    let spin = 0;
    if (a.guarding) {
      target = POSE_GUARD;
      snap = 40;
    }
    if (a.slash >= 0) {
      const variant = a.combo % 3;
      // anticipation 0-0.18, sweep 0.18-0.7, follow-through
      const k = a.slash < 0.18 ? 0 : a.slash > 0.7 ? 1 : easeOutCubic((a.slash - 0.18) / 0.52);
      if (variant === 0) target = lerpPose(this.tmpPose, SLASH_A0, SLASH_A1, k);
      else if (variant === 1) target = lerpPose(this.tmpPose, SLASH_B0, SLASH_B1, k);
      else {
        target = lerpPose(this.tmpPose, SLASH_C0, SLASH_C1, k);
        spin = 0.5 - k * 1.3; // wind-up twist, then heavy follow-through
      }
      snap = a.slash < 0.18 ? 30 : 60;
    }
    if (a.whirl >= 0) {
      target = POSE_WHIRL;
      snap = 60;
      spin = -a.whirl * Math.PI * 4; // double 360° vortex
    }
    if (a.shock >= 0) {
      target = POSE_SHOCK;
      snap = 40;
    }
    if (a.ultRaise) {
      target = POSE_ULT_RAISE;
      snap = 35;
    }
    if (a.ultSpin >= 0) {
      target = POSE_WHIRL;
      snap = 70;
      spin = -easeOutCubic(a.ultSpin) * Math.PI * 2;
    }
    if (a.dashing) target = POSE_RUN;
    this.arm.x = damp(this.arm.x, target.x, snap, dt);
    this.arm.y = damp(this.arm.y, target.y, snap, dt);
    this.arm.z = damp(this.arm.z, target.z, snap, dt);
    this.arm.wx = damp(this.arm.wx, target.wx, snap, dt);
    this.arm.wz = damp(this.arm.wz, target.wz, snap, dt);
    // poses are authored with +y = toward the character's right; the right side is local -X, so mirror
    this.armR.rotation.set(this.arm.x, -this.arm.y, -this.arm.z, 'YXZ');
    this.wristR.rotation.set(this.arm.wx, 0, -this.arm.wz);
    this.spinner.rotation.y = spin;

    // ---- left arm
    let lx = moving ? s * 0.7 * runK : 0.1;
    let ly = 0;
    let le = moving ? -0.5 : -0.25;
    if (a.guarding) {
      lx = -1.25;
      ly = -0.55;
      le = -1.3;
    } else if (a.slash >= 0) {
      lx = -0.4;
      ly = 0.5;
      le = -0.9;
    } else if (air) {
      lx = -0.9;
      le = -1.2;
    }
    if (a.shock >= 0) {
      // open palm thrust that releases the cytokine burst
      lx = -1.55;
      ly = -0.2;
      le = 0;
    } else if (a.ultRaise) {
      lx = -2.6;
      ly = 0.3;
      le = -0.6;
    } else if (a.whirl >= 0 || a.ultSpin >= 0) {
      lx = -1.2;
      ly = -0.9;
      le = -0.3;
    }
    this.armL.rotation.set(damp(this.armL.rotation.x, lx, 16, dt), damp(this.armL.rotation.y, -ly, 16, dt), 0.12, 'YXZ');
    this.elbowL.rotation.x = damp(this.elbowL.rotation.x, le, 16, dt);

    // ---- scarf: lifts with speed, sways with turning, flutters
    const lift = Math.min(1.3, a.speed / 7) + (a.dashing ? 0.4 : 0);
    this.scarfLift = damp(this.scarfLift, lift, 5, dt);
    this.scarfSway = damp(this.scarfSway, -a.turnRate * 0.08, 4, dt);
    for (let i = 0; i < 3; i++) {
      const seg = this.scarf[i];
      const flutter = Math.sin(a.t * (7 + i * 2) - i * 0.9) * (0.12 + this.scarfLift * 0.18);
      seg.rotation.x = (i === 0 ? -0.35 - this.scarfLift * 0.9 : -this.scarfLift * 0.25) + flutter;
      seg.rotation.y = this.scarfSway * (i + 1) * 0.5;
    }

    // ---- parry flare
    this.flareMat.opacity = Math.min(1, a.parryFlash * 1.4);
    this.flare.scale.setScalar(0.6 + a.parryFlash * 1.6);
    this.flare.rotation.z += dt * 9;

    if (a.dead) this.hips.rotation.z = damp(this.hips.rotation.z, 1.4, 3, dt);
    else this.hips.rotation.z = 0;
    this.armorMat.emissive.setRGB(a.hurt ? 0.9 : 0, a.hurt ? 0.05 : 0, a.hurt ? 0.1 : 0);

    // ---- blade trail
    this.root.updateMatrixWorld(true);
    this.bladeBase.getWorldPosition(this.vB);
    this.bladeTip.getWorldPosition(this.vT);
    const power = (a.slash >= 0.1 && a.slash <= 0.9) || a.whirl >= 0 || a.ultSpin >= 0 ? 1 : a.ultRaise ? 0.5 : 0;
    this.tmpCol.copy(a.stanceColor).multiplyScalar(a.ultSpin >= 0 ? 3.2 : 2.6);
    this.trail.push(this.vB, this.vT, power, this.tmpCol);
  }
}

// ------------------------------------------------------------------ elite rig

export const RigPose = { Walk: 0, Windup: 1, Strike: 2, PerilWindup: 3, Thrust: 4, Stagger: 5, Recover: 6, Spawn: 7 } as const;
export type RigPoseId = (typeof RigPose)[keyof typeof RigPose];

/** Dark-crimson horned blade-pathogen, ~2.5 units tall, energy blade raised overhead on wind-up. */
export class EliteRig {
  readonly root = new THREE.Group();
  private readonly hips = new THREE.Group();
  private readonly torso = new THREE.Group();
  private readonly armR = new THREE.Group();
  private readonly armL = new THREE.Group();
  private readonly thighs: THREE.Group[] = [];
  private readonly knees: THREE.Group[] = [];
  readonly bodyMat: THREE.MeshStandardMaterial;
  readonly glowMat: THREE.MeshBasicMaterial;
  private stride = 0;

  constructor(scene: THREE.Scene) {
    this.bodyMat = new THREE.MeshStandardMaterial({ color: 0x4a0d16, metalness: 0.55, roughness: 0.35, flatShading: true });
    const darkMat = new THREE.MeshStandardMaterial({ color: 0x1a0508, metalness: 0.4, roughness: 0.6, flatShading: true });
    this.glowMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(2, 0.5, 0.15), toneMapped: false });
    const mesh = (g: THREE.BufferGeometry, m: THREE.Material, p: THREE.Object3D, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) => {
      const o = new THREE.Mesh(g, m);
      o.position.set(x, y, z);
      o.rotation.set(rx, ry, rz);
      p.add(o);
      return o;
    };
    this.root.add(this.hips);
    this.hips.position.y = 1.15;
    mesh(new THREE.CylinderGeometry(0.24, 0.28, 0.25, 6), darkMat, this.hips);
    for (const s of [-1, 1]) {
      const th = new THREE.Group();
      th.position.set(s * 0.2, -0.05, 0);
      this.hips.add(th);
      mesh(new THREE.CylinderGeometry(0.12, 0.08, 0.6, 5), this.bodyMat, th, 0, -0.3, 0.05, -0.25, 0, 0);
      const kn = new THREE.Group();
      kn.position.set(0, -0.58, 0.18);
      th.add(kn);
      mesh(new THREE.CylinderGeometry(0.08, 0.05, 0.62, 5), darkMat, kn, 0, -0.28, -0.1, 0.35, 0, 0);
      mesh(new THREE.ConeGeometry(0.07, 0.3, 4), this.bodyMat, kn, 0, -0.56, 0.05, Math.PI / 2, 0, 0);
      this.thighs.push(th);
      this.knees.push(kn);
    }
    this.hips.add(this.torso);
    mesh(new THREE.CylinderGeometry(0.46, 0.28, 0.85, 6), this.bodyMat, this.torso, 0, 0.45, 0);
    mesh(new THREE.IcosahedronGeometry(0.17, 0), this.glowMat, this.torso, 0, 0.5, 0.36);
    for (let k = 0; k < 3; k++) mesh(new THREE.ConeGeometry(0.07, 0.4, 4), darkMat, this.torso, 0, 0.75 - k * 0.2, -0.38, -1.0, 0, 0);
    // horned head
    mesh(new THREE.DodecahedronGeometry(0.25, 0), darkMat, this.torso, 0, 1.08, 0.08);
    mesh(new THREE.BoxGeometry(0.28, 0.04, 0.05), this.glowMat, this.torso, 0, 1.1, 0.3);
    for (const s of [-1, 1]) {
      mesh(new THREE.ConeGeometry(0.06, 0.6, 4), this.bodyMat, this.torso, s * 0.2, 1.38, 0, 0.3, 0, s * -0.55);
      mesh(new THREE.ConeGeometry(0.16, 0.42, 4), this.bodyMat, this.torso, s * 0.52, 0.86, 0, 0, 0, s * -1.1);
    }
    // right arm + energy blade (character's right = local -X)
    this.armR.position.set(-0.55, 0.8, 0);
    this.torso.add(this.armR);
    mesh(new THREE.CylinderGeometry(0.09, 0.07, 0.75, 5), this.bodyMat, this.armR, 0, -0.37, 0);
    mesh(new THREE.BoxGeometry(0.07, 1.7, 0.2), this.glowMat, this.armR, 0, -1.55, 0.05);
    mesh(new THREE.ConeGeometry(0.1, 0.3, 3), this.glowMat, this.armR, 0, -2.5, 0.05, Math.PI, 0, 0);
    // left arm claw
    this.armL.position.set(0.55, 0.8, 0);
    this.torso.add(this.armL);
    mesh(new THREE.CylinderGeometry(0.09, 0.07, 0.75, 5), this.bodyMat, this.armL, 0, -0.37, 0);
    for (let k = -1; k <= 1; k++) mesh(new THREE.ConeGeometry(0.03, 0.3, 3), this.glowMat, this.armL, k * 0.06, -0.85, 0.05, Math.PI, 0, 0);
    this.root.visible = false;
    scene.add(this.root);
  }

  update(x: number, y: number, z: number, yaw: number, speed: number, pose: RigPoseId, prog: number, t: number, dt: number, scale: number): void {
    this.root.visible = true;
    this.root.position.set(x, y, z);
    this.root.rotation.y = yaw;
    this.root.scale.setScalar(scale);
    const moving = speed > 0.5 && (pose === RigPose.Walk || pose === RigPose.Recover);
    this.stride += dt * (moving ? 2 + speed * 1.1 : 0);
    const s = Math.sin(this.stride);
    const runK = Math.min(1, speed / 4);
    let ax = -0.3;
    let ay = 0.1;
    let lx = 0.2;
    let lean = moving ? 0.2 : 0.05;
    let hipY = 1.15 + (moving ? Math.abs(s) * 0.06 : Math.sin(t * 2.2) * 0.02);
    let thA = moving ? s * 0.6 * runK : 0;
    let rate = 12;
    switch (pose) {
      case RigPose.Windup:
        ax = -2.9 - 0.25 * prog; // blade raised overhead
        ay = 0.2;
        lean = -0.25;
        lx = -0.6;
        rate = 25;
        break;
      case RigPose.Strike:
        ax = -0.5;
        ay = -0.2;
        lean = 0.55;
        rate = 60;
        break;
      case RigPose.PerilWindup:
        ax = -1.35;
        ay = 0.9; // blade drawn back for the thrust
        lean = -0.1;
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
      case RigPose.Stagger:
        ax = 0.2;
        lx = 0.2;
        lean = 0.75;
        hipY = 0.75;
        thA = -0.9;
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
    this.armR.rotation.set(damp(this.armR.rotation.x, ax, rate, dt), damp(this.armR.rotation.y, -ay, rate, dt), -0.15, 'YXZ');
    this.armL.rotation.set(damp(this.armL.rotation.x, lx + (moving ? -s * 0.5 : 0), 10, dt), 0, 0.2, 'YXZ');
    this.thighs[0].rotation.x = damp(this.thighs[0].rotation.x, pose === RigPose.Stagger ? thA : -thA, 14, dt);
    this.thighs[1].rotation.x = damp(this.thighs[1].rotation.x, thA, 14, dt);
    this.knees[0].rotation.x = this.knees[1].rotation.x = pose === RigPose.Stagger ? 1.2 : 0;
  }

  hide(): void {
    this.root.visible = false;
  }
}
