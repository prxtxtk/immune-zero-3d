import * as THREE from 'three';
import type { AudioSynth } from './AudioSynth';
import type { ParticleFX } from './ParticleFX';
import type { Player, SlashEvent } from './Player';
import { createGlyphTexture, type SwarmManager } from './SwarmManager';
import { STANCES, type Weapons } from './Weapons';
import { ARENA_RADIUS, EnemyType, STANCE_COLORS, angleDiff, type CombatHost, type Outcome } from './types';

const SWEEP_RADIUS = 11;
/** Leaping Shockwave Slam: ring radius and travel time. */
const SHOCK_RADIUS = 10;
const LEAP_TIME = 0.75;
/** Chromatic AMR Shield re-tune period (Colossus Phase 2). */
const CHROMA_PERIOD = 15;
/** Perilous wind-up timings: standard, held (delayed) and the chance of a held one. */
const PERIL_BASE = 0.55;
const PERIL_HOLD = 0.85;
const PERIL_HOLD_CHANCE = 0.35;
/** Combo -> perilous thrust mix-up: wind-up after the feint cancel. */
const FEINT_WINDUP = 0.62;

/** cos(65°): a boss combo blow only connects inside this arc of its committed strike direction. */
const COMBO_ARC_COS = Math.cos((65 * Math.PI) / 180);
/** Bosses guard this share of plain slashes while idle/recovering (more when mashed). */
const BOSS_BLOCK = 0.5;
/** the Colossus is a lumbering titan: it guards a little less often than the duelist */
const COLOSSUS_BLOCK = 0.4;
/** Posture a plain slash deals to a boss (deflects / ripostes / Iai / punish windows deal full). */
const SLASH_POSTURE_VS_BOSS = 0.45;

/** Hidden-phase transformation length (collapse → rise). */
const RESURRECT_TIME = 3.6;
/** Apotheosis Nova: charge time and safe-zone radius. */
const NOVA_TIME = 3.4;
const SAFE_R = 3.4;

type MoveId =
  | 'combo'
  | 'comboSweep'
  | 'comboThrust'
  | 'comboHold'
  | 'thrust'
  | 'sweep'
  | 'leap'
  | 'plates'
  | 'grab'
  | 'fissure'
  | 'rain'
  | 'blink'
  | 'kunai'
  | 'counter'
  | 'phantom'
  | 'bladeRing'
  | 'nova'
  | 'antiAir';

interface MoveSpec {
  id: MoveId;
  /** selection weight */
  w: number;
  /** 'close' = only inside striking range, 'far' = only outside it, 'any' */
  range: 'close' | 'far' | 'any';
  /** seconds before this move can be picked again */
  cd: number;
}

/** A telegraphed ground hazard: a crimson fissure line or a spore-rain circle. */
interface Hazard {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  kind: 'circle' | 'line';
  active: boolean;
  boomed: boolean;
  x: number;
  z: number;
  r: number;
  dx: number;
  dz: number;
  len: number;
  t: number;
  delay: number;
}

export interface BossDef {
  key: 'vanguard' | 'colossus';
  name: string;
  /** body radius for hit tests / collision */
  radius: number;
  hp: number;
  posture: number;
  /** Deathblow phases (pips) */
  phases: number;
  /** wind-ups per combo hit; the last hit is the heavy overhead */
  combo1: readonly number[];
  combo2: readonly number[];
  /** hidden third phase combo (Colossus Apotheosis) */
  combo3?: readonly number[];
  /** a secret extra Deathblow phase revealed only after the last visible pip breaks */
  hiddenPhase?: boolean;
  hasSweep: boolean;
  hasSummon: boolean;
  /** Vanguard: Lightning Step blink-slash + Spore-Kunai volley */
  hasBlink: boolean;
  hasKunai: boolean;
  /** Colossus Phase 2: Leaping Shockwave Slam */
  hasLeap: boolean;
  plates: number;
  speed: number;
  reach: number;
  lunge: number;
  hipBase: number;
  centerY: number;
  topY: number;
  dmg: readonly [number, number];
  pdmg: readonly [number, number];
}

export const VANGUARD: BossDef = {
  key: 'vanguard',
  name: 'BIO-RONIN VANGUARD',
  radius: 1.0,
  hp: 520,
  posture: 200,
  // Phase 2 "Twin-Fang": draws a second blade — 5-hit string with a held 3rd beat to bait early deflects
  phases: 2,
  combo1: [0.42, 0.48, 0.58],
  combo2: [0.4, 0.3, 0.66, 0.28, 0.5],
  hasSweep: false,
  hasSummon: false,
  hasBlink: true,
  hasKunai: true,
  hasLeap: false,
  plates: 0,
  speed: 5.6,
  reach: 2.9,
  lunge: 12,
  hipBase: 1.42,
  centerY: 1.9,
  topY: 3.2,
  dmg: [12, 20],
  pdmg: [18, 28],
};

export const COLOSSUS: BossDef = {
  key: 'colossus',
  name: 'MRSA-OMEGA COLOSSUS',
  radius: 2.2,
  hp: 850,
  posture: 270,
  phases: 2,
  // Phase 1: slash -> slash -> DELAYED heavy slam (hold your deflect!)
  // Phase 2: 4-hit accelerating flurry, each wind-up shorter than the last (Genichiro rhythm)
  combo1: [0.5, 0.55, 0.95],
  combo2: [0.56, 0.44, 0.34, 0.27],
  // Hidden Apotheosis: 5 hits, two fast, a long held beat, then a snap
  combo3: [0.5, 0.3, 0.3, 0.85, 0.24],
  hiddenPhase: true,
  hasSweep: true,
  hasSummon: true,
  hasBlink: false,
  hasKunai: false,
  hasLeap: true,
  plates: 6,
  speed: 3.8,
  reach: 4.8,
  lunge: 14,
  hipBase: 2.45,
  centerY: 3.3,
  topY: 6.1,
  dmg: [12, 19],
  pdmg: [18, 28],
};

export type BossState =
  | 'hidden'
  | 'intro'
  | 'idle'
  | 'combo_windup'
  | 'combo_strike'
  | 'recover'
  | 'thrust_windup'
  | 'thrust'
  | 'sweep_windup'
  | 'sweep'
  | 'summon'
  | 'blink_windup'
  | 'kunai'
  | 'leap_windup'
  | 'leap'
  | 'leap_land'
  | 'plates'
  | 'grab_windup'
  | 'grab'
  | 'cast'
  | 'counter'
  | 'nova'
  | 'resurrect'
  | 'stagger'
  | 'phasebreak'
  | 'dying'
  | 'dead';

/**
 * Sekiro-style duel bosses. One class, two rigs sharing the same skeleton names:
 *  - Bio-Ronin Vanguard (~3.0 u): fast horned duelist, 3-hit deflectable combo + Perilous Thrust, 1 Deathblow.
 *  - MRSA-Omega Colossus (~5.8 u): ribcage core, dark-crown halo, 6 shield plates that shatter as posture breaks,
 *    5-unit crimson greatsword; Phase 1 3-hit rhythm + Thrust + Sweep; Phase 2 4-hit combo, summons and a
 *    rotating AMR resistance aura.
 */
export class Boss {
  state: BossState = 'hidden';
  phase = 1;
  hp: number;
  posture = 0;
  readonly maxHp: number;
  readonly maxPosture: number;
  resist = -1;
  readonly pos = new THREE.Vector3(0, 0, -12);
  deathblowCandidate = false;
  private vx = 0;
  private vz = 0;
  private yaw = 0;
  private timer = 0;
  private cd = 2;
  private comboLeft = 0;
  private comboIdx = 0;
  private comboLen = 3;
  private ldx = 0;
  private ldz = 1;
  private resolved = false;
  private sweepR = 0;
  private summonCd = 12;
  private postureIdle = 0;
  private flash = 0;
  private mutateT = 0;
  private auraT = 0;
  private lastSlash = -1;
  private y = 0;
  private time = 0;
  private lastDt = 0;
  private platesBrokenPhase = 0;
  private stride = 0;
  /** current combo is a Lightning Step blink-slash (bigger deflect reward) */
  private blinkSlash = false;
  /** duration of the current perilous wind-up (varies: standard / held / feint) */
  private perilDur = PERIL_BASE;
  /** greatsword stuck in the floor after a Leaping Slam (recover pose) */
  private buried = false;
  private kunaiLeft = 0;
  private summonN = 0;
  private leapFx = 0;
  private leapFz = 0;
  private leapTx = 0;
  private leapTz = 0;
  private shockR = 0;
  // ---- movement brain: circle-strafing duelist footwork instead of a static approach
  private strafeDir = 1;
  private strafeT = 0;
  private strafeAmp = 0.5;
  private hopT = 0;
  private hopSpeed = 0;
  private stepSign = 0;
  private pendingStep = false;
  // ---- move selection (weighted, per-move cooldowns, anti-repeat)
  private lastMove: MoveId | '' = '';
  private readonly moveCd = new Map<MoveId, number>();
  private comboVariant: 'std' | 'sweepEnd' | 'thrustEnd' | 'hold' = 'std';
  private platesLeft = 0;
  private sweepLeft = 0;
  private blinkHits = 1;
  private castKind: 'fissure' | 'rain' = 'fissure';
  private novaDone = false;
  private readonly safe = new THREE.Vector2();
  // ---- ground hazards (fissure lines / spore-rain circles) + nova safe zone
  private readonly hazards: Hazard[] = [];
  private readonly safeMesh: THREE.Mesh;
  private readonly safeMat: THREE.MeshBasicMaterial;
  // ---- adaptive read of the player's habits (decaying counters) — the Vanguard learns you
  private readAggro = 0;
  private readDeflect = 0;
  private readDash = 0;
  private readJump = 0;
  private farT = 0;
  private prevDash = false;
  private prevAir = false;
  private kunaiFan = false;
  private shadesDone = false;
  /** guaranteed opening: while > 0 the boss can't block or parry (pin, buried, exhausted, recoil) */
  private punishT = 0;
  private novaPulse = 0;
  /** recent slashes taken (decays) — drives block chance and guard-counters */
  private mashHits = 0;
  private readonly announced = new Set<string>();
  /** Vanguard's second blade (Twin-Fang, phase 2) */
  private bladeL: THREE.Object3D | null = null;
  /** per-plate fly-off timer (>0 = flying away), launch angle, and gone flag */
  private readonly plateFly: number[] = [];
  private readonly plateAng: number[] = [];
  private readonly plateGone: boolean[] = [];

  private readonly group = new THREE.Group();
  private readonly hips = new THREE.Group();
  private readonly torso = new THREE.Group();
  private readonly head = new THREE.Group();
  private readonly armR = new THREE.Group();
  private readonly elbowR = new THREE.Group();
  private readonly wristR = new THREE.Group();
  private readonly armL = new THREE.Group();
  private readonly elbowL = new THREE.Group();
  private readonly thighs: THREE.Group[] = [];
  private readonly knees: THREE.Group[] = [];
  private readonly plateRing = new THREE.Group();
  private readonly plates: THREE.Mesh[] = [];
  private readonly halo = new THREE.Group();
  private readonly coreMat: THREE.MeshStandardMaterial;
  private readonly edgeMat: THREE.MeshStandardMaterial;
  private readonly armorMat: THREE.MeshStandardMaterial;
  private readonly plateMat: THREE.MeshStandardMaterial;
  private readonly auraMat: THREE.MeshBasicMaterial;
  private readonly aura: THREE.Mesh;
  private readonly shadow: THREE.Mesh;
  private readonly reticle: THREE.Mesh;
  private readonly glyph: THREE.Sprite;
  private readonly line: THREE.Mesh;
  private readonly lineMat: THREE.MeshBasicMaterial;
  private readonly sweepRing: THREE.Mesh;
  private readonly sweepMat: THREE.MeshBasicMaterial;
  private readonly light: THREE.PointLight;
  private readonly lightOffset = new THREE.Vector3();
  private readonly col = new THREE.Color();
  private readonly cueP = new THREE.Vector3();
  private readonly tmpV = new THREE.Vector3();
  private core: THREE.Object3D;

  constructor(
    scene: THREE.Scene,
    private readonly fx: ParticleFX,
    private readonly audio: AudioSynth,
    readonly def: BossDef,
  ) {
    this.hp = this.maxHp = def.hp;
    this.maxPosture = def.posture;
    const colossus = def.key === 'colossus';
    this.armorMat = new THREE.MeshStandardMaterial({
      color: colossus ? 0x2a0c12 : 0x14161c,
      metalness: 0.75,
      roughness: 0.32,
      flatShading: true,
    });
    this.coreMat = new THREE.MeshStandardMaterial({ color: 0x220306, emissive: colossus ? 0xff1e3c : 0xffa040, emissiveIntensity: 1.6, roughness: 0.4 });
    this.edgeMat = new THREE.MeshStandardMaterial({ color: 0x1a0306, emissive: colossus ? 0xff1a30 : 0xffb347, emissiveIntensity: 1.4, metalness: 0.6, roughness: 0.3 });
    this.plateMat = new THREE.MeshStandardMaterial({ color: 0x3a1018, metalness: 0.8, roughness: 0.25, flatShading: true, emissive: 0x000000 });
    this.core = colossus ? this.buildColossus() : this.buildRonin();

    // plates (Colossus only)
    this.plateRing.position.y = 3.6;
    this.group.add(this.plateRing);
    const plateGeo = new THREE.BoxGeometry(1.4, 1.9, 0.18);
    for (let i = 0; i < def.plates; i++) {
      const p = new THREE.Mesh(plateGeo, this.plateMat);
      this.plateRing.add(p);
      this.plates.push(p);
      this.plateFly.push(0);
      this.plateAng.push(0);
      this.plateGone.push(false);
    }

    this.auraMat = new THREE.MeshBasicMaterial({ wireframe: true, transparent: true, opacity: 0.55, depthWrite: false, toneMapped: false });
    this.aura = new THREE.Mesh(new THREE.IcosahedronGeometry(1, 1), this.auraMat);
    this.aura.position.y = def.centerY;
    this.aura.scale.set(def.radius * 1.3, def.topY * 0.55, def.radius * 1.3);
    this.group.add(this.aura);

    this.light = new THREE.PointLight(colossus ? 0xff2040 : 0xffa040, 10, 14, 1.6);
    this.light.position.set(0, def.centerY + 0.5, 1.5);
    // the light lives at SCENE level (not in the hideable group): a light that vanishes with the boss
    // changes the scene's light count, which forces every lit material to switch/recompile programs
    // (a hitch when a boss appears or dies). Inactive = intensity 0, same light count always.
    this.lightOffset.copy(this.light.position);
    this.light.intensity = 0;
    scene.add(this.light);
    this.group.visible = false;
    scene.add(this.group);

    this.shadow = new THREE.Mesh(
      new THREE.CircleGeometry(1, 32),
      new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.55, depthWrite: false }),
    );
    this.shadow.rotation.x = -Math.PI / 2;
    this.shadow.position.y = 0.025;
    this.shadow.scale.setScalar(def.radius * 1.25);
    this.shadow.visible = false;
    scene.add(this.shadow);

    this.reticle = new THREE.Mesh(
      new THREE.RingGeometry(0.9, 1.08, 4, 1, Math.PI / 4),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(1.6, 0.08, 0.12), transparent: true, depthWrite: false, depthTest: false, toneMapped: false, side: THREE.DoubleSide }),
    );
    this.reticle.visible = false;
    this.reticle.renderOrder = 11;
    scene.add(this.reticle);

    this.glyph = new THREE.Sprite(new THREE.SpriteMaterial({ map: createGlyphTexture(), transparent: true, depthTest: false, depthWrite: false, toneMapped: false }));
    this.glyph.visible = false;
    this.glyph.renderOrder = 12;
    scene.add(this.glyph);

    const lineGeo = new THREE.PlaneGeometry(1.0, 1);
    lineGeo.rotateX(-Math.PI / 2);
    lineGeo.translate(0, 0, 0.5);
    this.lineMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.5, 0.05, 0.1), transparent: true, depthWrite: false, toneMapped: false });
    this.line = new THREE.Mesh(lineGeo, this.lineMat);
    this.line.visible = false;
    scene.add(this.line);

    const ringGeo = new THREE.RingGeometry(0.86, 1, 72);
    ringGeo.rotateX(-Math.PI / 2);
    this.sweepMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.5, 0.06, 0.12), transparent: true, depthWrite: false, toneMapped: false, side: THREE.DoubleSide });
    this.sweepRing = new THREE.Mesh(ringGeo, this.sweepMat);
    this.sweepRing.visible = false;
    scene.add(this.sweepRing);

    // ground hazards: crimson fissure lines (unit plane extending +z) and spore-rain discs
    const lineG = new THREE.PlaneGeometry(1, 1);
    lineG.rotateX(-Math.PI / 2);
    lineG.translate(0, 0, 0.5);
    const discG = new THREE.CircleGeometry(1, 40);
    discG.rotateX(-Math.PI / 2);
    for (let k = 0; k < 12; k++) {
      const kind: Hazard['kind'] = k < 6 ? 'line' : 'circle';
      const mat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.4, 0.05, 0.12), transparent: true, opacity: 0, depthWrite: false, toneMapped: false, side: THREE.DoubleSide });
      const mesh = new THREE.Mesh(kind === 'line' ? lineG : discG, mat);
      mesh.visible = false;
      mesh.renderOrder = 3;
      scene.add(mesh);
      this.hazards.push({ mesh, mat, kind, active: false, boomed: false, x: 0, z: 0, r: 1, dx: 0, dz: 1, len: 1, t: 0, delay: 1 });
    }
    // Apotheosis Nova safe zone (cyan)
    this.safeMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.2, 1.4, 1.6), transparent: true, opacity: 0, depthWrite: false, toneMapped: false, side: THREE.DoubleSide });
    this.safeMesh = new THREE.Mesh(new THREE.RingGeometry(0.82, 1, 64), this.safeMat);
    this.safeMesh.rotation.x = -Math.PI / 2;
    this.safeMesh.visible = false;
    scene.add(this.safeMesh);
  }

  // ------------------------------------------------------------------ models

  private static mesh(g: THREE.BufferGeometry, m: THREE.Material, p: THREE.Object3D, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0): THREE.Mesh {
    const o = new THREE.Mesh(g, m);
    o.position.set(x, y, z);
    o.rotation.set(rx, ry, rz);
    p.add(o);
    return o;
  }

  /** ~5.8 u armored bio-titan with ribcage core, floating dark-crown halo and a 5-unit greatsword. */
  private buildColossus(): THREE.Object3D {
    const M = Boss.mesh;
    const darkMat = new THREE.MeshStandardMaterial({ color: 0x0c0507, metalness: 0.5, roughness: 0.55, flatShading: true });
    const boneMat = new THREE.MeshStandardMaterial({ color: 0x4a2a26, metalness: 0.3, roughness: 0.6, flatShading: true });
    this.group.add(this.hips);
    this.hips.position.y = this.def.hipBase;
    M(new THREE.CylinderGeometry(0.8, 0.9, 0.55, 8), darkMat, this.hips);
    for (let k = 0; k < 6; k++) {
      const a = (k / 6) * Math.PI * 2;
      M(new THREE.BoxGeometry(0.5, 0.7, 0.1), this.armorMat, this.hips, Math.cos(a) * 0.85, -0.35, Math.sin(a) * 0.85, 0.2, -a + Math.PI / 2, 0);
    }
    for (const s of [-1, 1]) {
      const th = new THREE.Group();
      th.position.set(s * 0.72, -0.1, 0);
      this.hips.add(th);
      M(new THREE.CylinderGeometry(0.42, 0.3, 1.3, 7), this.armorMat, th, 0, -0.62, 0);
      M(new THREE.DodecahedronGeometry(0.45, 0), darkMat, th, s * 0.1, -0.05, 0);
      const kn = new THREE.Group();
      kn.position.y = -1.25;
      th.add(kn);
      M(new THREE.IcosahedronGeometry(0.32, 0), boneMat, kn, 0, 0, 0.08);
      M(new THREE.CylinderGeometry(0.32, 0.22, 1.1, 7), this.armorMat, kn, 0, -0.58, 0);
      M(new THREE.BoxGeometry(0.7, 0.25, 1.0), darkMat, kn, 0, -1.08, 0.18);
      this.thighs.push(th);
      this.knees.push(kn);
    }
    this.torso.position.y = 0.25;
    this.hips.add(this.torso);
    M(new THREE.CylinderGeometry(0.28, 0.36, 2.0, 6), darkMat, this.torso, 0, 1.0, -0.28);
    const core = M(new THREE.IcosahedronGeometry(0.58, 1), this.coreMat, this.torso, 0, 1.2, 0.12);
    for (let k = 0; k < 6; k++) {
      const rr = 1.0 - Math.abs(k - 2.5) * 0.09;
      const rib = M(new THREE.TorusGeometry(rr, 0.08, 5, 18, Math.PI * 1.3), boneMat, this.torso, 0, 0.5 + k * 0.27, 0, Math.PI / 2, 0, 0);
      rib.rotation.z = -Math.PI * 0.15 - Math.PI / 2;
    }
    M(new THREE.CylinderGeometry(1.25, 0.8, 0.7, 7), this.armorMat, this.torso, 0, 2.1, 0);
    for (const s of [-1, 1]) {
      M(new THREE.BoxGeometry(1.0, 0.18, 1.1), this.armorMat, this.torso, s * 1.35, 2.45, 0, 0, 0, s * -0.35);
      M(new THREE.BoxGeometry(0.85, 0.16, 0.95), darkMat, this.torso, s * 1.45, 2.3, 0, 0, 0, s * -0.6);
      M(new THREE.ConeGeometry(0.15, 0.9, 4), boneMat, this.torso, s * 1.6, 2.85, -0.1, -0.2, 0, s * -0.55);
    }
    this.head.position.y = 2.55;
    this.torso.add(this.head);
    M(new THREE.IcosahedronGeometry(0.44, 0), darkMat, this.head, 0, 0.18, 0.1);
    M(new THREE.BoxGeometry(0.52, 0.05, 0.08), this.edgeMat, this.head, 0, 0.2, 0.47);
    M(new THREE.ConeGeometry(0.26, 0.5, 5), this.armorMat, this.head, 0, -0.12, 0.36, 2.4, 0, 0);
    // floating dark-crown halo
    this.halo.position.y = 0.95;
    this.head.add(this.halo);
    M(new THREE.TorusGeometry(0.62, 0.05, 6, 32), darkMat, this.halo, 0, 0, 0, Math.PI / 2, 0, 0);
    for (let k = 0; k < 9; k++) {
      const a = (k / 9) * Math.PI * 2;
      M(new THREE.ConeGeometry(0.06, 0.42 + (k % 2) * 0.22, 4), k % 3 === 0 ? this.edgeMat : darkMat, this.halo, Math.cos(a) * 0.62, 0.2, Math.sin(a) * 0.62, Math.sin(a) * 0.25, 0, -Math.cos(a) * 0.25);
    }
    // right arm + 5-unit crimson greatsword
    this.armR.position.set(-1.45, 2.15, 0);
    this.torso.add(this.armR);
    M(new THREE.CylinderGeometry(0.28, 0.22, 1.3, 7), this.armorMat, this.armR, 0, -0.65, 0);
    this.elbowR.position.y = -1.3;
    this.armR.add(this.elbowR);
    M(new THREE.IcosahedronGeometry(0.26, 0), boneMat, this.elbowR);
    M(new THREE.CylinderGeometry(0.23, 0.3, 1.2, 7), this.armorMat, this.elbowR, 0, -0.6, 0);
    this.wristR.position.y = -1.3;
    this.elbowR.add(this.wristR);
    M(new THREE.CylinderGeometry(0.09, 0.09, 1.0, 6), darkMat, this.wristR, 0, 0.1, 0);
    M(new THREE.BoxGeometry(0.2, 0.22, 1.1), boneMat, this.wristR, 0, -0.45, 0.1);
    M(new THREE.BoxGeometry(0.12, 5.0, 0.85), darkMat, this.wristR, 0, -3.05, 0.12);
    M(new THREE.BoxGeometry(0.06, 5.0, 0.08), this.edgeMat, this.wristR, 0, -3.05, 0.58);
    M(new THREE.ConeGeometry(0.42, 0.7, 4), darkMat, this.wristR, 0, -5.85, 0.12, Math.PI, Math.PI / 4, 0);
    // left arm claw
    this.armL.position.set(1.45, 2.15, 0);
    this.torso.add(this.armL);
    M(new THREE.CylinderGeometry(0.28, 0.22, 1.3, 7), this.armorMat, this.armL, 0, -0.65, 0);
    this.elbowL.position.y = -1.3;
    this.armL.add(this.elbowL);
    M(new THREE.CylinderGeometry(0.23, 0.28, 1.2, 7), this.armorMat, this.elbowL, 0, -0.6, 0);
    for (let k = -1; k <= 1; k++) M(new THREE.ConeGeometry(0.07, 0.6, 4), boneMat, this.elbowL, k * 0.14, -1.45, 0.05, Math.PI, 0, 0);
    this.group.scale.setScalar(1.05);
    return core;
  }

  /** ~3.0 u horned duelist: obsidian lamellar armor, amber accents, long curved blade. */
  private buildRonin(): THREE.Object3D {
    const M = Boss.mesh;
    const darkMat = new THREE.MeshStandardMaterial({ color: 0x08090c, metalness: 0.6, roughness: 0.45, flatShading: true });
    const goldMat = new THREE.MeshStandardMaterial({ color: 0x8a6a2a, metalness: 0.9, roughness: 0.3, flatShading: true });
    const bladeMat = new THREE.MeshStandardMaterial({ color: 0x1c1f26, metalness: 0.9, roughness: 0.22 });
    this.group.add(this.hips);
    this.hips.position.y = this.def.hipBase;
    M(new THREE.CylinderGeometry(0.3, 0.36, 0.3, 6), darkMat, this.hips);
    for (let k = 0; k < 5; k++) {
      const a = Math.PI / 2 + (k - 2) * 0.55;
      M(new THREE.BoxGeometry(0.28, 0.55, 0.06), k === 2 ? goldMat : this.armorMat, this.hips, Math.cos(a) * 0.36, -0.3, Math.sin(a) * 0.36, 0.18, -a + Math.PI / 2, 0);
    }
    for (const s of [-1, 1]) {
      const th = new THREE.Group();
      th.position.set(s * 0.2, -0.08, 0);
      this.hips.add(th);
      M(new THREE.CylinderGeometry(0.15, 0.11, 0.7, 6), this.armorMat, th, 0, -0.35, 0);
      const kn = new THREE.Group();
      kn.position.y = -0.7;
      th.add(kn);
      M(new THREE.IcosahedronGeometry(0.11, 0), goldMat, kn, 0, 0, 0.05);
      M(new THREE.CylinderGeometry(0.11, 0.08, 0.66, 6), this.armorMat, kn, 0, -0.33, 0);
      M(new THREE.BoxGeometry(0.18, 0.1, 0.36), darkMat, kn, 0, -0.66, 0.08);
      this.thighs.push(th);
      this.knees.push(kn);
    }
    this.torso.position.y = 0.12;
    this.hips.add(this.torso);
    M(new THREE.CylinderGeometry(0.42, 0.28, 0.82, 6), this.armorMat, this.torso, 0, 0.42, 0);
    M(new THREE.BoxGeometry(0.62, 0.34, 0.12), darkMat, this.torso, 0, 0.55, 0.26, -0.12, 0, 0);
    const core = M(new THREE.OctahedronGeometry(0.12, 0), this.coreMat, this.torso, 0, 0.52, 0.34);
    for (const s of [-1, 1]) {
      M(new THREE.BoxGeometry(0.46, 0.08, 0.5), this.armorMat, this.torso, s * 0.52, 0.86, 0, 0, 0, s * -0.45);
      M(new THREE.BoxGeometry(0.4, 0.07, 0.44), goldMat, this.torso, s * 0.58, 0.76, 0, 0, 0, s * -0.7);
    }
    this.head.position.y = 0.98;
    this.torso.add(this.head);
    M(new THREE.DodecahedronGeometry(0.2, 0), darkMat, this.head, 0, 0.16, 0);
    M(new THREE.ConeGeometry(0.36, 0.14, 8, 1, true), this.armorMat, this.head, 0, 0.22, -0.02);
    M(new THREE.BoxGeometry(0.26, 0.035, 0.05), this.edgeMat, this.head, 0, 0.16, 0.19);
    for (const s of [-1, 1]) M(new THREE.ConeGeometry(0.035, 0.6, 4), goldMat, this.head, s * 0.16, 0.52, 0.06, 0.3, 0, s * -0.42);
    this.armR.position.set(-0.5, 0.82, 0);
    this.torso.add(this.armR);
    M(new THREE.CylinderGeometry(0.1, 0.08, 0.55, 6), this.armorMat, this.armR, 0, -0.27, 0);
    this.elbowR.position.y = -0.55;
    this.armR.add(this.elbowR);
    M(new THREE.CylinderGeometry(0.08, 0.09, 0.5, 6), this.armorMat, this.elbowR, 0, -0.25, 0);
    this.wristR.position.y = -0.55;
    this.elbowR.add(this.wristR);
    M(new THREE.CylinderGeometry(0.04, 0.04, 0.5, 6), darkMat, this.wristR, 0, 0.1, 0);
    M(new THREE.CylinderGeometry(0.13, 0.13, 0.03, 8), goldMat, this.wristR, 0, -0.17, 0);
    M(new THREE.BoxGeometry(0.035, 2.0, 0.12), bladeMat, this.wristR, 0, -1.2, 0);
    M(new THREE.BoxGeometry(0.02, 2.0, 0.02), this.edgeMat, this.wristR, 0, -1.2, 0.06);
    this.armL.position.set(0.5, 0.82, 0);
    this.torso.add(this.armL);
    M(new THREE.CylinderGeometry(0.1, 0.08, 0.55, 6), this.armorMat, this.armL, 0, -0.27, 0);
    this.elbowL.position.y = -0.55;
    this.armL.add(this.elbowL);
    M(new THREE.CylinderGeometry(0.08, 0.09, 0.5, 6), this.armorMat, this.elbowL, 0, -0.25, 0);
    // Twin-Fang: a reverse-grip wakizashi in the off hand, drawn at the phase-2 break
    const fang = new THREE.Group();
    fang.position.y = -0.55;
    this.elbowL.add(fang);
    M(new THREE.CylinderGeometry(0.035, 0.035, 0.4, 6), darkMat, fang, 0, 0.05, 0);
    M(new THREE.CylinderGeometry(0.1, 0.1, 0.03, 8), goldMat, fang, 0, -0.14, 0);
    M(new THREE.BoxGeometry(0.03, 1.3, 0.1), bladeMat, fang, 0, 0.75, 0.02);
    M(new THREE.BoxGeometry(0.018, 1.3, 0.018), this.edgeMat, fang, 0, 0.75, 0.07);
    fang.rotation.x = 0.25;
    fang.visible = false;
    this.bladeL = fang;
    return core;
  }

  // ------------------------------------------------------------------ state

  get active(): boolean {
    return this.state !== 'hidden' && this.state !== 'dead';
  }
  get targetable(): boolean {
    return this.active && this.state !== 'intro' && this.state !== 'dying' && this.state !== 'phasebreak' && this.state !== 'resurrect';
  }
  /** Deathblow pips shown on the HUD (the hidden one appears only once revealed). */
  get pipCount(): number {
    return this.def.phases + (this.phase > this.def.phases ? 1 : 0);
  }
  /** True once the secret Apotheosis phase has been revealed. */
  get apotheosis(): boolean {
    return this.phase > this.def.phases;
  }
  get staggered(): boolean {
    return this.state === 'stagger';
  }
  get defeated(): boolean {
    return this.state === 'dying' || this.state === 'dead';
  }
  get radius(): number {
    return this.def.radius;
  }
  get centerY(): number {
    return this.def.centerY;
  }
  /** Deathblow pips still standing. */
  get pipsLeft(): number {
    if (this.defeated) return 0;
    return this.pipCount - (this.phase - 1);
  }

  reset(): void {
    this.state = 'hidden';
    this.phase = 1;
    this.hp = this.maxHp;
    this.posture = 0;
    this.resist = -1;
    this.platesBrokenPhase = 0;
    this.group.visible = false;
    this.light.intensity = 0;
    this.shadow.visible = false;
    this.reticle.visible = this.glyph.visible = this.line.visible = this.sweepRing.visible = false;
    for (let i = 0; i < this.plates.length; i++) {
      this.plates[i].visible = true;
      this.plateFly[i] = 0;
      this.plateGone[i] = false;
    }
    this.blinkSlash = false;
    this.kunaiLeft = 0;
    this.auraT = 0;
    this.auraMat.opacity = 0.55;
    this.moveCd.clear();
    this.lastMove = '';
    this.novaDone = false;
    this.hopT = 0;
    this.y = 0;
    this.readAggro = this.readDeflect = this.readDash = this.readJump = this.farT = 0;
    this.kunaiFan = this.shadesDone = false;
    this.announced.clear();
    for (const h of this.hazards) {
      h.active = false;
      h.mesh.visible = false;
    }
    this.safeMesh.visible = false;
    if (this.bladeL) this.bladeL.visible = false;
    this.group.scale.setScalar(this.def.key === 'colossus' ? 1.05 : 1);
  }

  spawn(x: number, z: number): void {
    this.reset();
    this.state = 'intro';
    this.timer = this.def.key === 'colossus' ? 2.2 : 1.2;
    this.pos.set(x, 0, z);
    this.y = this.def.key === 'colossus' ? -6 : 9;
    this.group.visible = true;
    this.shadow.visible = true;
    this.cd = 1.2;
    this.summonCd = 12;
    this.audio.bossRoar();
    this.fx.ring(this.pos.x, this.pos.z, this.def.key === 'colossus' ? 0xff2040 : 0xffb347, 12, 1.2);
  }

  // ------------------------------------------------------------------ incoming damage

  applySlash(ev: SlashEvent, weapons: Weapons, host: CombatHost): number {
    if (!this.targetable || ev.id === this.lastSlash) return 0;
    const R = this.def.radius;
    const s = STANCES[ev.stance];
    const dx = this.pos.x - ev.x;
    const dz = this.pos.z - ev.z;
    const dist = Math.hypot(dx, dz);
    const range = ev.range ?? s.range;
    const arc = ev.arc ?? s.arc;
    if (dist - R > range) return 0;
    const ang = Math.abs(angleDiff(ev.yaw, Math.atan2(dx, dz)));
    if (arc < Math.PI * 2 - 1e-3 && ang > arc / 2 + Math.atan2(R, dist)) return 0;
    this.lastSlash = ev.id;
    this.flash = 1;

    // Kasumi counter stance: striking into it triggers an instant counter-cut (deflect it on reflex!)
    if (this.state === 'counter' && !ev.trueDamage) {
      this.fx.spray(this.pos.x, this.def.centerY, this.pos.z, -dx, -dz, 16, 0xffffff, 14);
      host.floatText(this.pos.x, this.def.topY + 0.3, this.pos.z, 'COUNTERED!', '#ffffff', 22);
      host.impact(0.05);
      this.audio.clang();
      this.comboLen = 1;
      this.comboLeft = 0;
      this.comboIdx = 0;
      this.blinkSlash = false;
      this.state = 'combo_windup';
      this.timer = 0.2;
      return 0; // being countered is not a landed hit (no charge, no resistance, no Harmony)
    }

    if (ev.trueDamage) {
      this.fx.burst(this.pos.x, this.def.centerY, this.pos.z, 30, 0xffffff, 12, 0.6, 0.14, 0.5, 1.4);
      if (this.state !== 'stagger') {
        this.hp = Math.max(0, this.hp - 150);
        this.addPosture(this.maxPosture * 0.4, host);
        if (this.hp <= 0 || this.posture >= this.maxPosture) this.enterStagger(host);
        else this.stun(1.5);
      }
      return 1;
    }
    if (this.state === 'stagger') {
      this.hp = Math.max(1, this.hp - s.hpDmg * 0.5);
      this.fx.spray(this.pos.x, this.def.centerY * 0.6, this.pos.z, -dx, -dz, 6, 0xff6070, 9);
      return 1;
    }
    // ---- Sekiro rule: a boss that isn't mid-attack GUARDS. Openings come from deflects (riposte),
    // the Iai Flash, or a punish window (Mikiri pin, buried sword, exhaustion, deflect recoil) —
    // never from mashing. Plain slashes also deal reduced posture to bosses.
    const opener = !!(ev.riposte || ev.iai);
    const guarded = (this.state === 'idle' || this.state === 'recover') && this.punishT <= 0;
    if (ev.kind === 'slash') this.mashHits += 1;
    // Vanguard parry-counter: the more you spam slashes at it, the more it reads and parries them,
    // answering with an instant counter-cut (deflect it!). Iai Flash and ripostes can't be parried.
    if (this.def.hasBlink && ev.kind === 'slash') this.readAggro += 1;
    if (
      this.def.hasBlink &&
      ev.kind === 'slash' &&
      !opener &&
      guarded &&
      Math.random() < Math.min(0.6, 0.1 + this.readAggro * 0.07 + (this.phase >= 2 ? 0.1 : 0))
    ) {
      this.fx.spray(this.pos.x, this.def.centerY, this.pos.z, -dx, -dz, 18, 0xffd34d, 15);
      this.fx.star(this.pos.x - dx * 0.3, this.def.centerY, this.pos.z - dz * 0.3, 0xffd890);
      this.audio.clang();
      host.hitStop(0.05);
      host.floatText(this.pos.x, this.def.topY, this.pos.z, 'PARRIED — COUNTER!', '#ffd34d', 19);
      if (this.readAggro >= 3) this.adapt('aggro', 'ADAPTS: IT READS YOUR SLASHES', host);
      this.hopT = 0;
      this.comboLen = 1;
      this.comboLeft = 0;
      this.comboIdx = 0;
      this.comboVariant = 'std';
      this.blinkSlash = false;
      this.state = 'combo_windup';
      this.timer = 0.26;
      return 0; // a parried swing is not a landed hit
    }
    if (ev.kind === 'slash' && !opener && guarded) {
      // block chance climbs with mashing; Amber's guard-break halves it instead of ignoring it
      const mash = Math.min(0.3, Math.max(0, this.mashHits - 2) * 0.06);
      const blockChance = ((this.def.key === 'colossus' ? COLOSSUS_BLOCK : BOSS_BLOCK) + mash) * (s.breaksGuard ? 0.5 : 1);
      if (Math.random() < blockChance) {
        this.addPosture(s.postureDmg * 0.15, host);
        this.fx.spray(this.pos.x, this.def.centerY * 0.6, this.pos.z, -dx, -dz, 8, 0xfff2b0, 9);
        this.audio.guard();
        // a mashing streak earns a guard-counter (deflect it — then punish)
        if (this.mashHits >= 4 && Math.random() < 0.45) {
          host.floatText(this.pos.x, this.def.topY, this.pos.z, 'GUARD — COUNTER!', '#ffd34d', 17);
          this.mashHits = 0;
          this.hopT = 0;
          this.comboLen = 1;
          this.comboLeft = 0;
          this.comboIdx = 0;
          this.comboVariant = 'std';
          this.blinkSlash = false;
          this.state = 'combo_windup';
          this.timer = this.def.key === 'colossus' ? 0.36 : 0.28;
        } else {
          host.floatText(this.pos.x, this.def.topY, this.pos.z, 'BLOCKED', '#ffe7a3', 15);
          this.checkBreak(host);
        }
        return 0; // blocked swings are not landed hits
      }
    }
    const dmg = weapons.damageFor(ev.stance, this.resist, (ev.mul ?? 1) * (ev.kind === 'slash' && ev.combo === s.comboLen - 1 ? 1.3 : 1));
    this.hp -= dmg.hp;
    // plain slashes chip posture; deflects, ripostes, the Iai and punish windows are what break it
    this.addPosture(dmg.posture * (opener || this.punishT > 0 ? 1 : SLASH_POSTURE_VS_BOSS), host);
    const sparkCol = dmg.tag === 'resisted' ? 0x8899aa : dmg.tag === 'effective' ? 0xfff27a : 0xff6070;
    this.fx.spray(this.pos.x, this.def.centerY * 0.6, this.pos.z, -dx, -dz, 10, sparkCol, 10);
    if (dmg.tag === 'resisted') {
      host.floatText(this.pos.x, this.def.topY, this.pos.z, 'RESISTED', '#9aa7b8', 16);
      this.audio.thud();
    } else if (dmg.tag === 'effective') {
      host.floatText(this.pos.x, this.def.topY + 0.2, this.pos.z, 'EFFECTIVE!', '#fff27a', 18);
      this.audio.effective();
    }
    if (this.hp <= 0) {
      this.hp = 0;
      this.enterStagger(host);
    } else {
      this.checkBreak(host);
    }
    return dmg.tag === 'resisted' ? -1 : 1;
  }

  applyRadial(x: number, z: number, radius: number, hpDmg: number, postureDmg: number, host: CombatHost): void {
    if (!this.targetable || this.state === 'stagger') return;
    if (Math.hypot(this.pos.x - x, this.pos.z - z) > radius + this.def.radius) return;
    this.hp = Math.max(0, this.hp - hpDmg);
    this.addPosture(postureDmg, host);
    this.flash = 1;
    if (this.hp <= 0) this.enterStagger(host);
    else this.checkBreak(host);
  }

  boltHit(x: number, z: number, host: CombatHost): boolean {
    if (!this.targetable) return false;
    if (Math.hypot(this.pos.x - x, this.pos.z - z) > this.def.radius + 0.35) return false;
    this.fx.burst(x, 1.5, z, 14, 0xffd34d, 9, 0.4, 0.12, 0.5, 1.6);
    // reflected bolt / Spore-Kunai: a fifth of the posture bar per needle
    this.applyRadial(this.pos.x, this.pos.z, 0, 30, this.maxPosture * 0.2, host);
    if (this.def.hasKunai) host.floatText(this.pos.x, this.def.topY + 0.3, this.pos.z, 'KUNAI RETURNED!', '#ffd34d', 16);
    return true;
  }

  stun(seconds: number): void {
    if (!this.targetable || this.state === 'stagger') return;
    this.sweepRing.visible = false;
    this.vx = this.vz = 0;
    this.y = 0;
    this.comboLeft = 0;
    this.buried = false;
    this.blinkSlash = false;
    this.state = 'recover';
    this.timer = seconds;
    this.punishT = seconds; // stunned = open
    this.cd = Math.max(this.cd, 0.6);
  }

  /** Posture gain + plates shattering off at 1/3 and 2/3 of the bar (3rd falls on the Deathblow). */
  private addPosture(v: number, host: CombatHost): void {
    this.posture = Math.min(this.maxPosture, this.posture + v);
    this.postureIdle = 0;
    if (!this.plates.length) return;
    const perPhase = this.plates.length / this.def.phases;
    const want = Math.min(perPhase - 1, Math.floor((this.posture / this.maxPosture) * perPhase));
    while (this.platesBrokenPhase < want) {
      this.platesBrokenPhase++;
      this.shatterPlate();
      host.shake(0.25);
    }
  }

  /** A plate tears loose and visibly flies off, spinning outward, before bursting. */
  private shatterPlate(): void {
    const i = this.plateGone.indexOf(false);
    if (i < 0) return;
    const p = this.plates[i];
    this.plateGone[i] = true;
    this.plateFly[i] = 0.9;
    this.plateAng[i] = Math.atan2(p.position.z, p.position.x);
    p.getWorldPosition(this.tmpV);
    this.fx.burst(this.tmpV.x, this.tmpV.y, this.tmpV.z, 16, 0xff6070, 8, 0.6, 0.12, 0.4, 1.6);
    this.audio.thud();
  }

  private checkBreak(host: CombatHost): boolean {
    if (this.posture >= this.maxPosture) {
      this.enterStagger(host);
      return true;
    }
    return false;
  }

  private enterStagger(host: CombatHost): void {
    this.state = 'stagger';
    this.timer = 4.2;
    this.posture = this.maxPosture;
    this.vx = this.vz = 0;
    this.y = 0;
    this.buried = this.blinkSlash = false;
    this.sweepRing.visible = false;
    this.safeMesh.visible = false;
    this.sweepLeft = 0;
    this.fx.burst(this.pos.x, this.def.centerY, this.pos.z, 30, 0xff2040, 10, 0.7, 0.16, 0.5, 1.6);
    host.floatText(this.pos.x, this.def.topY + 0.4, this.pos.z, 'POSTURE BROKEN — DEATHBLOW!', '#ff4060', 20);
    host.shake(0.5);
  }

  canDeathblow(px: number, pz: number, range: number): boolean {
    return this.state === 'stagger' && Math.hypot(this.pos.x - px, this.pos.z - pz) - this.def.radius <= range;
  }

  /** Lysis Deathblow: consumes one phase pip. */
  deathblow(host: CombatHost, swarm: SwarmManager): 'phase' | 'hidden' | 'dead' {
    const c = this.def.key === 'colossus' ? 0xff2040 : 0xffb347;
    this.fx.burst(this.pos.x, this.def.centerY, this.pos.z, 90, c, 18, 1.0, 0.22, 0.5, 1.8);
    this.fx.spray(this.pos.x, this.def.centerY, this.pos.z, 1, 0, 30, 0xffd34d, 16);
    this.fx.ring(this.pos.x, this.pos.z, c, 14, 0.9);
    // remaining plates of this phase shatter
    const perPhase = this.plates.length / this.def.phases;
    while (this.plates.length && this.platesBrokenPhase < perPhase) {
      this.platesBrokenPhase++;
      this.shatterPlate();
    }
    if (this.phase < this.def.phases) {
      this.phase++;
      this.platesBrokenPhase = 0;
      this.state = 'phasebreak';
      this.timer = 2.2;
      this.hp = this.maxHp;
      this.posture = 0;
      this.audio.bossRoar();
      this.fx.wall(this.pos.x, this.pos.z, 0xff2040, 12, 0.8, 1.6);
      swarm.applyRadial(this.pos.x, this.pos.z, 10, 40, 60, host, 16);
      host.knockPlayer(this.pos.x, this.pos.z, 16);
      host.shake(1.0);
      if (this.bladeL && this.phase === 2) this.bladeL.visible = true; // Twin-Fang draws
      return 'phase';
    }
    if (this.def.hiddenPhase && this.phase === this.def.phases) {
      // the "death" is a lie: the Colossus collapses, then rises as its Apotheosis
      this.phase++;
      this.platesBrokenPhase = 0;
      this.state = 'resurrect';
      this.timer = RESURRECT_TIME;
      this.hp = this.maxHp * 0.85;
      this.posture = 0;
      this.resist = -1;
      this.moveCd.clear();
      this.novaDone = false;
      this.resolved = false;
      for (const h of this.hazards) {
        h.active = false;
        h.mesh.visible = false;
      }
      this.audio.resurrect();
      swarm.applyRadial(this.pos.x, this.pos.z, 14, 200, 200, host, 22);
      host.knockPlayer(this.pos.x, this.pos.z, 14);
      return 'hidden';
    }
    this.state = 'dying';
    this.timer = this.def.key === 'colossus' ? 2.4 : 1.4;
    this.hp = 0;
    this.safeMesh.visible = false;
    for (const h of this.hazards) {
      h.active = false;
      h.mesh.visible = false;
    }
    return 'dead';
  }

  // ------------------------------------------------------------------ simulation

  update(dt: number, player: Player, weapons: Weapons, host: CombatHost, swarm: SwarmManager, camera: THREE.Camera): void {
    if (this.state === 'hidden' || this.state === 'dead') return;
    const def = this.def;
    const R = def.radius;
    this.time += dt;
    this.lastDt = dt;
    this.flash = Math.max(0, this.flash - dt * 5);
    this.postureIdle += dt;
    const f = this.phase >= 3 ? 1.4 : this.phase === 2 ? 1.25 : 1;
    for (const [k, v] of this.moveCd) this.moveCd.set(k, v - dt);
    if (this.pendingStep) {
      // Colossus footfalls: the ground answers every step
      this.pendingStep = false;
      host.shake(0.07);
      this.fx.ring(this.pos.x, this.pos.z, 0x553038, 2.6, 0.3);
    }
    this.updateHazards(dt, player, host);

    // ---- read the player (decaying habit counters) — drives the Vanguard's adaptations
    {
      const near = Math.hypot(player.pos.x - this.pos.x, player.pos.z - this.pos.z) < 11;
      if (player.dashing && !this.prevDash && near) this.readDash += 1;
      if (player.airborne && !this.prevAir && near) this.readJump += 1;
      this.prevDash = player.dashing;
      this.prevAir = player.airborne;
      this.readAggro = Math.max(0, this.readAggro - dt * 0.35);
      this.mashHits = Math.max(0, this.mashHits - dt * 1.3);
      this.punishT = Math.max(0, this.punishT - dt);
      this.readDeflect = Math.max(0, this.readDeflect - dt * 0.06);
      this.readDash = Math.max(0, this.readDash - dt * 0.18);
      this.readJump = Math.max(0, this.readJump - dt * 0.15);
      const far = Math.hypot(player.pos.x - this.pos.x, player.pos.z - this.pos.z) > this.def.radius + 7;
      this.farT = Math.min(6, Math.max(0, this.farT + (far ? dt : -dt * 0.6)));
    }
    // Twin-Fang below half HP: two Ronin Shades join the duel (once)
    if (this.def.hasBlink && this.phase >= 2 && !this.shadesDone && this.hp < this.maxHp * 0.5 && this.targetable && this.state !== 'stagger') {
      this.shadesDone = true;
      for (const s of [-1, 1]) {
        const a = Math.atan2(player.pos.x - this.pos.x, player.pos.z - this.pos.z) + s * 1.3;
        let x = player.pos.x - Math.sin(a) * 5;
        let z = player.pos.z - Math.cos(a) * 5;
        const rr = Math.hypot(x, z);
        const lim = ARENA_RADIUS - 2;
        if (rr > lim) {
          x *= lim / rr;
          z *= lim / rr;
        }
        swarm.spawn(EnemyType.Elite, x, z, this.resist);
        this.fx.burst(x, 1.2, z, 24, 0xffb347, 8, 0.6, 0.14, 0.6, 1.6);
      }
      this.audio.counterStance();
      host.floatText(this.pos.x, this.def.topY + 0.8, this.pos.z, 'RONIN SHADES — IT IS NOT ALONE', '#ffb347', 19);
    }
    const dx = player.pos.x - this.pos.x;
    const dz = player.pos.z - this.pos.z;
    const dist = Math.hypot(dx, dz) || 1e-3;
    const ux = dx / dist;
    const uz = dz / dist;
    let tvx = 0;
    let tvz = 0;
    let direct = false;
    let faceTarget = true;

    // AMR: Phase 2 Colossus wears a Chromatic AMR Shield that re-tunes every 15 s to the stance
    // you are holding right now, forcing a mid-combo stance swap to keep posture pressure up;
    // otherwise the boss adapts to the over-used stance after a short delay.
    // Apotheosis: the shield becomes a Mirror — it re-tunes to your stance every 8 s instead of 15.
    if (def.key === 'colossus' && this.phase >= 2 && this.targetable) {
      this.auraT -= dt;
      if (this.auraT <= 0) {
        this.auraT = this.phase >= 3 ? 8 : CHROMA_PERIOD;
        const next = this.resist !== weapons.stance ? weapons.stance : (this.resist + 1) % 3;
        this.setResist(next, host, true);
      }
    } else {
      const dom = weapons.mutationsEnabled ? weapons.dominantResist() : -1;
      if (dom !== this.resist) {
        this.mutateT += dt;
        if (this.mutateT > 1.6) {
          this.mutateT = 0;
          this.setResist(dom, host);
        }
      } else {
        this.mutateT = 0;
      }
    }

    this.timer -= dt;
    switch (this.state) {
      case 'intro': {
        const k = 1 - Math.max(0, this.timer) / (def.key === 'colossus' ? 2.2 : 1.2);
        this.y = def.key === 'colossus' ? Math.min(0, -6 + k * 6.5) : Math.max(0, 9 * (1 - k * k));
        if (this.timer <= 0) {
          this.y = 0;
          this.state = 'idle';
          if (def.key === 'vanguard') {
            this.fx.ring(this.pos.x, this.pos.z, 0xffb347, 6, 0.5);
            host.shake(0.6);
            this.audio.slam();
          }
        }
        break;
      }
      case 'idle': {
        this.cd -= dt;
        this.summonCd -= dt;
        // ---- footwork: hold a fighting distance band and circle-strafe, flipping direction
        // at random beats (sometimes stopping dead), so the boss reads as a living duelist
        this.strafeT -= dt;
        if (this.strafeT <= 0) {
          this.strafeT = 1.1 + Math.random() * 2.0;
          this.strafeDir = Math.random() < 0.5 ? -1 : 1;
          this.strafeAmp = Math.random() < 0.2 ? 0 : 0.35 + Math.random() * 0.6;
        }
        const lo = R + (def.key === 'vanguard' ? 1.4 : 1.2);
        const hi = R + (def.key === 'vanguard' ? 3.6 : 3.0);
        const want = dist > hi ? 1 : dist < lo ? -0.75 : 0;
        let speed = def.speed * f;
        // the Vanguard closes big gaps with a low sprint
        if (def.key === 'vanguard' && dist > R + 8) speed *= 2.1;
        tvx = (ux * want + -uz * this.strafeDir * this.strafeAmp) * speed;
        tvz = (uz * want + ux * this.strafeDir * this.strafeAmp) * speed;
        // Apotheosis hover: drifts rather than walks
        if (this.phase >= 3) this.y += (0.7 + Math.sin(this.time * 1.7) * 0.25 - this.y) * Math.min(1, dt * 3);
        // desperation: the Apotheosis Nova fires once below 45% HP, ahead of everything else
        if (this.phase >= 3 && !this.novaDone && this.hp < this.maxHp * 0.45 && this.cd <= 0) {
          this.startNova(player, host);
        } else if (def.hasSummon && this.phase === 2 && this.summonCd <= 0 && swarm.alive === 0) {
          // Phase 2 only: once the last pack is cleared, call a fresh small tactical pack (8)
          this.beginSummon(8);
        } else if (
          // anti-air: a jumper near the Vanguard gets cut out of the sky (Rising Swallow)
          this.def.hasBlink &&
          this.readJump >= 2 &&
          player.airborne &&
          dist < R + 3.8 &&
          (this.moveCd.get('antiAir') ?? 0) <= 0
        ) {
          this.moveCd.set('antiAir', 3.5);
          this.adapt('jump', 'ADAPTS: RISING SWALLOW — IT WAITS FOR YOUR JUMPS', host);
          this.comboLen = 1;
          this.comboLeft = 0;
          this.comboIdx = 0;
          this.comboVariant = 'std';
          this.blinkSlash = false;
          this.state = 'combo_windup';
          this.timer = 0.22;
          this.audio.windup();
        } else if (this.cd <= 0 && !player.dead) {
          this.chooseMove(dist, player, host);
        }
        break;
      }
      case 'plates': {
        // Plate Barrage: the orbiting shield plates are hurled one by one — deflect them home
        tvx = tvz = 0;
        if (this.timer <= 0) {
          const i = this.firePlate(player, swarm);
          this.platesLeft--;
          if (i >= 0) this.audio.kunai();
          // the last plate is held a beat longer: don't mash the deflect
          if (this.platesLeft > 0) this.timer = this.platesLeft === 1 ? 0.62 : 0.3;
          else this.toRecover(0.7);
        }
        break;
      }
      case 'grab_windup': {
        tvx = -ux * 0.5;
        tvz = -uz * 0.5;
        this.ldx = ux;
        this.ldz = uz;
        if (this.timer <= 0) {
          this.state = 'grab';
          this.timer = 0.32;
          this.resolved = false;
        }
        break;
      }
      case 'grab': {
        direct = true;
        faceTarget = false;
        tvx = this.ldx * 15;
        tvz = this.ldz * 15;
        if (!this.resolved && dist < R + 1.3) {
          this.resolved = true;
          const o = host.incoming('sweep', this.pos.x, this.pos.z, 34, 40);
          if (o === 'hit') {
            this.audio.grab();
            host.knockPlayer(this.pos.x, this.pos.z, 22);
            host.shake(0.9);
            host.impact(0.06);
            host.floatText(player.pos.x, 2.8, player.pos.z, 'CRUSHED', '#ff4060', 22);
          }
        }
        if (this.state === 'grab' && this.timer <= 0) this.toRecover(1.0);
        break;
      }
      case 'cast': {
        // sword driven into the floor: fissures / spore rain erupt from the ground
        tvx = tvz = 0;
        if (this.timer <= 0) this.toRecover(this.castKind === 'fissure' ? 0.9 : 1.1);
        break;
      }
      case 'counter': {
        // Kasumi counter stance: sheathed, perfectly still; if you don't take the bait it lunges
        tvx = tvz = 0;
        if (this.timer <= 0) this.startPerilous('thrust_windup', host, 0.42, '☣ IAI THRUST — MIKIRI!');
        break;
      }
      case 'nova': {
        // Apotheosis Nova: rises and charges, then two pulses; the cyan sanctuary is the answer
        tvx = tvz = 0;
        faceTarget = false;
        const k = this.novaPulse > 0 ? 1 : 1 - Math.max(0, this.timer) / NOVA_TIME;
        this.y = 0.7 + k * 3.2;
        if (Math.random() < dt * 14) {
          const a = Math.random() * Math.PI * 2;
          this.fx.burst(this.pos.x + Math.cos(a) * 9 * (1 - k), 1 + Math.random() * 4, this.pos.z + Math.sin(a) * 9 * (1 - k), 3, 0xd080ff, 2, 0.5, 0.14, 0.5, 2, -6);
        }
        if (this.timer <= 0) this.detonateNova(player, host);
        break;
      }
      case 'resurrect': {
        // collapse (dying pose) → silence → rises as the Apotheosis
        tvx = tvz = 0;
        faceTarget = false;
        const e = RESURRECT_TIME - Math.max(0, this.timer);
        if (e < 1.4) {
          this.y = Math.max(-0.6, -e * 0.5);
        } else {
          if (!this.resolved) {
            this.resolved = true;
            host.impact(0.12);
            host.shake(1.2);
            this.fx.wall(this.pos.x, this.pos.z, 0xd080ff, 16, 1.0, 2.4);
            this.fx.burst(this.pos.x, 2, this.pos.z, 80, 0xd080ff, 16, 1.0, 0.2, 0.6, 2);
            for (let i = 0; i < this.plates.length; i++) {
              this.plateGone[i] = false;
              this.plateFly[i] = 0;
              this.plates[i].visible = true;
            }
          }
          const k = Math.min(1, (e - 1.4) / (RESURRECT_TIME - 1.4));
          this.y = -0.6 + k * 1.3;
          if (Math.random() < dt * 20) this.fx.burst(this.pos.x, 0.3, this.pos.z, 4, 0xd080ff, 5, 0.6, 0.12, 0.95, 2, -8);
        }
        if (this.timer <= 0) {
          this.state = 'idle';
          this.cd = 0.8;
          this.auraT = 0;
          this.resolved = false;
        }
        break;
      }
      case 'blink_windup': {
        // crouch + blade glint, then vanish and reappear behind / beside the player
        tvx = tvz = 0;
        if (this.timer <= 0) this.doBlink(player, host);
        break;
      }
      case 'kunai': {
        tvx = tvz = 0;
        if (this.timer <= 0) {
          const lead = 0.18;
          if (this.kunaiFan) {
            // Shadow-Kunai Fan: five needles at once in a spread — the centre one is aimed at you
            const base = Math.atan2(player.pos.x - this.pos.x, player.pos.z - this.pos.z);
            for (let k = -2; k <= 2; k++) {
              const a = base + k * 0.16;
              swarm.fireBossKunai(this.pos.x, this.pos.z, this.pos.x + Math.sin(a) * 20, this.pos.z + Math.cos(a) * 20, 16);
            }
            this.kunaiLeft = 1;
          } else {
            swarm.fireBossKunai(this.pos.x, this.pos.z, player.pos.x + player.vel.x * lead, player.pos.z + player.vel.z * lead, 17);
          }
          this.audio.kunai();
          this.wristR.getWorldPosition(this.cueP);
          this.fx.star(this.cueP.x, this.cueP.y, this.cueP.z, 0xffb347);
          this.kunaiLeft--;
          if (this.kunaiLeft > 0) this.timer = 0.34;
          else this.toRecover(0.55);
        }
        break;
      }
      case 'leap_windup': {
        tvx = tvz = 0;
        // keep tracking the player until the last 0.2 s, then the landing spot is committed
        if (this.timer > 0.2) {
          this.leapTx = player.pos.x;
          this.leapTz = player.pos.z;
        }
        if (this.timer <= 0) {
          this.state = 'leap';
          this.timer = LEAP_TIME;
          this.leapFx = this.pos.x;
          this.leapFz = this.pos.z;
          const r = Math.hypot(this.leapTx, this.leapTz);
          const lim = ARENA_RADIUS - R - 0.6;
          if (r > lim) {
            this.leapTx *= lim / r;
            this.leapTz *= lim / r;
          }
          this.audio.leap();
          this.fx.ring(this.pos.x, this.pos.z, 0xff2040, 5, 0.4);
        }
        break;
      }
      case 'leap': {
        direct = true;
        faceTarget = false;
        tvx = tvz = 0;
        const k = 1 - Math.max(0, this.timer) / LEAP_TIME;
        const e = k * k * (3 - 2 * k);
        this.pos.x = this.leapFx + (this.leapTx - this.leapFx) * e;
        this.pos.z = this.leapFz + (this.leapTz - this.leapFz) * e;
        this.y = Math.sin(k * Math.PI) * 7.5;
        this.yaw += angleDiff(this.yaw, Math.atan2(this.leapTx - this.leapFx, this.leapTz - this.leapFz)) * Math.min(1, dt * 8);
        if (this.timer <= 0) {
          this.y = 0;
          this.state = 'leap_land';
          this.timer = 0.45;
          this.shockR = 0;
          this.resolved = false;
          this.audio.quake();
          host.shake(0.9);
          this.fx.wall(this.pos.x, this.pos.z, 0xff2040, SHOCK_RADIUS, 0.45, 1.2);
          this.fx.burst(this.pos.x, 0.4, this.pos.z, 40, 0xff6070, 12, 0.7, 0.16, 0.5, 1.6);
          // crushed directly under the landing: only i-frames or being airborne save you
          if (Math.hypot(player.pos.x - this.pos.x, player.pos.z - this.pos.z) < R + 1.2) {
            this.resolved = true;
            host.incoming('sweep', this.pos.x, this.pos.z, 32, 36);
          }
        }
        break;
      }
      case 'leap_land': {
        tvx = tvz = 0;
        faceTarget = false;
        const prev = this.shockR;
        this.shockR = (1 - Math.max(0, this.timer) / 0.45) * SHOCK_RADIUS;
        if (!this.resolved && dist >= prev - 0.6 && dist <= this.shockR + 0.6) {
          this.resolved = true;
          host.incoming('sweep', this.pos.x, this.pos.z, 26, 32);
        }
        if (this.timer <= 0) {
          this.sweepRing.visible = false;
          // sword buried in the floor: a long, readable punish window
          this.toRecover(1.9);
          this.buried = true;
          this.punishT = 1.9;
          host.floatText(this.pos.x, this.def.topY, this.pos.z, 'OPENING — PUNISH!', '#7ff8ff', 18);
        }
        break;
      }
      case 'combo_windup': {
        tvx = -ux * 1.2;
        tvz = -uz * 1.2;
        if (this.timer <= 0) {
          this.state = 'combo_strike';
          this.timer = 0.2;
          this.ldx = ux;
          this.ldz = uz;
          this.resolved = false;
        }
        break;
      }
      case 'combo_strike': {
        direct = true;
        tvx = this.ldx * def.lunge;
        tvz = this.ldz * def.lunge;
        faceTarget = false;
        if (!this.resolved && this.timer <= 0.13) {
          this.resolved = true;
          const heavy = this.comboIdx === this.comboLen - 1;
          this.fx.ring(this.pos.x + this.ldx * R * 1.2, this.pos.z + this.ldz * R * 1.2, 0xffd890, heavy ? 3.2 : 2.0, 0.22);
          // the blow travels along its committed direction: a well-read sidestep can make it whiff
          const inArc = (dx * this.ldx + dz * this.ldz) / dist > COMBO_ARC_COS || dist < R + 0.8;
          if (dist < def.reach && inArc) {
            const o = host.incoming('normal', this.pos.x, this.pos.z, def.dmg[heavy ? 1 : 0], def.pdmg[heavy ? 1 : 0]);
            this.react(o, host, heavy);
          }
        }
        if (this.state === 'combo_strike' && this.timer <= 0) {
          // Mix-up feint (Genichiro-style): after the 2nd blow the Vanguard (any time) or the
          // Phase-2 Colossus may cancel the rest of the string into a perilous thrust.
          const canFeint = !this.blinkSlash && this.comboIdx >= 1 && this.comboLeft > 0 && (def.hasBlink || this.phase === 2);
          if (canFeint && Math.random() < (def.hasBlink ? 0.25 : 0.22)) {
            this.comboLeft = 0;
            this.startPerilous('thrust_windup', host, FEINT_WINDUP, '☣ MIX-UP THRUST — MIKIRI!');
          } else if (this.comboLeft > 0) {
            this.comboLeft--;
            this.comboIdx++;
            this.state = 'combo_windup';
            this.timer = this.windups()[Math.min(this.comboLen - 1, this.comboIdx)] * this.rhythmJitter();
            if (this.comboVariant === 'hold' && this.comboLeft === 0) this.timer += 0.45; // the long, cruel pause
            this.audio.windup();
          } else if (this.comboVariant === 'sweepEnd') {
            // the string flows straight into a perilous low sweep: deflect, deflect… JUMP
            this.comboVariant = 'std';
            this.startPerilous('sweep_windup', host, 0.5, '☣ FOLLOW-UP SWEEP — JUMP!');
          } else if (this.comboVariant === 'thrustEnd') {
            this.comboVariant = 'std';
            this.startPerilous('thrust_windup', host, 0.55, '☣ FOLLOW-UP THRUST — MIKIRI!');
          } else {
            this.toRecover(0.6);
          }
        }
        break;
      }
      case 'recover': {
        if (this.hopT > 0) {
          // backstep hop out of punishment range (Vanguard leaps, Colossus shoves back)
          this.hopT -= dt;
          direct = true;
          tvx = -ux * this.hopSpeed;
          tvz = -uz * this.hopSpeed;
          if (def.key === 'vanguard') this.y = Math.max(0, Math.sin((1 - Math.max(0, this.hopT) / 0.3) * Math.PI) * 0.9);
          if (this.hopT <= 0 && def.key === 'vanguard') {
            this.y = 0;
            this.fx.ring(this.pos.x, this.pos.z, 0xffb347, 1.6, 0.25);
          }
        } else {
          tvx = this.vx * 0.5;
          tvz = this.vz * 0.5;
        }
        if (this.timer <= 0) this.state = 'idle';
        break;
      }
      case 'thrust_windup': {
        tvx = -ux * 0.8;
        tvz = -uz * 0.8;
        if (this.timer > 0.15) {
          this.ldx = ux;
          this.ldz = uz;
        }
        if (this.timer <= 0) {
          this.state = 'thrust';
          this.timer = def.key === 'colossus' ? 0.45 : 0.35;
          this.resolved = false;
        }
        break;
      }
      case 'thrust': {
        direct = true;
        faceTarget = false;
        tvx = this.ldx * 32;
        tvz = this.ldz * 32;
        if (!this.resolved && dist < R + 0.9) {
          this.resolved = true;
          const o = host.incoming('thrust', this.pos.x, this.pos.z, 26, 30);
          this.react(o, host, false);
        }
        if (this.state === 'thrust' && this.timer <= 0) this.toRecover(0.8);
        break;
      }
      case 'sweep_windup': {
        tvx = tvz = 0;
        if (this.timer <= 0) {
          this.state = 'sweep';
          this.timer = 0.5;
          this.sweepR = 0;
          this.resolved = false;
          this.audio.slam();
          host.shake(0.35);
        }
        break;
      }
      case 'sweep': {
        tvx = tvz = 0;
        const prev = this.sweepR;
        this.sweepR = (1 - Math.max(0, this.timer) / 0.5) * SWEEP_RADIUS;
        if (!this.resolved && dist >= prev - 0.6 && dist <= this.sweepR + 0.6 && dist < SWEEP_RADIUS) {
          this.resolved = true;
          host.incoming('sweep', this.pos.x, this.pos.z, 24, 30);
        }
        if (this.timer <= 0) {
          if (this.sweepLeft > 0) {
            // Blade Ring: the next wave comes on an off-beat — jump… and jump again
            this.sweepLeft--;
            this.state = 'sweep_windup';
            this.timer = this.sweepLeft === 0 ? 0.62 : 0.34;
            this.perilDur = this.timer;
            this.sweepR = 0;
            this.audio.perilous();
          } else {
            this.sweepRing.visible = false;
            this.toRecover(0.7);
          }
        }
        break;
      }
      case 'summon': {
        tvx = tvz = 0;
        if (this.timer <= 0) {
          // small tactical pack in a loose ring: they flank, only 2 swing at once
          const n = this.summonN;
          for (let k = 0; k < n; k++) {
            const a = (k / n) * Math.PI * 2 + this.time;
            const ring = 5 + (k % 2) * 2.5;
            const sx = this.pos.x + Math.cos(a) * ring;
            const sz = this.pos.z + Math.sin(a) * ring;
            const rr = Math.hypot(sx, sz);
            const lim = ARENA_RADIUS - 3;
            swarm.spawn(EnemyType.Swarmer, rr > lim ? (sx * lim) / rr : sx, rr > lim ? (sz * lim) / rr : sz, this.resist);
          }
          this.fx.ring(this.pos.x, this.pos.z, 0xff40a0, 6, 0.6);
          this.state = 'idle';
          this.cd = 0.8;
        }
        break;
      }
      case 'stagger': {
        tvx = tvz = 0;
        faceTarget = false;
        if (this.timer <= 0) {
          this.posture = this.maxPosture * 0.5;
          if (this.hp <= 0) this.hp = this.maxHp * 0.2;
          this.state = 'idle';
          this.cd = 0.6;
        }
        break;
      }
      case 'phasebreak': {
        tvx = tvz = 0;
        if (this.timer <= 0) {
          this.auraT = 0; // Chromatic Shield tunes itself immediately
          if (this.def.hasSummon) this.beginSummon(9, host);
          else {
            this.state = 'idle';
            this.cd = 1;
          }
        }
        break;
      }
      case 'dying': {
        tvx = tvz = 0;
        faceTarget = false;
        if (Math.random() < dt * 12) {
          const s = def.radius * 1.6;
          this.fx.burst(this.pos.x + (Math.random() - 0.5) * s, 0.5 + Math.random() * def.centerY, this.pos.z + (Math.random() - 0.5) * s, 12, Math.random() < 0.5 ? 0xff2040 : 0xffd34d, 9, 0.6, 0.14, 0.5, 1.6);
        }
        if (this.timer <= 0) {
          this.state = 'dead';
          this.group.visible = false;
          this.light.intensity = 0;
          this.shadow.visible = false;
          this.fx.burst(this.pos.x, def.centerY * 0.7, this.pos.z, 120, def.key === 'colossus' ? 0xff2040 : 0xffb347, 22, 1.2, 0.24, 0.5, 1.8);
          this.fx.ring(this.pos.x, this.pos.z, 0xffd34d, 20, 1.2);
          host.shake(def.key === 'colossus' ? 1.2 : 0.6);
          this.audio.deathblow();
          this.reticle.visible = this.glyph.visible = this.line.visible = false;
          return;
        }
        break;
      }
      default:
        break;
    }

    // shrinking gold parry cue on the blade 0.45 s before each combo blow lands
    let tti = Infinity;
    if (this.state === 'combo_windup') tti = this.timer + 0.07;
    else if (this.state === 'combo_strike' && !this.resolved) tti = this.timer - 0.13;
    if (tti <= 0.5) {
      this.wristR.getWorldPosition(this.cueP);
      const heavy = this.comboIdx === this.comboLen - 1;
      this.fx.cue(this.cueP.x, this.cueP.y, this.cueP.z, tti, (def.key === 'colossus' ? 2.0 : 1.2) * (heavy ? 1.25 : 1));
    }

    if (this.postureIdle > 2 && this.state !== 'stagger' && this.posture > 0) {
      // the Vanguard steadies itself fast: its posture must be broken with sustained pressure
      this.posture = Math.max(0, this.posture - dt * (def.key === 'colossus' ? 20 : 22) * (0.3 + 0.7 * (this.hp / this.maxHp)));
    }

    if (direct) {
      this.vx = tvx;
      this.vz = tvz;
    } else {
      const k = 1 - Math.exp(-dt * 5);
      this.vx += (tvx - this.vx) * k;
      this.vz += (tvz - this.vz) * k;
    }
    this.pos.x += this.vx * dt;
    this.pos.z += this.vz * dt;
    const r = Math.hypot(this.pos.x, this.pos.z);
    const maxR = ARENA_RADIUS - R - 0.5;
    if (r > maxR) {
      this.pos.x *= maxR / r;
      this.pos.z *= maxR / r;
    }
    const pd = Math.hypot(player.pos.x - this.pos.x, player.pos.z - this.pos.z);
    if (pd < R + 0.6 && pd > 1e-4 && this.y < 1.5) {
      const push = R + 0.6 - pd;
      player.pos.x += ((player.pos.x - this.pos.x) / pd) * push;
      player.pos.z += ((player.pos.z - this.pos.z) / pd) * push;
    }
    if (faceTarget) this.yaw += angleDiff(this.yaw, Math.atan2(ux, uz)) * Math.min(1, dt * (def.key === 'vanguard' ? 9 : 6));

    this.render(camera);
  }

  private setResist(next: number, host: CombatHost, chroma = false): void {
    this.resist = next;
    if (next >= 0) {
      this.fx.burst(this.pos.x, this.def.centerY, this.pos.z, chroma ? 40 : 24, STANCE_COLORS[next], 8, 0.6, 0.12, 0.5, 1.4);
      if (chroma) {
        this.fx.ring(this.pos.x, this.pos.z, STANCE_COLORS[next], 7, 0.6);
        host.floatText(this.pos.x, this.def.topY + 0.6, this.pos.z, `${this.phase >= 3 ? 'MIRROR' : 'CHROMATIC'} SHIELD: ${STANCES[next].short} — SWAP STANCE!`, '#ffffff', 18);
        this.audio.chroma();
      } else {
        host.floatText(this.pos.x, this.def.topY + 0.6, this.pos.z, `MUTATED: ${STANCES[next].short} RESIST`, '#ffffff', 16);
        this.audio.mutate();
      }
    }
  }

  /** Lightning Step: a brief crouch with a blade glint before the blink. */
  private startBlink(host: CombatHost, label = 'LIGHTNING STEP'): void {
    this.state = 'blink_windup';
    this.timer = 0.36;
    this.audio.glint();
    this.wristR.getWorldPosition(this.cueP);
    this.fx.star(this.cueP.x, this.cueP.y, this.cueP.z, 0xfff0c0);
    host.floatText(this.pos.x, this.def.topY + 0.4, this.pos.z, this.blinkHits > 1 ? `${label} ×${this.blinkHits}` : label, '#ffe7a3', 15);
  }

  /** Vanish and reappear behind or beside the player, then a single crisp deflectable slash. */
  private doBlink(player: Player, host: CombatHost): void {
    const R = this.def.radius;
    this.fx.burst(this.pos.x, this.def.centerY, this.pos.z, 26, 0xffb347, 10, 0.4, 0.1, 0.5, 1.5);
    this.audio.blink();
    // behind = opposite of where the player faces; beside = 90° off it
    const r = Math.random();
    const off = r < 0.5 ? Math.PI : r < 0.75 ? Math.PI / 2 : -Math.PI / 2;
    const a = player.yaw + off;
    const d = R + 1.9;
    let nx = player.pos.x + Math.sin(a) * d;
    let nz = player.pos.z + Math.cos(a) * d;
    const rr = Math.hypot(nx, nz);
    const lim = ARENA_RADIUS - R - 0.8;
    if (rr > lim) {
      // wall behind the player: blink to the inner side instead
      nx = player.pos.x - Math.sin(a) * d;
      nz = player.pos.z - Math.cos(a) * d;
    }
    this.pos.x = nx;
    this.pos.z = nz;
    this.vx = this.vz = 0;
    this.yaw = Math.atan2(player.pos.x - nx, player.pos.z - nz);
    this.fx.burst(nx, this.def.centerY, nz, 26, 0xfff0c0, 10, 0.4, 0.1, 0.5, 1.5);
    this.fx.ring(nx, nz, 0xffd890, 3, 0.25);
    host.shake(0.2);
    // deflectable slash(es) with a crisp gold telegraph (Twin-Fang / Phantom Step: two in a row)
    this.comboLen = Math.max(1, this.blinkHits);
    this.comboLeft = this.comboLen - 1;
    this.comboIdx = 0;
    this.comboVariant = 'std';
    this.blinkSlash = true;
    this.state = 'combo_windup';
    this.timer = 0.44;
    this.blinkHits = 1;
    this.audio.windup();
  }

  /** Spore-Kunai Volley: 3 sequential glowing needles — deflect each straight back into its posture. */
  private startKunai(host: CombatHost): void {
    this.state = 'kunai';
    this.kunaiLeft = 3;
    this.timer = 0.5;
    this.audio.glint();
    host.floatText(this.pos.x, this.def.topY + 0.4, this.pos.z, 'SPORE-KUNAI — DEFLECT THEM BACK!', '#ffd34d', 16);
  }

  /** Leaping Shockwave Slam (Colossus Phase 2): perilous — jump the ring or dash out, then punish. */
  private startLeap(player: Player, host: CombatHost): void {
    this.state = 'leap_windup';
    this.timer = 0.62;
    this.leapTx = player.pos.x;
    this.leapTz = player.pos.z;
    this.audio.perilous();
    host.floatText(this.pos.x, this.def.topY + 0.6, this.pos.z, '☣ LEAPING SLAM — JUMP OR DASH OUT!', '#ff2a4a', 18);
    this.sweepRing.visible = true;
  }

  private beginSummon(n: number, host?: CombatHost): void {
    this.state = 'summon';
    this.timer = 1.0;
    this.summonN = n;
    this.summonCd = 20;
    this.audio.bossRoar();
    if (host) host.floatText(this.pos.x, this.def.topY + 0.8, this.pos.z, 'PATHOGEN PACK SUMMONED', '#ff40a0', 16);
  }

  private windups(): readonly number[] {
    if (this.phase >= 3) return this.def.combo3 ?? this.def.combo2;
    return this.phase === 2 ? this.def.combo2 : this.def.combo1;
  }

  private startCombo(variant: 'std' | 'sweepEnd' | 'thrustEnd' | 'hold' = 'std'): void {
    const w = this.windups();
    this.comboVariant = variant;
    this.comboLen = w.length;
    this.comboLeft = w.length - 1;
    this.comboIdx = 0;
    this.blinkSlash = false;
    this.state = 'combo_windup';
    this.timer = w[0] * this.rhythmJitter();
    this.audio.windup();
  }

  /**
   * Per-boss, per-phase move tables. Weighted random pick among moves that fit the current range,
   * skipping any still on cooldown, and heavily discounting a repeat of the last move — so no single
   * move (looking at you, Leaping Slam) can be spammed, and every fight has a different texture.
   */
  private moves(): MoveSpec[] {
    if (this.def.key === 'vanguard') {
      const p2 = this.phase >= 2;
      // adaptation multipliers: it leans into whatever beats your current habits
      const rhythm = this.readDeflect >= 3; // you deflect its strings cleanly → mix-ups & held beats
      const dasher = this.readDash >= 3; // you dash a lot → delayed + wide attacks that outlast i-frames
      const aggro = this.readAggro >= 3; // you swing a lot → counter stance
      const ranged = this.farT >= 3; // you keep away → blinks & kunai fans
      return [
        { id: 'combo', w: (p2 ? 3.2 : 3) * (rhythm ? 0.6 : 1), range: 'close', cd: 0 },
        { id: 'comboHold', w: (rhythm || dasher ? 2.2 : 0.5) * (p2 ? 1.2 : 1), range: 'close', cd: 3 },
        { id: 'comboThrust', w: (p2 ? 1.2 : 0.6) * (rhythm ? 2.2 : 1), range: 'close', cd: 4 },
        { id: 'blink', w: (p2 ? 2.6 : 2.2) * (ranged ? 1.8 : 1), range: 'any', cd: p2 ? 2.5 : 3.5 },
        { id: 'thrust', w: 1.4 * (dasher ? 0.5 : 1), range: 'any', cd: 3 },
        { id: 'kunai', w: (p2 ? 1.6 : 2.2) * (ranged ? 2 : 1), range: 'far', cd: 4 },
        { id: 'counter', w: (p2 ? 1.6 : 1.0) * (aggro ? 2.4 : 1), range: 'close', cd: p2 ? 5 : 8 },
        // Whirling Crescent: a wide perilous low sweep — only learned against dash-spammers
        { id: 'sweep', w: dasher ? 2.2 : 0, range: 'close', cd: 5 },
      ];
    }
    if (this.phase >= 3) {
      return [
        { id: 'combo', w: 2.6, range: 'close', cd: 0 },
        { id: 'phantom', w: 2.4, range: 'any', cd: 3.5 },
        { id: 'bladeRing', w: 1.6, range: 'close', cd: 7 },
        { id: 'fissure', w: 1.5, range: 'any', cd: 6 },
        { id: 'rain', w: 1.2, range: 'any', cd: 8 },
        { id: 'grab', w: 1.0, range: 'close', cd: 7 },
        { id: 'leap', w: 0.8, range: 'far', cd: 10 },
        { id: 'thrust', w: 1.0, range: 'any', cd: 4 },
      ];
    }
    if (this.phase === 2) {
      return [
        { id: 'combo', w: 3, range: 'close', cd: 0 },
        { id: 'comboSweep', w: 1.4, range: 'close', cd: 5 },
        { id: 'leap', w: 1.3, range: 'any', cd: 9 },
        { id: 'fissure', w: 1.8, range: 'any', cd: 6 },
        { id: 'rain', w: 1.3, range: 'any', cd: 9 },
        { id: 'plates', w: 1.0, range: 'any', cd: 10 },
        { id: 'grab', w: 1.0, range: 'close', cd: 8 },
        { id: 'thrust', w: 1.1, range: 'any', cd: 4 },
      ];
    }
    // Phase 1: no longer one predictable string — four combo shapes + plate barrage + grab
    return [
      { id: 'combo', w: 2.2, range: 'close', cd: 0 },
      { id: 'comboHold', w: 1.3, range: 'close', cd: 4 },
      { id: 'comboSweep', w: 1.4, range: 'close', cd: 5 },
      { id: 'comboThrust', w: 1.1, range: 'close', cd: 5 },
      { id: 'sweep', w: 1.0, range: 'close', cd: 5 },
      { id: 'grab', w: 1.2, range: 'close', cd: 8 },
      { id: 'plates', w: 1.6, range: 'any', cd: 9 },
      { id: 'thrust', w: 1.4, range: 'any', cd: 4 },
    ];
  }

  private chooseMove(dist: number, player: Player, host: CombatHost): void {
    const close = dist < this.def.radius + 4.3;
    let total = 0;
    const pool: [MoveSpec, number][] = [];
    for (const m of this.moves()) {
      if (m.w <= 0) continue;
      if (m.range === 'close' && !close) continue;
      if (m.range === 'far' && close) continue;
      if ((this.moveCd.get(m.id) ?? 0) > 0) continue;
      if (m.id === 'plates' && this.plateGone.every((g) => g)) continue;
      const w = m.w * (m.id === this.lastMove ? 0.2 : 1);
      total += w;
      pool.push([m, w]);
    }
    if (!pool.length) {
      this.cd = 0.3; // nothing fits from here: keep closing in
      return;
    }
    let r = Math.random() * total;
    let pick = pool[0][0];
    for (const [m, w] of pool) {
      r -= w;
      if (r <= 0) {
        pick = m;
        break;
      }
    }
    this.lastMove = pick.id;
    this.moveCd.set(pick.id, pick.cd);
    if (this.def.hasBlink) {
      // announce each adaptation the first time it shows up
      if ((pick.id === 'comboHold' || pick.id === 'comboThrust') && this.readDeflect >= 3) this.adapt('rhythm', 'ADAPTS: IT READS YOUR DEFLECT RHYTHM', host);
      if (pick.id === 'counter' && this.readAggro >= 3) this.adapt('aggro', 'ADAPTS: IT WAITS FOR YOUR SWING', host);
      if (pick.id === 'sweep') this.adapt('dash', "ADAPTS: WHIRLING CRESCENT — DASHING WON'T SAVE YOU", host);
      this.kunaiFan = pick.id === 'kunai' && this.farT >= 3;
      if (this.kunaiFan) this.adapt('range', "ADAPTS: SHADOW-KUNAI FAN — YOU CAN'T HIDE AT RANGE", host);
    }
    switch (pick.id) {
      case 'combo':
        this.startCombo();
        break;
      case 'comboHold':
        this.startCombo('hold');
        break;
      case 'comboSweep':
        this.startCombo('sweepEnd');
        break;
      case 'comboThrust':
        this.startCombo('thrustEnd');
        break;
      case 'thrust':
        this.startPerilous('thrust_windup', host);
        break;
      case 'sweep':
        if (this.def.hasBlink) this.startPerilous('sweep_windup', host, 0.62, '☣ WHIRLING CRESCENT — JUMP!');
        else this.startPerilous('sweep_windup', host);
        break;
      case 'leap':
        this.startLeap(player, host);
        break;
      case 'blink':
        this.blinkHits = this.phase >= 2 ? 2 : 1;
        this.startBlink(host);
        break;
      case 'phantom':
        this.blinkHits = 2;
        this.startBlink(host, 'PHANTOM STEP');
        break;
      case 'kunai':
        this.startKunai(host);
        break;
      case 'plates':
        this.state = 'plates';
        this.platesLeft = 4;
        this.timer = 0.55;
        this.audio.glint();
        host.floatText(this.pos.x, this.def.topY + 0.6, this.pos.z, 'PLATE BARRAGE — DEFLECT THEM BACK!', '#ffd34d', 17);
        break;
      case 'grab':
        this.state = 'grab_windup';
        this.timer = 0.65;
        this.audio.perilous();
        host.floatText(this.pos.x, this.def.topY + 0.6, this.pos.z, '☣ CRUSHING GRAB — JUMP OR DASH!', '#ff2a4a', 18);
        break;
      case 'fissure':
        this.castFissure(player, host);
        break;
      case 'rain':
        this.castRain(player, host);
        break;
      case 'counter':
        this.state = 'counter';
        this.timer = 1.25;
        this.audio.counterStance();
        host.floatText(this.pos.x, this.def.topY + 0.4, this.pos.z, 'KASUMI COUNTER STANCE — HOLD YOUR BLADE', '#ffffff', 16);
        break;
      case 'bladeRing':
        this.sweepLeft = 1;
        this.startPerilous('sweep_windup', host, 0.6, '☣ BLADE RING — JUMP, THEN JUMP AGAIN!');
        break;
      case 'nova':
        break;
    }
  }

  /** First time an adaptation kicks in, say so (the duel should feel like it's learning you). */
  private adapt(key: string, text: string, host: CombatHost): void {
    if (this.announced.has(key)) return;
    this.announced.add(key);
    host.floatText(this.pos.x, this.def.topY + 1.0, this.pos.z, text, '#ffe7a3', 17);
    this.fx.burst(this.pos.x, this.def.topY, this.pos.z, 14, 0xffe7a3, 4, 0.6, 0.12, 0.6, 1.6, -3);
  }

  /** When it has read your deflect rhythm, wind-ups stop being metronomic (cue rings stay exact). */
  private rhythmJitter(): number {
    if (!this.def.hasBlink || this.readDeflect < 3) return 1;
    return Math.random() < 0.5 ? 0.8 + Math.random() * 0.1 : 1.15 + Math.random() * 0.3;
  }

  /** Plate Barrage: hurl the next intact orbiting plate at the player (as a deflectable bolt). */
  private firePlate(player: Player, swarm: SwarmManager): number {
    const i = this.plateGone.indexOf(false);
    if (i >= 0) this.plates[i].getWorldPosition(this.tmpV);
    else this.tmpV.set(this.pos.x, this.def.centerY, this.pos.z);
    this.fx.burst(this.tmpV.x, this.tmpV.y, this.tmpV.z, 10, 0xffb070, 6, 0.4, 0.12, 0.5, 1.6);
    const lead = 0.22;
    swarm.fireBossKunai(this.tmpV.x, this.tmpV.z, player.pos.x + player.vel.x * lead, player.pos.z + player.vel.z * lead, 15.5);
    return i;
  }

  // ------------------------------------------------------------------ ground hazards

  private spawnHazard(kind: Hazard['kind'], x: number, z: number, delay: number, r: number, dx = 0, dz = 1, len = 1): void {
    const h = this.hazards.find((q) => q.kind === kind && !q.active);
    if (!h) return;
    h.active = true;
    h.boomed = false;
    h.x = x;
    h.z = z;
    h.r = r;
    h.dx = dx;
    h.dz = dz;
    h.len = len;
    h.t = 0;
    h.delay = delay;
    h.mesh.visible = true;
    h.mesh.position.set(x, 0.07, z);
    if (kind === 'line') {
      h.mesh.rotation.set(0, Math.atan2(dx, dz), 0);
      h.mesh.scale.set(r * 2, 1, len);
    } else {
      h.mesh.rotation.set(0, 0, 0);
      h.mesh.scale.setScalar(r);
    }
  }

  /** Telegraph (pulsing, brightening) → erupt (FX + hit check) → fade. */
  private updateHazards(dt: number, player: Player, host: CombatHost): void {
    for (const h of this.hazards) {
      if (!h.active) continue;
      h.t += dt;
      if (!h.boomed) {
        const k = Math.min(1, h.t / h.delay);
        h.mat.opacity = 0.12 + 0.4 * k + 0.15 * Math.sin(h.t * (14 + k * 26));
        h.mat.color.setRGB(1.4, 0.05 + k * 0.25, 0.12);
        if (h.kind === 'circle') h.mesh.scale.setScalar(h.r * (0.35 + 0.65 * k));
        if (h.t >= h.delay) {
          h.boomed = true;
          h.t = 0;
          this.audio.hazardBoom();
          let hit = false;
          const px = player.pos.x;
          const pz = player.pos.z;
          if (h.kind === 'circle') {
            this.fx.pillar(h.x, h.z, 0xff3050, 0.5);
            this.fx.burst(h.x, 0.4, h.z, 14, 0xff6070, 9, 0.5, 0.14, 0.9, 1.6);
            hit = Math.hypot(px - h.x, pz - h.z) < h.r + 0.35;
          } else {
            // spikes erupt along the fissure
            for (let s = 1; s <= 6; s++) {
              const d = (s / 6) * h.len;
              this.fx.burst(h.x + h.dx * d, 0.3, h.z + h.dz * d, 5, 0xff3050, 7, 0.45, 0.14, 0.95, 1.6);
            }
            const rx = px - h.x;
            const rz = pz - h.z;
            const along = rx * h.dx + rz * h.dz;
            const perp = Math.abs(rx * h.dz - rz * h.dx);
            hit = along > -0.5 && along < h.len + 0.5 && perp < h.r + 0.35;
          }
          host.shake(0.18);
          if (hit) host.incoming('sweep', h.x, h.z, 18, 24);
        }
      } else {
        h.mat.opacity = Math.max(0, 0.9 * (1 - h.t / 0.3));
        h.mat.color.setRGB(2, 0.6, 0.4);
        if (h.t >= 0.3) {
          h.active = false;
          h.mesh.visible = false;
        }
      }
    }
  }

  /** Crimson Fissures: three cracks race out along the floor toward (and either side of) the player. */
  private castFissure(player: Player, host: CombatHost): void {
    this.state = 'cast';
    this.castKind = 'fissure';
    this.timer = 0.55;
    const base = Math.atan2(player.pos.x - this.pos.x, player.pos.z - this.pos.z);
    const offs = this.phase >= 3 ? [-0.55, -0.18, 0.18, 0.55] : [-0.42, 0, 0.42];
    offs.forEach((o, i) => {
      const a = base + o;
      this.spawnHazard('line', this.pos.x + Math.sin(a) * this.def.radius, this.pos.z + Math.cos(a) * this.def.radius, 0.75 + i * 0.12, 0.8, Math.sin(a), Math.cos(a), 24);
    });
    this.audio.hazardWarn();
    this.audio.slam();
    host.shake(0.4);
    host.floatText(this.pos.x, this.def.topY + 0.6, this.pos.z, 'CRIMSON FISSURES — SIDESTEP!', '#ff6070', 17);
  }

  /** Spore Rain: crimson discs mark the floor (one right on you, the rest around), then erupt. */
  private castRain(player: Player, host: CombatHost): void {
    this.state = 'cast';
    this.castKind = 'rain';
    this.timer = 0.6;
    const n = this.phase >= 3 ? 6 : 5;
    this.spawnHazard('circle', player.pos.x + player.vel.x * 0.4, player.pos.z + player.vel.z * 0.4, 1.0, 2.3);
    for (let k = 1; k < n; k++) {
      const a = Math.random() * Math.PI * 2;
      const d = 3 + Math.random() * 6;
      let x = player.pos.x + Math.cos(a) * d;
      let z = player.pos.z + Math.sin(a) * d;
      const rr = Math.hypot(x, z);
      const lim = ARENA_RADIUS - 2.5;
      if (rr > lim) {
        x *= lim / rr;
        z *= lim / rr;
      }
      this.spawnHazard('circle', x, z, 1.0 + k * 0.14, 2.1);
    }
    this.audio.hazardWarn();
    host.floatText(this.pos.x, this.def.topY + 0.6, this.pos.z, 'SPORE RAIN — GET OUT OF THE RED!', '#ff6070', 17);
  }

  /** Apotheosis Nova: a cyan sanctuary appears somewhere in the arena; be inside it when the charge ends. */
  private startNova(player: Player, host: CombatHost): void {
    this.novaDone = true;
    this.novaPulse = 0;
    this.state = 'nova';
    this.timer = NOVA_TIME;
    // sanctuary 8–12 u from the PLAYER (always reachable in the 3.4 s charge: a sprint covers ~33 u),
    // pointed away from the boss and kept inside the arena
    const d = 8 + Math.random() * 4;
    const lim = ARENA_RADIUS - SAFE_R - 1;
    let a = Math.atan2(player.pos.z - this.pos.z, player.pos.x - this.pos.x) + (Math.random() - 0.5) * 1.6;
    let sx = player.pos.x + Math.cos(a) * d;
    let sz = player.pos.z + Math.sin(a) * d;
    if (Math.hypot(sx, sz) > lim) {
      // "away from the boss" points out of the arena (you're near the wall): aim inward instead
      a = Math.atan2(-player.pos.z, -player.pos.x) + (Math.random() - 0.5) * 1.2;
      sx = player.pos.x + Math.cos(a) * d;
      sz = player.pos.z + Math.sin(a) * d;
    }
    const rr = Math.hypot(sx, sz);
    if (rr > lim) {
      sx *= lim / rr;
      sz *= lim / rr;
    }
    this.safe.set(sx, sz);
    this.safeMesh.position.set(this.safe.x, 0.09, this.safe.y);
    this.safeMesh.scale.setScalar(SAFE_R);
    this.safeMesh.visible = true;
    this.audio.resurrect();
    host.floatText(this.pos.x, this.def.topY + 1.6, this.pos.z, '☣ APOTHEOSIS NOVA — GET INTO THE CYAN SANCTUARY (TWO PULSES)', '#e0b0ff', 20);
    host.shake(0.5);
  }

  /** Two pulses 0.4 s apart: one dash's 0.2 s of i-frames can't cover both — the sanctuary is the answer. */
  private detonateNova(player: Player, host: CombatHost): void {
    this.fx.wall(this.pos.x, this.pos.z, 0xd080ff, 30, 0.9, 3);
    this.fx.wall(this.pos.x, this.pos.z, 0xffffff, 24, 0.6, 1.5);
    this.fx.burst(this.pos.x, 3, this.pos.z, 120, 0xd080ff, 22, 1.0, 0.22, 0.3, 2);
    host.shake(1.4);
    host.impact(0.1);
    this.audio.severance();
    const safe = Math.hypot(player.pos.x - this.safe.x, player.pos.z - this.safe.y) < SAFE_R;
    if (safe) host.floatText(player.pos.x, 2.8, player.pos.z, 'SANCTUARY', '#7ff8ff', 22);
    else host.incoming('nova', this.pos.x, this.pos.z, 24, 30);
    this.novaPulse++;
    if (this.novaPulse < 2) {
      this.timer = 0.4; // the second pulse
      return;
    }
    this.safeMesh.visible = false;
    // the Nova spends it: grounded, exhausted, wide open
    this.y = 0;
    this.toRecover(2.6);
    this.punishT = 2.6;
    this.hopT = 0;
    host.floatText(this.pos.x, this.def.topY, this.pos.z, 'EXHAUSTED — STRIKE NOW!', '#7ff8ff', 20);
  }

  /**
   * Perilous wind-up. Timing is no longer a fixed 0.55 s metronome: ~35% are HELD (0.85 s) so
   * mashing Shift/Space early gets punished. Every variant keeps the full ☣ glyph + sting +
   * red line, and the thrust direction still locks 0.15 s before release, so it is always reactable.
   */
  private startPerilous(s: 'thrust_windup' | 'sweep_windup', host: CombatHost, dur?: number, label?: string): void {
    this.state = s;
    this.perilDur = dur ?? (Math.random() < PERIL_HOLD_CHANCE ? PERIL_HOLD : PERIL_BASE);
    this.timer = this.perilDur;
    this.audio.perilous();
    const held = this.perilDur >= PERIL_HOLD ? ' (HELD)' : '';
    const text =
      label ?? (s === 'thrust_windup' ? (this.def.hasBlink ? '☣ PIERCING THRUST — MIKIRI!' : '☣ PERILOUS THRUST — MIKIRI!') : '☣ PERILOUS SWEEP — JUMP!');
    host.floatText(this.pos.x, this.def.topY + 0.6, this.pos.z, text + held, '#ff2a4a', 18);
    if (s === 'sweep_windup') {
      this.sweepRing.visible = true;
      this.sweepR = 0;
    }
  }

  private toRecover(t: number): void {
    this.blinkSlash = false;
    this.buried = false;
    this.state = 'recover';
    this.timer = t;
    this.cd = (this.phase >= 3 ? 0.45 : this.phase === 2 ? 0.6 : this.def.key === 'vanguard' ? 0.65 : 0.75) + Math.random() * 0.7;
    // short recoveries sometimes end in a backstep hop (never after being deflected, and never
    // out of a long punish window like the buried greatsword or a Mikiri pin)
    this.hopT = 0;
    const hopChance = this.def.key === 'vanguard' ? 0.45 : 0.25;
    if (t <= 0.75 && this.flash < 0.5 && Math.random() < hopChance) {
      this.hopT = 0.3;
      this.hopSpeed = this.def.key === 'vanguard' ? 14 : 7;
    }
  }

  private react(o: Outcome, host: CombatHost, finalHit: boolean): void {
    if (o === 'deflect') {
      this.readDeflect += 1;
      // phase-2 flurry: each deflect in the accelerating chain hits harder
      const blink = this.blinkSlash;
      this.addPosture(blink ? this.maxPosture * 0.3 : finalHit ? 42 : 28 + (this.phase === 2 ? this.comboIdx * 4 : 0), host);
      this.flash = 1;
      if (blink) host.floatText(this.pos.x, this.def.topY, this.pos.z, 'CLANG! STEP READ', '#ffd34d', 20);
      if (this.checkBreak(host)) return;
      if (finalHit) {
        this.toRecover(0.5);
        this.punishT = 0.7; // deflected the finisher: rocked back, open
        this.vx = -this.ldx * 7;
        this.vz = -this.ldz * 7;
      }
    } else if (o === 'guard') {
      this.addPosture(4, host);
    } else if (o === 'mikiri') {
      this.addPosture(this.maxPosture * 0.35, host);
      this.vx = this.vz = 0;
      const pin = this.def.hasBlink;
      host.floatText(this.pos.x, this.def.topY, this.pos.z, pin ? 'MIKIRI — PINNED!' : 'MIKIRI COUNTER', '#7ff8ff', 24);
      // the Vanguard's piercing thrust gets its blade pinned underfoot: a longer opening
      if (!this.checkBreak(host)) {
        this.toRecover(pin ? 1.9 : 1.4);
        this.punishT = pin ? 1.9 : 1.4; // the Mikiri opening is guaranteed: no parries, no blocks
      }
    }
  }

  // ------------------------------------------------------------------ visuals

  /** Weighted poses: coiled shoulder-twist wind-ups, snapping strikes, braced recoils. */
  private animateRig(dt: number, t: number): void {
    const damp = (cur: number, target: number, rate: number) => cur + (target - cur) * (1 - Math.exp(-rate * dt));
    const base = this.def.hipBase;
    const speed = Math.hypot(this.vx, this.vz);
    const walking = speed > 0.4 && (this.state === 'idle' || this.state === 'recover');
    this.stride += dt * (walking ? 1.3 + speed * 0.55 : 0);
    const s = Math.sin(this.stride);
    // a footfall every half stride: the Colossus' weight lands (shake + dust handled in update)
    const sg = s >= 0 ? 1 : -1;
    if (walking && this.def.key === 'colossus' && this.phase < 3 && sg !== this.stepSign) {
      this.pendingStep = true;
      this.audio.bossStep(Math.min(1, speed / 3));
    }
    this.stepSign = sg;

    let hip = walking ? 0.96 + Math.abs(s) * 0.02 : 0.97 + Math.sin(t * 1.6) * 0.008; // knees softly bent
    let lean = 0.14;
    let twist = walking ? s * 0.08 : 0;
    let ax = -0.35;
    let ay = 0.2;
    let az = 0;
    let el = -0.75;
    let wr = -0.55;
    let lx = walking ? -s * 0.35 : -0.25;
    let lz = -0.12;
    let lel = -0.6;
    let thA = walking ? s * 0.5 : -0.12;
    let kneeBase = 0.22;
    let rate = 9;
    const heavyIdx = this.comboLen - 1;
    const hit = this.comboIdx >= heavyIdx ? 2 : this.comboIdx % 2; // 0 right, 1 left, 2 overhead

    switch (this.state) {
      case 'combo_windup': {
        rate = 14;
        lean = -0.1;
        lx = -0.9;
        hip = 0.93;
        if (hit === 0) {
          ax = -1.55;
          ay = 1.5;
          el = -0.35;
          wr = -0.12;
          twist = 0.6;
        } else if (hit === 1) {
          ax = -1.6;
          ay = -1.4;
          el = -0.5;
          wr = -0.12;
          twist = -0.6;
        } else {
          ax = -3.0;
          ay = 0.05;
          el = -0.3;
          wr = -0.15;
          lean = -0.3;
          hip = 1.03;
          lx = -2.6;
        }
        break;
      }
      case 'combo_strike': {
        rate = 48;
        lean = 0.38;
        hip = 0.9;
        thA = 0.45;
        if (hit === 0) {
          ax = -1.45;
          ay = -1.4;
          el = -0.1;
          wr = 0;
          twist = -0.55;
        } else if (hit === 1) {
          ax = -1.45;
          ay = 1.35;
          el = -0.1;
          wr = 0;
          twist = 0.55;
        } else {
          ax = -0.35;
          ay = 0;
          el = -0.05;
          wr = -0.1;
          lean = 0.62;
          hip = 0.82;
        }
        break;
      }
      case 'thrust_windup':
        rate = 14;
        ax = -1.3;
        ay = 1.0;
        el = -1.7;
        wr = -0.2;
        twist = 0.6;
        lean = -0.05;
        lx = -1.4;
        hip = 0.9;
        break;
      case 'thrust':
        rate = 40;
        ax = -1.57;
        ay = -0.05;
        el = 0;
        wr = 0;
        lean = 0.5;
        twist = -0.25;
        thA = 0.7;
        hip = 0.86;
        break;
      case 'sweep_windup':
        rate = 14;
        hip = 0.74;
        ax = -1.4;
        ay = 1.8;
        el = -0.2;
        wr = 0;
        twist = 0.75;
        lean = 0.3;
        thA = -0.5;
        break;
      case 'sweep':
        rate = 30;
        hip = 0.77;
        ax = -1.5;
        ay = 0;
        el = 0;
        wr = 0;
        twist = (1 - Math.max(0, this.timer) / 0.5) * -Math.PI * 2;
        break;
      case 'blink_windup':
        // low crouch, blade drawn back at the hip, glint on the edge
        rate = 16;
        hip = 0.72;
        lean = 0.45;
        ax = -0.5;
        ay = 1.1;
        el = -0.4;
        wr = -0.2;
        twist = 0.5;
        lx = -0.6;
        thA = -0.35;
        kneeBase = 0.95;
        break;
      case 'kunai': {
        // off-hand flick throws on each needle
        rate = 22;
        const flick = this.timer < 0.12 ? 1 : 0;
        lx = flick ? -1.55 : -2.3;
        lz = flick ? 0.1 : -0.5;
        lel = flick ? 0 : -1.3;
        twist = flick ? -0.35 : 0.3;
        lean = 0.1;
        ax = -0.3;
        ay = 0.6;
        break;
      }
      case 'leap_windup':
        rate = 12;
        hip = 0.7;
        ax = -2.9;
        ay = 0.1;
        el = -0.3;
        wr = -0.2;
        lx = -2.6;
        lean = -0.15;
        thA = -0.4;
        kneeBase = 1.05;
        break;
      case 'leap':
        rate = 14;
        ax = -3.05;
        el = -0.2;
        lx = -2.9;
        lean = -0.3;
        thA = -0.7;
        kneeBase = 1.25;
        break;
      case 'leap_land':
        // greatsword buried in the floor
        rate = 30;
        hip = 0.74;
        ax = -0.25;
        ay = 0;
        el = -0.05;
        wr = -0.15;
        lean = 0.7;
        lx = -0.4;
        thA = 0.5;
        kneeBase = 0.8;
        break;
      case 'plates':
        // conducting the barrage: off-hand thrown forward on every release
        rate = 18;
        lx = this.timer < 0.12 ? -1.6 : -2.6;
        lz = this.timer < 0.12 ? 0 : -0.6;
        lel = this.timer < 0.12 ? 0 : -0.9;
        ax = -0.5;
        ay = 0.8;
        twist = this.timer < 0.12 ? -0.3 : 0.25;
        break;
      case 'grab_windup':
        // arms flung wide, crouched to lunge
        rate = 12;
        hip = 0.82;
        lean = 0.35;
        ax = -1.3;
        az = 1.3;
        lx = -1.3;
        lz = -1.3;
        el = lel = -0.3;
        thA = -0.3;
        kneeBase = 0.7;
        break;
      case 'grab':
        rate = 30;
        hip = 0.86;
        lean = 0.7;
        ax = -1.55;
        az = 0.35;
        lx = -1.55;
        lz = -0.35;
        el = lel = -0.1;
        thA = 0.7;
        break;
      case 'cast':
        // greatsword driven into the floor
        rate = 22;
        hip = 0.74;
        ax = -0.25;
        el = -0.05;
        wr = -0.15;
        lean = 0.7;
        lx = -0.6;
        thA = 0.5;
        kneeBase = 0.8;
        break;
      case 'counter':
        // Kasumi: low, blade sheathed at the hip, utterly still
        rate = 10;
        hip = 0.74;
        lean = 0.3;
        ax = 0.1;
        ay = -0.5;
        el = -1.3;
        wr = 0.4;
        lx = -0.7;
        lz = -0.3;
        lel = -1.2;
        twist = -0.35;
        thA = -0.4;
        kneeBase = 0.95;
        break;
      case 'nova':
        rate = 6;
        ax = -2.6;
        az = 1.2;
        lx = -2.6;
        lz = -1.2;
        el = lel = 0;
        lean = -0.45;
        break;
      case 'resurrect':
        if (RESURRECT_TIME - this.timer < 1.4) {
          rate = 3;
          hip = 0.42;
          lean = 1.05;
          ax = 0.4;
          lx = 0.4;
          thA = -1.3;
          kneeBase = 1.1;
        } else {
          rate = 5;
          ax = -2.8;
          az = 1.0;
          lx = -2.8;
          lz = -1.0;
          lean = -0.5;
        }
        break;
      case 'summon':
        rate = 10;
        ax = -2.9;
        az = 0.4;
        lx = -2.9;
        lz = -0.4;
        el = lel = 0;
        lean = -0.3;
        break;
      case 'recover':
        if (this.buried) {
          // still wrenching the greatsword out of the floor after a Leaping Slam
          rate = 10;
          hip = 0.76;
          ax = -0.3;
          el = -0.05;
          wr = -0.15;
          lean = 0.62;
          lx = -0.5;
          thA = 0.45;
          kneeBase = 0.8;
        } else if (this.flash > 0.3) {
          // deflected: clean recoil
          lean = -0.35;
          ax = -2.2;
          ay = 0.9;
          rate = 20;
        }
        break;
      case 'stagger':
        rate = 6;
        hip = 0.6;
        lean = 0.75;
        ax = 0.25;
        el = -0.2;
        wr = -0.3;
        lx = 0.25;
        thA = -1.1;
        kneeBase = 1.0;
        break;
      case 'phasebreak':
        rate = 8;
        ax = -1.2;
        az = 1.1;
        lx = -1.2;
        lz = -1.1;
        lean = -0.4;
        break;
      case 'dying':
        rate = 2;
        hip = 0.38;
        lean = 1.1;
        ax = 0.4;
        lx = 0.4;
        thA = -1.3;
        kneeBase = 1.1;
        break;
      case 'intro':
        if (this.def.key === 'vanguard') {
          ax = -2.4;
          lx = -2.2;
          thA = -0.9;
          kneeBase = 1.4;
        }
        break;
      default:
        break;
    }

    this.hips.position.y = damp(this.hips.position.y, base * hip, 7);
    this.torso.rotation.x = damp(this.torso.rotation.x, lean, rate * 0.6);
    this.torso.rotation.y = this.state === 'sweep' ? twist : damp(this.torso.rotation.y, twist, rate * 0.6);
    this.hips.rotation.y = damp(this.hips.rotation.y, this.state === 'sweep' ? 0 : twist * 0.35, rate * 0.5);
    // poses are authored "toward the character's right = +"; right is local -X, so mirror y/z
    this.armR.rotation.set(damp(this.armR.rotation.x, ax, rate), damp(this.armR.rotation.y, -ay, rate), damp(this.armR.rotation.z, -az, rate), 'YXZ');
    this.elbowR.rotation.x = damp(this.elbowR.rotation.x, el, rate);
    this.wristR.rotation.x = damp(this.wristR.rotation.x, wr, rate);
    this.armL.rotation.set(damp(this.armL.rotation.x, lx, rate * 0.7), 0, damp(this.armL.rotation.z, -lz, rate * 0.7), 'YXZ');
    this.elbowL.rotation.x = damp(this.elbowL.rotation.x, lel, rate * 0.7);
    const stag = this.state === 'stagger' || this.state === 'dying';
    this.thighs[0].rotation.x = damp(this.thighs[0].rotation.x, stag ? thA : -thA, 8);
    this.thighs[1].rotation.x = damp(this.thighs[1].rotation.x, thA, 8);
    const kneel = stag || this.state === 'sweep_windup' || this.state === 'sweep';
    this.knees[0].rotation.x = damp(this.knees[0].rotation.x, kneel ? 1.0 : kneeBase + (walking ? Math.max(0, -s) * 0.7 : 0), 9);
    this.knees[1].rotation.x = damp(this.knees[1].rotation.x, kneel ? 1.0 : kneeBase + (walking ? Math.max(0, s) * 0.7 : 0), 9);
    this.head.rotation.x = damp(this.head.rotation.x, this.state === 'phasebreak' || this.state === 'summon' ? -0.5 : 0.05, 6);
  }

  private render(camera: THREE.Camera): void {
    const t = this.time;
    const dt = this.lastDt;
    const def = this.def;
    this.group.position.set(this.pos.x, this.y, this.pos.z);
    this.group.rotation.y = this.yaw;
    const apo = this.phase >= 3;
    this.core.scale.setScalar((apo ? 1.35 : 1) * (1 + Math.sin(t * (this.phase >= 2 ? 5 : 3)) * 0.06));
    this.core.rotation.y += dt * (apo ? 3 : 0.8);
    this.halo.rotation.y += dt * (apo ? 3 : this.phase === 2 ? 1.2 : 0.5);
    this.halo.scale.setScalar(apo ? 1.9 + 0.1 * Math.sin(t * 2) : 1);
    // Apotheosis: the core burns violet-white and the whole titan glows from within
    this.coreMat.emissive.setHex(apo ? 0xe0a0ff : def.key === 'colossus' ? 0xff1e3c : 0xffa040);
    this.light.color.setHex(apo ? 0xc080ff : def.key === 'colossus' ? 0xff2040 : 0xffa040);
    if (this.bladeL) this.bladeL.visible = this.phase >= 2;
    this.animateRig(dt, t);
    this.shadow.position.set(this.pos.x, 0.025, this.pos.z);
    (this.shadow.material as THREE.MeshBasicMaterial).opacity = 0.55 * Math.max(0, 1 - Math.abs(this.y) / 8);

    // telegraph colour on the blade edge + core: gold glint = deflect, red = perilous
    const peril =
      this.state === 'thrust_windup' ||
      this.state === 'sweep_windup' ||
      this.state === 'thrust' ||
      this.state === 'leap_windup' ||
      this.state === 'leap' ||
      this.state === 'grab_windup' ||
      this.state === 'grab' ||
      this.state === 'nova';
    let edge = 1.2;
    this.col.setHex(apo ? 0xc060ff : def.key === 'colossus' ? 0xff1a30 : 0xffb347);
    if (this.state === 'counter') {
      // Kasumi: a cold white line of light along the sheathed edge
      this.col.setRGB(1, 1, 1);
      edge = 2.2 + 0.8 * Math.sin(t * 6);
    } else if (this.state === 'combo_windup' || this.state === 'blink_windup' || (this.state === 'kunai' && this.timer < 0.2) || (this.state === 'plates' && this.timer < 0.2)) {
      this.col.setRGB(1.0, 0.82, 0.4);
      edge = 1.6 + 0.6 * Math.sin(t * 30);
    } else if (peril) {
      this.col.setRGB(1.0, 0.05, 0.1);
      edge = 2.0 + 0.5 * Math.sin(t * 28);
    } else if (this.state === 'stagger') {
      edge = 0.35;
    }
    this.edgeMat.emissive.copy(this.col);
    this.edgeMat.emissiveIntensity = edge;
    this.coreMat.emissiveIntensity = this.state === 'stagger' ? 0.4 : 1.3 + 0.3 * Math.sin(t * 3);
    this.armorMat.emissive.setRGB(this.flash * 0.5, this.flash * 0.5, this.flash * 0.5);

    // plates orbit (shattered plates stay hidden)
    const spin = t * (apo ? 3.2 : this.phase === 2 ? 1.6 : 0.9);
    let pr = def.radius + (apo ? 2.2 : 1.0) + (this.state === 'combo_windup' ? -0.3 : 0) + (this.state === 'stagger' ? 0.8 : 0);
    // Blade Ring: in the Apotheosis the plates ARE the sweep — they fly out at shin height with the ring
    const bladeSweep = apo && (this.state === 'sweep' || this.state === 'sweep_windup');
    if (bladeSweep && this.state === 'sweep') pr = Math.max(pr, this.sweepR);
    this.plateRing.position.y = bladeSweep ? 0.9 : this.state === 'stagger' ? 2.4 : 3.6;
    for (let i = 0; i < this.plates.length; i++) {
      const p = this.plates[i];
      if (this.plateGone[i]) {
        // torn-off plate: flies outward on a spinning arc, then bursts
        if (this.plateFly[i] <= 0) continue;
        this.plateFly[i] -= dt;
        const k = 1 - Math.max(0, this.plateFly[i]) / 0.9;
        const a0 = this.plateAng[i];
        const rr = pr + k * 9;
        p.position.set(Math.cos(a0) * rr, k * 5 - k * k * 7, Math.sin(a0) * rr);
        p.rotation.set(k * 9, -a0 + Math.PI / 2 + k * 6, k * 4);
        if (this.plateFly[i] <= 0) {
          p.visible = false;
          p.getWorldPosition(this.tmpV);
          this.fx.burst(this.tmpV.x, Math.max(0.3, this.tmpV.y), this.tmpV.z, 14, 0xff6070, 8, 0.5, 0.12, 0.4, 1.5);
        }
        continue;
      }
      const a = spin + (i / this.plates.length) * Math.PI * 2;
      p.position.set(Math.cos(a) * pr, Math.sin(t * 2 + i) * 0.5, Math.sin(a) * pr);
      p.rotation.set(0, -a + Math.PI / 2, Math.sin(t + i) * 0.2);
    }
    this.plateMat.emissive.setHex(this.resist >= 0 ? STANCE_COLORS[this.resist] : apo ? 0x8040c0 : 0x000000);
    this.plateMat.emissiveIntensity = apo ? 0.9 : this.phase === 2 ? 0.6 : 0.35;

    // Nova sanctuary: a breathing cyan ring
    if (this.safeMesh.visible) {
      this.safeMat.opacity = 0.55 + 0.35 * Math.sin(t * 8);
      this.safeMesh.rotation.z += dt * 1.5;
    }

    this.aura.visible = this.resist >= 0;
    if (this.resist >= 0) {
      const chroma = def.key === 'colossus' && this.phase >= 2;
      this.auraMat.color.setHex(STANCE_COLORS[this.resist]).multiplyScalar(0.7);
      this.aura.rotation.y = -t * (chroma ? 1.2 : 0.6);
      // Chromatic Shield: last 2 s before re-tuning it flickers through all three stance colours
      if (chroma && this.auraT < 2 && this.targetable) {
        this.auraMat.color.setHex(STANCE_COLORS[Math.floor(t * 9) % 3]).multiplyScalar(0.8);
        this.auraMat.opacity = 0.35 + 0.35 * Math.abs(Math.sin(t * 18));
      } else {
        this.auraMat.opacity = 0.55;
      }
    }
    this.light.intensity = this.group.visible ? (peril ? 26 : apo ? 18 : 10) : 0;
    this.light.position.copy(this.lightOffset).applyMatrix4(this.group.matrixWorld);

    this.reticle.visible = this.state === 'stagger';
    if (this.reticle.visible) {
      this.reticle.position.set(this.pos.x, def.centerY + 0.8, this.pos.z);
      this.reticle.quaternion.copy(camera.quaternion);
      this.reticle.scale.setScalar((this.deathblowCandidate ? 1.5 : 1.15) * (def.radius * 0.6 + 0.4) * (1 + 0.1 * Math.sin(t * 10)));
    }

    const showGlyph = this.state === 'thrust_windup' || this.state === 'sweep_windup' || this.state === 'leap_windup' || this.state === 'grab_windup' || this.state === 'nova';
    this.glyph.visible = showGlyph;
    if (showGlyph) {
      // just above the shoulders so it stays inside the lock-on frame even for the Colossus
      this.glyph.position.set(this.pos.x, Math.min(def.topY + 1.2, def.centerY + 2.2), this.pos.z);
      this.glyph.scale.setScalar(2.2 + 0.25 * Math.sin(t * 22));
    }
    this.line.visible = this.state === 'thrust_windup';
    if (this.line.visible) {
      this.line.position.set(this.pos.x, 0.1, this.pos.z);
      this.line.rotation.y = Math.atan2(this.ldx, this.ldz);
      this.line.scale.set(1, 1, 16);
      this.lineMat.opacity = 0.45 + 0.35 * Math.sin(t * 30);
    }
    if (this.state === 'sweep_windup') {
      this.sweepRing.position.set(this.pos.x, 0.12, this.pos.z);
      const k = 1 - Math.max(0, this.timer) / this.perilDur;
      this.sweepRing.scale.setScalar(SWEEP_RADIUS * (0.15 + 0.1 * k));
      this.sweepMat.opacity = 0.35 + 0.35 * Math.sin(t * 30);
    } else if (this.state === 'sweep') {
      this.sweepRing.position.set(this.pos.x, 0.12, this.pos.z);
      this.sweepRing.scale.setScalar(Math.max(0.5, this.sweepR));
      this.sweepMat.opacity = 0.9;
    } else if (this.state === 'leap_windup' || this.state === 'leap') {
      // landing marker tracks the committed target
      this.sweepRing.visible = true;
      this.sweepRing.position.set(this.leapTx, 0.12, this.leapTz);
      this.sweepRing.scale.setScalar(def.radius + 1.2 + 0.3 * Math.sin(t * 20));
      this.sweepMat.opacity = 0.45 + 0.4 * Math.sin(t * 30);
    } else if (this.state === 'leap_land') {
      this.sweepRing.visible = true;
      this.sweepRing.position.set(this.pos.x, 0.12, this.pos.z);
      this.sweepRing.scale.setScalar(Math.max(0.5, this.shockR));
      this.sweepMat.opacity = 0.9;
    }
  }
}
