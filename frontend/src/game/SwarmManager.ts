import * as THREE from 'three';
import { AI_TICK_HZ, type SwarmObservation, type SwarmProvider } from '../ai/SwarmProvider';
import type { AudioSynth } from './AudioSynth';
import { EliteRig, RigPose, buildEliteGeometry, buildShooterGeometry, buildSwarmerGeometry, type RigPoseId } from './Models';
import type { ParticleFX } from './ParticleFX';
import type { Player, SlashEvent } from './Player';
import { STANCES, type Weapons } from './Weapons';
import {
  ARENA_RADIUS,
  EnemyType,
  STANCE_COLORS,
  angleDiff,
  glowMaterial,
  type CombatHost,
  type DamageTag,
  type EnemyTypeId,
  type Outcome,
} from './types';

export const SWARM_CAP = 192;
const BOLT_CAP = 96;
/** cos(80°): melee pathogens only swing (and only connect) from inside this arc of the player's facing. */
const FAIR_ARC_COS = Math.cos((80 * Math.PI) / 180);
const GLYPH_POOL = 10;
const MAX_THREATS = 32;
const ELITE_RIGS = 4;
/** Visual heights (world units) for HUD-ish overlays per type: [aura center, reticle/glyph anchor]. */
const AURA_Y = [1.0, 1.45, 1.15];
const AURA_S = [1.05, 1.45, 1.05];
const TOP_Y = [2.0, 2.85, 2.1];

// enemy states
const S_SPAWN = 0;
const S_CHASE = 1;
const S_WINDUP = 2;
const S_STRIKE = 3;
const S_RECOVER = 4;
const S_PWINDUP = 5;
const S_THRUST = 6;
const S_STAGGER = 7;

interface TypeDef {
  r: number;
  speed: number;
  hp: number;
  posture: number;
  dmg: number;
  pdmg: number;
  deflectPosture: number;
  reach: number;
  windup: number;
  cdMin: number;
  cdMax: number;
  score: number;
  color: number;
  regen: number;
  staggerT: number;
  lunge: number;
}

const TYPES: TypeDef[] = [
  // Swarmer — fast flanker
  { r: 0.55, speed: 6.6, hp: 34, posture: 44, dmg: 8, pdmg: 14, deflectPosture: 26, reach: 1.9, windup: 0.42, cdMin: 1.3, cdMax: 2.6, score: 100, color: 0xff3d8b, regen: 10, staggerT: 2.2, lunge: 13 },
  // Elite Blade-Pathogen — combos + perilous thrust
  { r: 0.95, speed: 4.4, hp: 190, posture: 120, dmg: 15, pdmg: 24, deflectPosture: 24, reach: 2.7, windup: 0.42, cdMin: 1.0, cdMax: 1.9, score: 500, color: 0xff6a1f, regen: 13, staggerT: 3.0, lunge: 11 },
  // Spore-Shooter — keeps range, fires deflectable bolts
  { r: 0.72, speed: 3.6, hp: 52, posture: 50, dmg: 10, pdmg: 16, deflectPosture: 0, reach: 18, windup: 0.42, cdMin: 2.0, cdMax: 3.2, score: 150, color: 0xa64dff, regen: 10, staggerT: 2.2, lunge: 0 },
];

export interface SlashResult {
  hits: number;
  resisted: number;
  effective: number;
  /** hits that were not reduced by an AMR shield (Bio-Resolve) */
  unresisted: number;
}

/** Floating crimson ☣ glyph texture used by every perilous attack. */
export function createGlyphTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.shadowColor = '#ff0030';
  g.shadowBlur = 22;
  g.fillStyle = '#ff2a4a';
  g.font = 'bold 96px "Segoe UI Symbol", "Noto Sans Symbols", sans-serif';
  g.fillText('☣', 64, 70);
  g.shadowBlur = 0;
  g.fillStyle = '#ffd0d6';
  g.font = 'bold 92px "Segoe UI Symbol", "Noto Sans Symbols", sans-serif';
  g.globalAlpha = 0.35;
  g.fillText('☣', 64, 70);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * All swarm pathogens in SoA typed arrays, rendered with one InstancedMesh per type.
 * Movement intent comes from the SwarmProvider at 20 Hz and is smoothed to 60 FPS here;
 * the attack/telegraph state machine runs locally every frame.
 */
export class SwarmManager {
  provider: SwarmProvider;
  /** Optional hook so reflected bolts can hit the boss. Returns true if consumed. */
  bossBoltHook: ((x: number, z: number) => boolean) | null = null;
  /** Where a deflected boss kunai flies back to (the boss that threw it). */
  bossAimHook: ((out: THREE.Vector3) => boolean) | null = null;
  /** Max swarmers allowed in wind-up/strike at once (mission duels use 2, stress test 3). */
  maxSwarmAttackers = 3;
  private readonly aimV = new THREE.Vector3();
  /** Index the engine highlighted as current deathblow candidate. */
  deathblowCandidate = -1;
  kills = 0;

  private readonly active = new Uint8Array(SWARM_CAP);
  private readonly type = new Uint8Array(SWARM_CAP);
  private readonly id = new Int32Array(SWARM_CAP);
  readonly x = new Float32Array(SWARM_CAP);
  readonly z = new Float32Array(SWARM_CAP);
  private readonly vx = new Float32Array(SWARM_CAP);
  private readonly vz = new Float32Array(SWARM_CAP);
  private readonly hp = new Float32Array(SWARM_CAP);
  private readonly posture = new Float32Array(SWARM_CAP);
  readonly resist = new Int8Array(SWARM_CAP);
  private readonly state = new Uint8Array(SWARM_CAP);
  private readonly timer = new Float32Array(SWARM_CAP);
  private readonly cd = new Float32Array(SWARM_CAP);
  private readonly flash = new Float32Array(SWARM_CAP);
  private readonly postureIdle = new Float32Array(SWARM_CAP);
  private readonly ldx = new Float32Array(SWARM_CAP);
  private readonly ldz = new Float32Array(SWARM_CAP);
  private readonly resolved = new Uint8Array(SWARM_CAP);
  private readonly combo = new Uint8Array(SWARM_CAP);
  private readonly finisher = new Uint8Array(SWARM_CAP);
  private readonly lastSlash = new Int32Array(SWARM_CAP);
  private readonly yaw = new Float32Array(SWARM_CAP);
  private readonly phase = new Float32Array(SWARM_CAP);
  private nextId = 1;
  private aliveCount = 0;
  private readonly typeCount = [0, 0, 0];

  // bolts
  private readonly bx = new Float32Array(BOLT_CAP);
  private readonly bz = new Float32Array(BOLT_CAP);
  private readonly bvx = new Float32Array(BOLT_CAP);
  private readonly bvz = new Float32Array(BOLT_CAP);
  private readonly blife = new Float32Array(BOLT_CAP);
  private readonly bowner = new Uint8Array(BOLT_CAP);
  private readonly bsrc = new Int16Array(BOLT_CAP);
  private readonly bsrcId = new Int32Array(BOLT_CAP);
  private boltCount = 0;

  // AI tick
  private tickAcc = 0;
  private slashFrontT = 0;
  private slashFrontX = 0;
  private slashFrontZ = 0;
  private slashFrontVX = 0;
  private slashFrontVZ = 0;
  private readonly obs: SwarmObservation = { player: [0, 0, 0, 0, 0], bullets: [], agents: [] };
  private readonly agentPool: number[][] = [];
  private readonly threatPool: number[][] = [];

  // rendering
  private readonly meshes: THREE.InstancedMesh[] = [];
  private readonly aura: THREE.InstancedMesh;
  private readonly reticle: THREE.InstancedMesh;
  private readonly boltMesh: THREE.InstancedMesh;
  private readonly shadows: THREE.InstancedMesh;
  private readonly toxin: THREE.InstancedMesh;
  private readonly bars: THREE.Group[] = [];
  private readonly flatQ = new THREE.Quaternion();
  private readonly glyphs: THREE.Sprite[] = [];
  private readonly rigs: EliteRig[] = [];
  private readonly rigCol = new THREE.Color();
  private readonly lines: THREE.Mesh[] = [];
  private readonly m4 = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly e = new THREE.Euler();
  private readonly v3 = new THREE.Vector3();
  private readonly s3 = new THREE.Vector3();
  private readonly col = new THREE.Color();
  private readonly baseCol = new THREE.Color();
  private readonly stanceCol = STANCE_COLORS.map((c) => new THREE.Color(c));
  private time = 0;
  private lastDt = 0;
  private frameKills = 0;

  constructor(
    scene: THREE.Scene,
    provider: SwarmProvider,
    private readonly fx: ParticleFX,
    private readonly audio: AudioSynth,
  ) {
    this.provider = provider;
    // merged multi-part silhouettes; vertex colours split dark chitin from glowing parts
    const geos = [buildSwarmerGeometry(), buildEliteGeometry(), buildShooterGeometry()];
    for (let t = 0; t < 3; t++) {
      // near-lens dither fade: gone inside 2.2 u of the camera, solid beyond 5 u
      const m = new THREE.InstancedMesh(geos[t], glowMaterial(0.55, { vertexColors: true }, [2.2, 5.0]), SWARM_CAP);
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      m.setColorAt(0, this.col.setRGB(1, 1, 1));
      m.instanceColor!.setUsage(THREE.DynamicDrawUsage);
      m.count = 0;
      m.frustumCulled = false;
      scene.add(m);
      this.meshes.push(m);
    }
    const additive = (wire: boolean) =>
      new THREE.MeshBasicMaterial({
        wireframe: wire,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false,
        side: THREE.DoubleSide,
      });
    this.aura = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 1), additive(true), SWARM_CAP);
    this.reticle = new THREE.InstancedMesh(new THREE.RingGeometry(0.55, 0.72, 4, 1, Math.PI / 4), additive(false), SWARM_CAP);
    this.boltMesh = new THREE.InstancedMesh(new THREE.SphereGeometry(0.3, 10, 8), additive(false), BOLT_CAP);
    // grounding: dark contact discs under every pathogen
    const shGeo = new THREE.CircleGeometry(1, 20);
    shGeo.rotateX(-Math.PI / 2);
    this.shadows = new THREE.InstancedMesh(shGeo, new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.5, depthWrite: false }), SWARM_CAP);
    this.toxin = new THREE.InstancedMesh(
      new THREE.TorusGeometry(0.72, 0.03, 6, 36),
      new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.85, depthWrite: false, toneMapped: false }),
      SWARM_CAP * 2,
    );
    for (const m of [this.aura, this.reticle, this.boltMesh, this.shadows, this.toxin]) {
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      m.setColorAt(0, this.col.setRGB(1, 1, 1));
      m.instanceColor!.setUsage(THREE.DynamicDrawUsage);
      m.count = 0;
      m.frustumCulled = false;
      scene.add(m);
    }
    // floating mini posture bars for the articulated elites
    for (let i = 0; i < ELITE_RIGS; i++) {
      const bar = new THREE.Group();
      const bg = new THREE.Mesh(new THREE.PlaneGeometry(1.2, 0.1), new THREE.MeshBasicMaterial({ color: 0x05070c, transparent: true, opacity: 0.7, depthTest: false, depthWrite: false }));
      const fillGeo = new THREE.PlaneGeometry(1.16, 0.06);
      fillGeo.translate(0.58, 0, 0);
      const fill = new THREE.Mesh(fillGeo, new THREE.MeshBasicMaterial({ color: 0xffa020, depthTest: false, depthWrite: false, toneMapped: false }));
      fill.position.set(-0.58, 0, 0.001);
      bg.renderOrder = fill.renderOrder = 13;
      bar.add(bg, fill);
      bar.visible = false;
      scene.add(bar);
      this.bars.push(bar);
    }

    const glyphTex = createGlyphTexture();
    const lineGeo = new THREE.PlaneGeometry(0.35, 1);
    lineGeo.rotateX(-Math.PI / 2);
    lineGeo.translate(0, 0, 0.5);
    for (let i = 0; i < GLYPH_POOL; i++) {
      const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: glyphTex, transparent: true, depthWrite: false, depthTest: false, toneMapped: false }));
      s.visible = false;
      s.renderOrder = 10;
      scene.add(s);
      this.glyphs.push(s);
      const l = new THREE.Mesh(
        lineGeo,
        new THREE.MeshBasicMaterial({ color: 0xff1030, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }),
      );
      l.visible = false;
      scene.add(l);
      this.lines.push(l);
    }
    for (let i = 0; i < ELITE_RIGS; i++) this.rigs.push(new EliteRig(scene));
    for (let i = 0; i < SWARM_CAP; i++) this.agentPool.push([0, 0, 0, 0, 0, 0, -1]);
    for (let i = 0; i < MAX_THREATS; i++) this.threatPool.push([0, 0, 0, 0]);
  }

  get alive(): number {
    return this.aliveCount;
  }

  countType(t: EnemyTypeId): number {
    return this.typeCount[t];
  }

  reset(): void {
    for (let i = 0; i < SWARM_CAP; i++) {
      if (this.active[i]) this.provider.forget(this.id[i]);
      this.active[i] = 0;
    }
    this.aliveCount = 0;
    this.typeCount[0] = this.typeCount[1] = this.typeCount[2] = 0;
    this.boltCount = 0;
    this.kills = 0;
    this.deathblowCandidate = -1;
    this.slashFrontT = 0;
  }

  spawn(t: EnemyTypeId, x: number, z: number, resist: number): number {
    let i = -1;
    for (let k = 0; k < SWARM_CAP; k++) {
      if (!this.active[k]) {
        i = k;
        break;
      }
    }
    if (i < 0) return -1;
    const d = TYPES[t];
    this.active[i] = 1;
    this.type[i] = t;
    this.id[i] = this.nextId++;
    this.x[i] = x;
    this.z[i] = z;
    this.vx[i] = this.vz[i] = 0;
    this.hp[i] = d.hp;
    this.posture[i] = 0;
    this.resist[i] = resist;
    this.state[i] = S_SPAWN;
    this.timer[i] = 0.55;
    this.cd[i] = 0;
    this.flash[i] = 0;
    this.postureIdle[i] = 0;
    this.finisher[i] = 0;
    this.combo[i] = 0;
    this.lastSlash[i] = -1;
    this.yaw[i] = Math.random() * Math.PI * 2;
    this.phase[i] = Math.random() * 10;
    this.aliveCount++;
    this.typeCount[t]++;
    this.fx.burst(x, 0.6, z, 10, d.color, 4, 0.5, 0.12, 0.9);
    return i;
  }

  /** Spawn on the arena rim, away from the player. */
  spawnEdge(t: EnemyTypeId, resist: number, playerPos: THREE.Vector3): number {
    let best = 0;
    let bestD = -1;
    for (let k = 0; k < 4; k++) {
      const a = Math.random() * Math.PI * 2;
      const d = Math.hypot(Math.cos(a) * 25 - playerPos.x, Math.sin(a) * 25 - playerPos.z);
      if (d > bestD) {
        bestD = d;
        best = a;
      }
    }
    const r = ARENA_RADIUS - 3 - Math.random() * 2;
    return this.spawn(t, Math.cos(best) * r, Math.sin(best) * r, resist);
  }

  /** Intel Dashboard stress test: n RL agents in concentric rings. */
  stressTest(n: number, resist: number): void {
    this.reset();
    const count = Math.min(n, SWARM_CAP);
    for (let k = 0; k < count; k++) {
      const ring = 10 + (k % 4) * 4;
      const a = (k / count) * Math.PI * 2 * 4 + (k % 4) * 0.3;
      this.spawn(EnemyType.Swarmer, Math.cos(a) * ring, Math.sin(a) * ring, resist);
    }
  }

  // ------------------------------------------------------------------ combat API

  applySlash(ev: SlashEvent, weapons: Weapons, host: CombatHost, out: SlashResult): void {
    const s = STANCES[ev.stance];
    const finalHit = ev.kind === 'slash' && ev.combo === s.comboLen - 1;
    const mul = (ev.mul ?? 1) * (finalHit ? 1.3 : 1);
    const range = ev.range ?? s.range;
    const arc = ev.arc ?? s.arc;
    const full = arc >= Math.PI * 2 - 1e-3;
    this.slashFrontT = 0.3;
    this.slashFrontX = ev.x;
    this.slashFrontZ = ev.z;
    this.slashFrontVX = Math.sin(ev.yaw) * 18;
    this.slashFrontVZ = Math.cos(ev.yaw) * 18;
    let textR = false;
    let textE = false;
    for (let i = 0; i < SWARM_CAP; i++) {
      if (!this.active[i] || this.lastSlash[i] === ev.id) continue;
      const d = TYPES[this.type[i]];
      const dx = this.x[i] - ev.x;
      const dz = this.z[i] - ev.z;
      const dist = Math.hypot(dx, dz);
      if (dist - d.r > range) continue;
      const ang = Math.abs(angleDiff(ev.yaw, Math.atan2(dx, dz)));
      if (!full && dist > d.r + 0.6 && ang > arc / 2 + Math.atan2(d.r, dist)) continue;
      this.lastSlash[i] = ev.id;

      if (ev.trueDamage) {
        // Phage Severance: true damage ignores every AMR shield
        this.flash[i] = 1;
        this.damage(i, 140 * mul, 220 * mul, 'normal', host, dx, dz, true);
        out.hits++;
        out.unresisted++;
        continue;
      }

      // Elites guard light stances; Amber Phage-Breaker smashes through.
      if (
        ev.kind === 'slash' &&
        this.type[i] === EnemyType.Elite &&
        !s.breaksGuard &&
        (this.state[i] === S_CHASE || this.state[i] === S_RECOVER) &&
        Math.random() < 0.45
      ) {
        if (!ev.iai && !ev.riposte && Math.random() < 0.4) {
          // Elite Duelist parry-counter: a clean parry and an instant (deflectable) riposte of its own
          this.fx.spray(this.x[i], 1.3, this.z[i], -dx, -dz, 12, 0xffd34d, 12);
          this.audio.clang();
          if (!textR) host.floatText(this.x[i], 2.4, this.z[i], 'PARRIED — COUNTER!', '#ffd34d', 15);
          textR = true;
          this.beginWindup(i, 0.3, 1);
          out.hits++;
          continue;
        }
        this.posture[i] += s.postureDmg * 0.55;
        this.postureIdle[i] = 0;
        this.fx.spray(this.x[i], 1, this.z[i], -dx, -dz, 6, 0xfff2b0, 8);
        this.audio.guard();
        out.hits++;
        if (!textR) host.floatText(this.x[i], 2.2, this.z[i], 'BLOCKED', '#ffe7a3', 14);
        textR = true;
        this.checkBreak(i, host);
        continue;
      }

      const dmg = weapons.damageFor(ev.stance, this.resist[i], mul);
      this.damage(i, dmg.hp, dmg.posture, dmg.tag, host, dx, dz);
      out.hits++;
      if (dmg.tag !== 'resisted') out.unresisted++;
      if (dmg.tag === 'resisted') {
        out.resisted++;
        if (!textR) host.floatText(this.x[i], 2.2, this.z[i], 'RESISTED', '#9aa7b8', 15);
        textR = true;
      } else if (dmg.tag === 'effective') {
        out.effective++;
        if (!textE) host.floatText(this.x[i], 2.4, this.z[i], 'EFFECTIVE!', '#fff27a', 17);
        textE = true;
      }
    }
  }

  /** AoE (plunge slam / boss phase shockwave). */
  applyRadial(x: number, z: number, radius: number, hpDmg: number, postureDmg: number, host: CombatHost, knock = 10): number {
    let n = 0;
    for (let i = 0; i < SWARM_CAP; i++) {
      if (!this.active[i]) continue;
      const dx = this.x[i] - x;
      const dz = this.z[i] - z;
      const dist = Math.hypot(dx, dz);
      if (dist > radius + TYPES[this.type[i]].r) continue;
      this.damage(i, hpDmg, postureDmg, 'normal', host, dx, dz);
      if (!this.active[i]) {
        n++;
        continue;
      }
      // blasted swarmers are knocked out of their attack
      if (this.type[i] !== EnemyType.Elite && this.state[i] !== S_STAGGER) {
        this.state[i] = S_RECOVER;
        this.timer[i] = Math.max(this.timer[i], 0.6);
      }
      const push = knock * (1 - dist / (radius + 1));
      this.vx[i] += (dx / (dist || 1)) * push;
      this.vz[i] += (dz / (dist || 1)) * push;
      n++;
    }
    return n;
  }

  private damage(i: number, hpDmg: number, postureDmg: number, tag: DamageTag, host: CombatHost, dx: number, dz: number, quiet = false): void {
    const d = TYPES[this.type[i]];
    this.flash[i] = 1;
    const dl = Math.hypot(dx, dz) || 1;
    const sparkCol = tag === 'resisted' ? 0x8899aa : tag === 'effective' ? 0xfff27a : d.color;
    if (!quiet) this.fx.spray(this.x[i], 1, this.z[i], dx / dl, dz / dl, tag === 'resisted' ? 4 : 8, sparkCol, 9);

    if (this.state[i] === S_STAGGER) {
      // already broken: only HP damage, posture stays pinned
      this.hp[i] -= hpDmg;
      if (this.hp[i] <= 0 && this.type[i] !== EnemyType.Elite) this.kill(i, host, false);
      return;
    }
    this.hp[i] -= hpDmg;
    this.posture[i] += postureDmg;
    this.postureIdle[i] = 0;
    if (this.hp[i] <= 0) {
      if (this.type[i] === EnemyType.Elite) {
        this.hp[i] = 1;
        this.finisher[i] = 1;
        this.enterStagger(i, 4.5, host);
      } else {
        this.kill(i, host, false);
      }
      return;
    }
    if (this.checkBreak(i, host)) return;
    // flinch: small fry get interrupted, elites have hyper-armor
    if (this.type[i] !== EnemyType.Elite) {
      // knockback stagger: interrupts wind-ups and shoves the pathogen back
      if (this.state[i] === S_WINDUP || this.state[i] === S_CHASE || this.state[i] === S_STRIKE) {
        this.state[i] = S_RECOVER;
        this.timer[i] = 0.4;
      }
      this.vx[i] += (dx / dl) * 10;
      this.vz[i] += (dz / dl) * 10;
    }
  }

  private checkBreak(i: number, host: CombatHost): boolean {
    const d = TYPES[this.type[i]];
    if (this.posture[i] >= d.posture) {
      this.posture[i] = d.posture;
      this.enterStagger(i, d.staggerT, host);
      return true;
    }
    return false;
  }

  private enterStagger(i: number, t: number, host: CombatHost): void {
    this.state[i] = S_STAGGER;
    this.timer[i] = t;
    this.posture[i] = TYPES[this.type[i]].posture;
    this.vx[i] *= 0.3;
    this.vz[i] *= 0.3;
    this.fx.burst(this.x[i], 1.2, this.z[i], 14, 0xff2040, 6, 0.5, 0.12);
    if (this.type[i] === EnemyType.Elite) host.floatText(this.x[i], 2.8, this.z[i], 'POSTURE BROKEN', '#ff4060', 16);
  }

  private kill(i: number, host: CombatHost, deathblow: boolean): void {
    const d = TYPES[this.type[i]];
    const big = deathblow || this.type[i] === EnemyType.Elite;
    // mass kills in one frame (Severance / Shockwave) share the particle budget
    const crowd = this.frameKills++ > 4 ? 0.3 : 1;
    this.fx.burst(this.x[i], 0.8, this.z[i], Math.ceil((big ? 60 : 22) * crowd), d.color, big ? 14 : 9, big ? 0.9 : 0.6, big ? 0.22 : 0.15, 0.5, crowd < 1 ? 1.4 : 2.2);
    if (this.resist[i] >= 0) this.fx.burst(this.x[i], 0.8, this.z[i], 8, STANCE_COLORS[this.resist[i]], 6, 0.5, 0.1);
    this.audio.enemyDie();
    host.addScore(d.score * (deathblow ? 2 : 1));
    this.provider.forget(this.id[i]);
    this.active[i] = 0;
    this.aliveCount--;
    this.typeCount[this.type[i]]--;
    this.kills++;
  }

  /** Nearest posture-broken enemy within range, preferring targets in front. */
  findDeathblow(px: number, pz: number, yaw: number, range: number): number {
    let best = -1;
    let bestScore = Infinity;
    for (let i = 0; i < SWARM_CAP; i++) {
      if (!this.active[i] || this.state[i] !== S_STAGGER) continue;
      const dx = this.x[i] - px;
      const dz = this.z[i] - pz;
      const dist = Math.hypot(dx, dz) - TYPES[this.type[i]].r;
      if (dist > range) continue;
      const ang = Math.abs(angleDiff(yaw, Math.atan2(dx, dz)));
      const score = dist + ang * 1.5;
      if (score < bestScore) {
        bestScore = score;
        best = i;
      }
    }
    return best;
  }

  /** Lysis Deathblow on a swarm enemy. Returns its type. */
  executeDeathblow(i: number, host: CombatHost): EnemyTypeId {
    const t = this.type[i] as EnemyTypeId;
    this.fx.burst(this.x[i], 1, this.z[i], 40, 0xff2040, 16, 0.8, 0.2);
    this.fx.ring(this.x[i], this.z[i], 0xff3050, 5, 0.5);
    this.kill(i, host, true);
    return t;
  }

  enemyRadius(i: number): number {
    return TYPES[this.type[i]].r;
  }

  // ------------------------------------------------------------------ lock-on support

  /** Best lock-on candidate: elites first, then whatever is nearest the camera's view line. */
  findLockTarget(px: number, pz: number, viewYaw: number, range: number): number {
    let best = -1;
    let bestScore = Infinity;
    for (let i = 0; i < SWARM_CAP; i++) {
      if (!this.active[i]) continue;
      const dx = this.x[i] - px;
      const dz = this.z[i] - pz;
      const dist = Math.hypot(dx, dz);
      if (dist > range) continue;
      const ang = Math.abs(angleDiff(viewYaw, Math.atan2(dx, dz)));
      if (ang > 1.1) continue;
      const score = dist * 0.15 + ang * 2 - (this.type[i] === EnemyType.Elite ? 2 : 0);
      if (score < bestScore) {
        bestScore = score;
        best = i;
      }
    }
    return best;
  }

  idOf(i: number): number {
    return this.id[i];
  }

  /** True if slot i still holds the agent with this id. */
  isAlive(i: number, id: number): boolean {
    return i >= 0 && i < SWARM_CAP && this.active[i] === 1 && this.id[i] === id;
  }

  /** Chest height for camera framing / lock marker. */
  centerY(i: number): number {
    return AURA_Y[this.type[i]];
  }

  // ------------------------------------------------------------------ simulation

  update(dt: number, player: Player, weapons: Weapons, host: CombatHost, camera: THREE.Camera, realDt: number): void {
    this.time += dt;
    this.lastDt = dt;
    this.slashFrontT -= dt;

    // AI tick (20 Hz) — provider sees exactly the /ws/swarm contract
    this.tickAcc += realDt;
    const tickDt = 1 / AI_TICK_HZ;
    if (this.tickAcc >= tickDt) {
      this.tickAcc %= tickDt;
      this.provider.tick(this.buildObservation(player, weapons.stance), tickDt);
    }

    const px = player.pos.x;
    const pz = player.pos.z;
    const fsx = Math.sin(player.yaw);
    const fsz = Math.cos(player.yaw);
    // Attack-token pacing: however big the swarm (32–128), at most 3 swarmers swing at once;
    // the rest circle and flank. Elites / shooters have their own small budgets.
    let swarmTokens = 0;
    let tokens = 0;
    for (let i = 0; i < SWARM_CAP; i++) {
      if (!this.active[i]) continue;
      const s = this.state[i];
      if (s === S_WINDUP || s === S_STRIKE || s === S_PWINDUP || s === S_THRUST) {
        if (this.type[i] === EnemyType.Swarmer) swarmTokens++;
        else tokens++;
      }
    }
    const maxSwarmTokens = this.maxSwarmAttackers;
    const maxTokens = 3;

    // AMR mutation spread
    const dominant = weapons.mutationsEnabled ? weapons.dominantResist() : -1;
    let mutated = false;

    for (let i = 0; i < SWARM_CAP; i++) {
      if (!this.active[i]) continue;
      const t = this.type[i];
      const d = TYPES[t];
      const dx = px - this.x[i];
      const dz = pz - this.z[i];
      const dist = Math.hypot(dx, dz) || 1e-3;
      const ux = dx / dist;
      const uz = dz / dist;
      this.flash[i] = Math.max(0, this.flash[i] - dt * 6);
      this.postureIdle[i] += dt;

      if (dominant >= 0 && this.resist[i] !== dominant && Math.random() < dt * 0.9) {
        this.resist[i] = dominant;
        this.fx.burst(this.x[i], 1, this.z[i], 8, STANCE_COLORS[dominant], 4, 0.5, 0.1, 0.8);
        mutated = true;
      } else if (this.resist[i] >= 0 && weapons.resist[this.resist[i]] < 40 && Math.random() < dt * 0.5) {
        this.resist[i] = dominant;
      }

      const act = this.provider.getAction(this.id[i]);
      let ax = ux;
      let az = uz;
      let agg = 0.5;
      let dodge = -1;
      if (act) {
        ax = act[0];
        az = act[1];
        agg = act[2];
        dodge = act[3];
      }

      let tvx = 0;
      let tvz = 0;
      let direct = false;
      const st = this.state[i];

      if (st === S_SPAWN) {
        this.timer[i] -= dt;
        if (this.timer[i] <= 0) {
          this.state[i] = S_CHASE;
          this.cd[i] = 0.5 + Math.random() * 1.4;
        }
      } else if (st === S_CHASE || st === S_RECOVER) {
        let speed = d.speed * (dodge > 0 ? 1.7 : 1);
        if (t === EnemyType.Shooter) {
          if (dist < 8) {
            ax -= ux * 1.4;
            az -= uz * 1.4;
          } else if (dist > 14) {
            ax += ux * 0.8;
            az += uz * 0.8;
          }
          const l = Math.hypot(ax, az) || 1;
          ax /= l;
          az /= l;
        }
        if (st === S_RECOVER) {
          speed *= 0.45;
          this.timer[i] -= dt;
          if (this.timer[i] <= 0) this.state[i] = S_CHASE;
        }
        // swarmers waiting for a token hold a circling ring instead of dogpiling
        if (t === EnemyType.Swarmer && dist < 3.4 && swarmTokens >= maxSwarmTokens) {
          const w = (3.4 - dist) / 3.4;
          const side = this.id[i] % 2 === 0 ? 1 : -1;
          ax = ax * (1 - w) - ux * w * 1.6 - uz * side * w;
          az = az * (1 - w) - uz * w * 1.6 + ux * side * w;
          const l = Math.hypot(ax, az) || 1;
          ax /= l;
          az /= l;
        }
        // Fair-play rule: melee pathogens only swing from inside the player's guard arc (±105°),
        // so every melee blow is on-screen and deflectable. Close ones behind the player drift
        // around toward the front instead of back-stabbing.
        const facing = -(fsx * ux + fsz * uz); // cos(angle between player facing and player->enemy)
        const inFront = facing > FAIR_ARC_COS;
        if (!inFront && t !== EnemyType.Shooter && dist < 6) {
          const side = fsx * -uz + fsz * ux > 0 ? 1 : -1; // orbit the short way round
          ax = ax * 0.4 + -uz * side * 0.9 - ux * 0.3;
          az = az * 0.4 + ux * side * 0.9 - uz * 0.3;
          const l = Math.hypot(ax, az) || 1;
          ax /= l;
          az /= l;
        }
        tvx = ax * speed;
        tvz = az * speed;
        this.cd[i] -= dt;
        if (st === S_CHASE && this.cd[i] <= 0 && !player.dead && (inFront || t === EnemyType.Shooter)) {
          if (t === EnemyType.Swarmer && dist < d.reach + 1.6 && agg > -0.3 && swarmTokens < maxSwarmTokens) {
            this.beginWindup(i, d.windup, 0);
            swarmTokens++;
          } else if (t === EnemyType.Elite && dist < d.reach + 2.4 && tokens < maxTokens) {
            if (dist > 2.2 && Math.random() < 0.3) {
              this.state[i] = S_PWINDUP;
              this.timer[i] = 0.55;
              this.audio.perilous();
              host.floatText(this.x[i], 3, this.z[i], 'PERILOUS', '#ff2a4a', 15);
            } else {
              this.beginWindup(i, d.windup, 1 + (Math.random() < 0.5 ? 1 : 0));
            }
            tokens++;
          } else if (t === EnemyType.Shooter && dist < 19 && tokens < maxTokens + 2) {
            this.beginWindup(i, d.windup, 0);
            tokens++;
          }
        }
      } else if (st === S_WINDUP) {
        // pull back while the white-gold telegraph charges
        tvx = -ux * 1.3;
        tvz = -uz * 1.3;
        this.yaw[i] = Math.atan2(ux, uz);
        this.timer[i] -= dt;
        if (this.timer[i] <= 0) {
          if (t === EnemyType.Shooter) {
            this.fireBolt(i, player);
            this.state[i] = S_RECOVER;
            this.timer[i] = 0.6;
            this.cd[i] = d.cdMin + Math.random() * (d.cdMax - d.cdMin);
          } else {
            this.state[i] = S_STRIKE;
            this.timer[i] = 0.16;
            this.ldx[i] = ux;
            this.ldz[i] = uz;
            this.resolved[i] = 0;
          }
        }
      } else if (st === S_STRIKE) {
        direct = true;
        tvx = this.ldx[i] * d.lunge;
        tvz = this.ldz[i] * d.lunge;
        this.timer[i] -= dt;
        if (!this.resolved[i] && this.timer[i] <= 0.1) {
          this.resolved[i] = 1;
          // fair-play re-check at the moment of impact: a blow from outside the arc (off-screen) whiffs
          const facingNow = -(fsx * ux + fsz * uz) > FAIR_ARC_COS;
          if (dist < d.reach + 0.35 && facingNow) {
            const o = host.incoming('normal', this.x[i], this.z[i], d.dmg, d.pdmg);
            this.react(i, o, host);
          }
        }
        if (this.state[i] === S_STRIKE && this.timer[i] <= 0) {
          if (this.combo[i] > 0) {
            this.combo[i]--;
            this.beginWindup(i, 0.36, this.combo[i]);
          } else {
            this.state[i] = S_RECOVER;
            this.timer[i] = 0.45;
            this.cd[i] = d.cdMin + Math.random() * (d.cdMax - d.cdMin);
          }
        }
      } else if (st === S_PWINDUP) {
        tvx = -ux * 0.6;
        tvz = -uz * 0.6;
        this.timer[i] -= dt;
        if (this.timer[i] > 0.15) {
          this.ldx[i] = ux;
          this.ldz[i] = uz;
          this.yaw[i] = Math.atan2(ux, uz);
        }
        if (this.timer[i] <= 0) {
          this.state[i] = S_THRUST;
          this.timer[i] = 0.32;
          this.resolved[i] = 0;
        }
      } else if (st === S_THRUST) {
        direct = true;
        tvx = this.ldx[i] * 21;
        tvz = this.ldz[i] * 21;
        this.timer[i] -= dt;
        if (!this.resolved[i] && dist < d.r + 1.0) {
          this.resolved[i] = 1;
          const o = host.incoming('thrust', this.x[i], this.z[i], 22, 30);
          this.react(i, o, host);
        }
        if (this.state[i] === S_THRUST && this.timer[i] <= 0) {
          this.state[i] = S_RECOVER;
          this.timer[i] = 0.7;
          this.cd[i] = d.cdMin + Math.random() * (d.cdMax - d.cdMin);
        }
      } else if (st === S_STAGGER) {
        this.timer[i] -= dt;
        if (this.timer[i] <= 0) {
          if (this.finisher[i]) {
            this.finisher[i] = 0;
            this.hp[i] = d.hp * 0.3;
          }
          this.posture[i] = d.posture * 0.5;
          this.state[i] = S_CHASE;
          this.cd[i] = 0.8;
        }
      }

      // shrinking gold parry cue around the attacker's weapon, 0.45 s before the blow lands
      if (t !== EnemyType.Shooter) {
        const s2 = this.state[i];
        let tti = Infinity;
        if (s2 === S_WINDUP) tti = this.timer[i] + 0.06;
        else if (s2 === S_STRIKE && !this.resolved[i]) tti = this.timer[i] - 0.1;
        if (tti <= 0.5) {
          const fy = Math.sin(this.yaw[i]);
          const fz = Math.cos(this.yaw[i]);
          const elite = t === EnemyType.Elite;
          this.fx.cue(this.x[i] + fy * (elite ? 0.6 : 0.9), elite ? 2.6 : 1.25, this.z[i] + fz * (elite ? 0.6 : 0.9), tti, elite ? 1.1 : 0.75);
        }
      }

      if (direct) {
        this.vx[i] = tvx;
        this.vz[i] = tvz;
      } else {
        const k = 1 - Math.exp(-dt * (st === S_STAGGER ? 4 : 7));
        this.vx[i] += (tvx - this.vx[i]) * k;
        this.vz[i] += (tvz - this.vz[i]) * k;
      }

      // posture recovery (slower when wounded)
      if (this.postureIdle[i] > 1.5 && this.state[i] !== S_STAGGER && this.posture[i] > 0) {
        this.posture[i] = Math.max(0, this.posture[i] - d.regen * dt * (0.4 + 0.6 * (this.hp[i] / d.hp)));
      }

      this.x[i] += this.vx[i] * dt;
      this.z[i] += this.vz[i] * dt;

      if (this.state[i] !== S_STRIKE && this.state[i] !== S_THRUST) {
        const fyaw = Math.atan2(this.vx[i], this.vz[i]);
        if (Math.hypot(this.vx[i], this.vz[i]) > 0.5) this.yaw[i] += angleDiff(this.yaw[i], fyaw) * Math.min(1, dt * 8);
      }

      // body-block the player
      const pd = Math.hypot(this.x[i] - px, this.z[i] - pz);
      const minD = d.r + 0.6;
      if (pd < minD && pd > 1e-4) {
        const push = minD - pd;
        this.x[i] += ((this.x[i] - px) / pd) * push;
        this.z[i] += ((this.z[i] - pz) / pd) * push;
      }
      const r = Math.hypot(this.x[i], this.z[i]);
      const maxR = ARENA_RADIUS - d.r - 0.3;
      if (r > maxR) {
        this.x[i] *= maxR / r;
        this.z[i] *= maxR / r;
      }
    }

    if (mutated) this.audio.mutate();
    this.separate();
    this.updateBolts(dt, player, host);
    this.render(camera);
  }

  private beginWindup(i: number, t: number, combo: number): void {
    this.state[i] = S_WINDUP;
    this.timer[i] = t;
    this.combo[i] = combo;
    if (this.type[i] === EnemyType.Elite) this.audio.windup();
    else if (this.type[i] === EnemyType.Swarmer) this.audio.swarmWindup();
  }

  private react(i: number, o: Outcome, host: CombatHost): void {
    const d = TYPES[this.type[i]];
    if (o === 'deflect') {
      // heavy posture damage + a 0.5 s recoil stagger
      this.posture[i] += d.deflectPosture * 1.35;
      this.postureIdle[i] = 0;
      this.vx[i] = -this.ldx[i] * 9;
      this.vz[i] = -this.ldz[i] * 9;
      this.flash[i] = 1;
      if (!this.checkBreak(i, host)) {
        this.state[i] = S_RECOVER;
        this.timer[i] = 0.5;
        this.cd[i] = d.cdMin;
        this.combo[i] = 0;
      }
    } else if (o === 'guard') {
      this.posture[i] += d.deflectPosture * 0.15;
      this.state[i] = S_RECOVER;
      this.timer[i] = 0.35;
      this.combo[i] = 0;
      this.vx[i] = -this.ldx[i] * 4;
      this.vz[i] = -this.ldz[i] * 4;
    } else if (o === 'mikiri') {
      this.posture[i] += d.posture * 0.35;
      this.postureIdle[i] = 0;
      this.vx[i] = this.vz[i] = 0;
      if (!this.checkBreak(i, host)) {
        // stunned (not deathblow-able unless posture actually broke)
        this.state[i] = S_RECOVER;
        this.timer[i] = 1.3;
        this.combo[i] = 0;
      }
      host.floatText(this.x[i], 2.6, this.z[i], 'MIKIRI COUNTER', '#7ff8ff', 20);
    }
  }

  private separate(): void {
    for (let i = 0; i < SWARM_CAP; i++) {
      if (!this.active[i]) continue;
      const ri = TYPES[this.type[i]].r;
      for (let j = i + 1; j < SWARM_CAP; j++) {
        if (!this.active[j]) continue;
        const dx = this.x[j] - this.x[i];
        const dz = this.z[j] - this.z[i];
        const min = ri + TYPES[this.type[j]].r;
        const dd = dx * dx + dz * dz;
        if (dd >= min * min || dd < 1e-8) continue;
        const dist = Math.sqrt(dd);
        const push = (min - dist) * 0.5;
        const nx = dx / dist;
        const nz = dz / dist;
        this.x[i] -= nx * push;
        this.z[i] -= nz * push;
        this.x[j] += nx * push;
        this.z[j] += nz * push;
      }
    }
  }

  // ------------------------------------------------------------------ bolts

  private fireBolt(i: number, player: Player): void {
    if (this.boltCount >= BOLT_CAP) return;
    const b = this.boltCount++;
    // lead the target a little
    const tx = player.pos.x + player.vel.x * 0.25;
    const tz = player.pos.z + player.vel.z * 0.25;
    const dx = tx - this.x[i];
    const dz = tz - this.z[i];
    const dl = Math.hypot(dx, dz) || 1;
    const speed = 11.5;
    this.bx[b] = this.x[i] + (dx / dl) * 0.9;
    this.bz[b] = this.z[i] + (dz / dl) * 0.9;
    this.bvx[b] = (dx / dl) * speed;
    this.bvz[b] = (dz / dl) * speed;
    this.blife[b] = 3.2;
    this.bowner[b] = 0;
    this.bsrc[b] = i;
    this.bsrcId[b] = this.id[i];
    this.audio.bolt();
  }

  /** Boss Spore-Kunai: a fast hostile needle from (x,z) toward (tx,tz); deflecting it sends it back at the boss. */
  fireBossKunai(x: number, z: number, tx: number, tz: number, speed: number): void {
    if (this.boltCount >= BOLT_CAP) return;
    const b = this.boltCount++;
    const dx = tx - x;
    const dz = tz - z;
    const dl = Math.hypot(dx, dz) || 1;
    this.bx[b] = x + (dx / dl) * 0.8;
    this.bz[b] = z + (dz / dl) * 0.8;
    this.bvx[b] = (dx / dl) * speed;
    this.bvz[b] = (dz / dl) * speed;
    this.blife[b] = 2.6;
    this.bowner[b] = 0;
    this.bsrc[b] = -1;
    this.bsrcId[b] = -1;
  }

  /** Destroy enemy spore-bolts inside a radius (Shockwave / Severance). Returns count. */
  vaporizeBolts(x: number, z: number, radius: number): number {
    let n = 0;
    let b = 0;
    while (b < this.boltCount) {
      if (this.bowner[b] === 0 && Math.hypot(this.bx[b] - x, this.bz[b] - z) < radius) {
        this.fx.burst(this.bx[b], 1.15, this.bz[b], 8, 0x9ff8ff, 5, 0.3, 0.09);
        this.removeBolt(b);
        n++;
        continue;
      }
      b++;
    }
    return n;
  }

  private removeBolt(b: number): void {
    const last = --this.boltCount;
    if (b === last) return;
    this.bx[b] = this.bx[last];
    this.bz[b] = this.bz[last];
    this.bvx[b] = this.bvx[last];
    this.bvz[b] = this.bvz[last];
    this.blife[b] = this.blife[last];
    this.bowner[b] = this.bowner[last];
    this.bsrc[b] = this.bsrc[last];
    this.bsrcId[b] = this.bsrcId[last];
  }

  private updateBolts(dt: number, player: Player, host: CombatHost): void {
    let b = 0;
    while (b < this.boltCount) {
      this.bx[b] += this.bvx[b] * dt;
      this.bz[b] += this.bvz[b] * dt;
      this.blife[b] -= dt;
      let remove = this.blife[b] <= 0 || Math.hypot(this.bx[b], this.bz[b]) > ARENA_RADIUS;

      if (!remove && this.bowner[b] === 0) {
        const dx = player.pos.x - this.bx[b];
        const dz = player.pos.z - this.bz[b];
        if (dx * dx + dz * dz < 0.95 * 0.95) {
          const sp = Math.hypot(this.bvx[b], this.bvz[b]) || 1;
          // source point = slightly "behind" the bolt along its travel, for facing checks
          const o = host.incoming('bolt', this.bx[b] - (this.bvx[b] / sp) * 2, this.bz[b] - (this.bvz[b] / sp) * 2, 10, 16);
          if (o === 'deflect') {
            // reflect straight back at the shooter
            const src = this.bsrc[b];
            let rx = -this.bvx[b];
            let rz = -this.bvz[b];
            if (src < 0) {
              if (this.bossAimHook && this.bossAimHook(this.aimV)) {
                rx = this.aimV.x - this.bx[b];
                rz = this.aimV.z - this.bz[b];
              }
            } else if (this.active[src] && this.id[src] === this.bsrcId[b]) {
              rx = this.x[src] - this.bx[b];
              rz = this.z[src] - this.bz[b];
            }
            const rl = Math.hypot(rx, rz) || 1;
            this.bvx[b] = (rx / rl) * 25;
            this.bvz[b] = (rz / rl) * 25;
            this.bowner[b] = 1;
            this.blife[b] = 2.5;
            host.floatText(this.bx[b], 2, this.bz[b], 'REFLECT!', '#ffd34d', 15);
          } else if (o !== 'evade') {
            remove = true;
          }
        }
      } else if (!remove) {
        // reflected bolt hunts pathogens
        if (this.bossBoltHook && this.bossBoltHook(this.bx[b], this.bz[b])) {
          remove = true;
        } else {
          for (let i = 0; i < SWARM_CAP; i++) {
            if (!this.active[i]) continue;
            const r = TYPES[this.type[i]].r + 0.35;
            const dx = this.x[i] - this.bx[b];
            const dz = this.z[i] - this.bz[b];
            if (dx * dx + dz * dz < r * r) {
              this.damage(i, 45, 70, 'normal', host, this.bvx[b], this.bvz[b]);
              this.fx.burst(this.bx[b], 1, this.bz[b], 16, 0xffd34d, 8, 0.4, 0.12);
              remove = true;
              break;
            }
          }
        }
      }
      if (remove) {
        if (this.blife[b] > 0) this.fx.burst(this.bx[b], 1, this.bz[b], 6, this.bowner[b] ? 0xffd34d : 0xff40ff, 4, 0.3, 0.08);
        this.removeBolt(b);
        continue;
      }
      b++;
    }
  }

  // ------------------------------------------------------------------ observation

  private buildObservation(player: Player, stance: number): SwarmObservation {
    const obs = this.obs;
    const p = obs.player;
    p[0] = player.pos.x;
    p[1] = player.pos.z;
    p[2] = player.vel.x;
    p[3] = player.vel.z;
    p[4] = stance;

    obs.bullets.length = 0;
    let nt = 0;
    if (this.slashFrontT > 0) {
      const t = this.threatPool[nt++];
      t[0] = this.slashFrontX;
      t[1] = this.slashFrontZ;
      t[2] = this.slashFrontVX;
      t[3] = this.slashFrontVZ;
      obs.bullets.push(t);
    }
    for (let b = 0; b < this.boltCount && nt < MAX_THREATS; b++) {
      if (this.bowner[b] !== 1) continue;
      const t = this.threatPool[nt++];
      t[0] = this.bx[b];
      t[1] = this.bz[b];
      t[2] = this.bvx[b];
      t[3] = this.bvz[b];
      obs.bullets.push(t);
    }

    obs.agents.length = 0;
    let na = 0;
    for (let i = 0; i < SWARM_CAP; i++) {
      if (!this.active[i]) continue;
      const a = this.agentPool[na++];
      a[0] = this.id[i];
      a[1] = this.x[i];
      a[2] = this.z[i];
      a[3] = this.vx[i];
      a[4] = this.vz[i];
      a[5] = this.hp[i];
      a[6] = this.resist[i];
      obs.agents.push(a);
    }
    return obs;
  }

  // ------------------------------------------------------------------ rendering

  private render(camera: THREE.Camera): void {
    const counts = [0, 0, 0];
    let auraN = 0;
    let retN = 0;
    let glyphN = 0;
    const t = this.time;

    let rigN = 0;
    let shadowN = 0;
    let ringN = 0;
    for (let i = 0; i < SWARM_CAP; i++) {
      if (!this.active[i]) continue;
      const ty = this.type[i];
      const d = TYPES[ty];
      const st = this.state[i];
      const grow = st === S_SPAWN ? 1 - Math.max(0, this.timer[i]) / 0.55 : 1;
      // low-slung stalking: no bounce, a subtle stride sway; shooters hover-pulse
      const sp = Math.hypot(this.vx[i], this.vz[i]);
      let y = ty === EnemyType.Shooter ? Math.sin(t * 2.5 + this.phase[i]) * 0.04 : 0;
      if (st === S_STAGGER) y = -0.15;

      // body language: coiled rear-back on wind-up, lunge on strike, recoil wobble when broken
      let pitch = 0.12;
      let roll = 0;
      let twist = 0;
      if (st === S_WINDUP) {
        pitch = -0.32;
        twist = 0.35; // shoulder-twist coil
      } else if (st === S_STRIKE || st === S_THRUST) {
        pitch = 0.5;
        twist = -0.2;
      } else if (st === S_PWINDUP) pitch = -0.22;
      else if (st === S_RECOVER && this.flash[i] > 0.2) pitch = -0.3; // deflect recoil
      else if (st === S_STAGGER) {
        pitch = 0.45;
        roll = 0.25 * Math.sin(t * 9 + this.phase[i]);
      } else {
        pitch = 0.12 + Math.min(0.2, sp * 0.025);
        roll = Math.sin(t * (4 + sp) + this.phase[i]) * 0.045 * Math.min(1, sp / 3);
      }

      // color: base -> posture heat -> crisp gold edge glint (wind-up) / red (perilous) -> hit flash
      this.baseCol.setHex(d.color);
      const heat = Math.min(1, this.posture[i] / d.posture);
      this.col.copy(this.baseCol).multiplyScalar(0.75 + heat * 0.35);
      if (st === S_WINDUP) {
        const prog = 1 - this.timer[i] / d.windup;
        this.col.lerp(this.v3c(1.0, 0.8, 0.42), 0.3 + prog * 0.5).multiplyScalar(1.0 + prog * 0.9);
      } else if (st === S_PWINDUP || st === S_THRUST) {
        this.col.setRGB(1.6, 0.08, 0.1).multiplyScalar(0.85 + 0.25 * Math.sin(t * 25));
      } else if (st === S_STAGGER) {
        this.col.multiplyScalar(0.35).add(this.v3c(0.25, 0.02, 0.04));
      }
      if (this.flash[i] > 0) this.col.lerp(this.v3c(1.3, 1.3, 1.3), this.flash[i] * 0.6);

      // contact shadow
      this.v3.set(this.x[i], 0.025, this.z[i]);
      const sh = d.r * 1.35 * grow;
      this.s3.set(sh, 1, sh);
      this.m4.compose(this.v3, this.flatQ, this.s3);
      this.shadows.setMatrixAt(shadowN++, this.m4);

      // spore-shooters wear two counter-rotating toxin rings
      if (ty === EnemyType.Shooter && ringN + 2 <= SWARM_CAP * 2) {
        for (let k = 0; k < 2; k++) {
          this.e.set(0.6 * (k ? -1 : 1) + Math.sin(t + this.phase[i]) * 0.2, t * (k ? -1.8 : 2.4) + this.phase[i], 0.3 * (k ? 1 : -1), 'YXZ');
          this.q.setFromEuler(this.e);
          this.v3.set(this.x[i], 1.15 + y, this.z[i]);
          const rs = (0.95 + k * 0.18) * grow * (1 + 0.06 * Math.sin(t * 4 + k));
          this.s3.set(rs, rs, rs);
          this.m4.compose(this.v3, this.q, this.s3);
          this.toxin.setMatrixAt(ringN, this.m4);
          const pulse = 0.5 + 0.5 * Math.sin(t * 3 + this.phase[i] + k);
          this.toxin.setColorAt(ringN, this.v3c(0.35 + pulse * 0.35, 0.55 + pulse * 0.3, 0.15));
          ringN++;
        }
      }

      if (ty === EnemyType.Elite && rigN < ELITE_RIGS) {
        // articulated rig: body tint follows flash/stagger, blade + core carry the telegraph colour
        const rig = this.rigs[rigN++];
        let pose: RigPoseId = RigPose.Walk;
        let prog = 0;
        if (st === S_WINDUP) {
          pose = RigPose.Windup;
          prog = 1 - this.timer[i] / d.windup;
        } else if (st === S_STRIKE) pose = RigPose.Strike;
        else if (st === S_PWINDUP) pose = RigPose.PerilWindup;
        else if (st === S_THRUST) pose = RigPose.Thrust;
        else if (st === S_STAGGER) pose = RigPose.Stagger;
        else if (st === S_RECOVER) pose = RigPose.Recover;
        else if (st === S_SPAWN) pose = RigPose.Spawn;
        rig.update(this.x[i], 0, this.z[i], this.yaw[i], Math.hypot(this.vx[i], this.vz[i]), pose, prog, t, this.lastDt, Math.max(0.05, grow));
        rig.glowMat.emissive.copy(this.col);
        rig.glowMat.emissiveIntensity = st === S_WINDUP || st === S_PWINDUP ? 1.1 : 0.8;
        this.rigCol.setHex(0x3a0a12);
        if (st === S_STAGGER) this.rigCol.multiplyScalar(0.5);
        if (this.flash[i] > 0) this.rigCol.lerp(this.v3c(0.9, 0.9, 0.9), this.flash[i] * 0.6);
        rig.bodyMat.color.copy(this.rigCol);
        // floating mini posture bar above the elite
        const pf = this.posture[i] / d.posture;
        const bar = this.bars[rigN - 1];
        bar.visible = pf > 0.01 && st !== S_SPAWN;
        if (bar.visible) {
          bar.position.set(this.x[i], TOP_Y[ty] + 0.25, this.z[i]);
          bar.quaternion.copy(camera.quaternion);
          const fill = bar.children[1] as THREE.Mesh;
          fill.scale.x = Math.max(0.001, Math.min(1, pf));
          (fill.material as THREE.MeshBasicMaterial).color.setRGB(1.0, 0.55 - 0.4 * pf, 0.12);
        }
      } else {
        this.e.set(pitch, this.yaw[i] - twist, roll, 'YXZ');
        this.q.setFromEuler(this.e);
        this.v3.set(this.x[i], y, this.z[i]);
        this.s3.set(grow, grow, grow);
        this.m4.compose(this.v3, this.q, this.s3);
        const mesh = this.meshes[ty];
        const k = counts[ty]++;
        mesh.setMatrixAt(k, this.m4);
        mesh.setColorAt(k, this.col);
      }

      if (this.resist[i] >= 0) {
        const pulse = 0.75 + 0.25 * Math.sin(t * 5 + this.phase[i]);
        this.q.setFromAxisAngle(this.v3.set(0, 1, 0), -t * 0.9 + this.phase[i]);
        this.v3.set(this.x[i], AURA_Y[ty] + y, this.z[i]);
        const as = AURA_S[ty];
        this.s3.set(as, as * 1.15, as);
        this.m4.compose(this.v3, this.q, this.s3);
        this.aura.setMatrixAt(auraN, this.m4);
        this.col.copy(this.stanceCol[this.resist[i]]).multiplyScalar(0.7 * pulse);
        this.aura.setColorAt(auraN, this.col);
        auraN++;
      }

      if (st === S_STAGGER) {
        const cand = i === this.deathblowCandidate;
        const rs = (cand ? 1.3 : 0.95) * (1 + 0.12 * Math.sin(t * 10)) * Math.max(1, d.r * 1.4);
        this.v3.set(this.x[i], TOP_Y[ty] + 0.4, this.z[i]);
        this.s3.set(rs, rs, rs);
        this.m4.compose(this.v3, camera.quaternion, this.s3);
        this.reticle.setMatrixAt(retN, this.m4);
        this.col.setRGB(cand ? 1.8 : 1.1, 0.06, 0.1);
        this.reticle.setColorAt(retN, this.col);
        retN++;
      }

      if ((st === S_PWINDUP || st === S_THRUST) && glyphN < GLYPH_POOL) {
        const g = this.glyphs[glyphN];
        g.visible = true;
        g.position.set(this.x[i], TOP_Y[ty] + 1.0, this.z[i]);
        g.scale.setScalar(1.5 + 0.2 * Math.sin(t * 20));
        const l = this.lines[glyphN];
        l.visible = st === S_PWINDUP;
        l.position.set(this.x[i], 0.1, this.z[i]);
        l.rotation.y = Math.atan2(this.ldx[i], this.ldz[i]);
        l.scale.set(1, 1, 9);
        (l.material as THREE.MeshBasicMaterial).opacity = 0.5 + 0.5 * Math.sin(t * 30);
        glyphN++;
      }
    }

    for (let ty = 0; ty < 3; ty++) {
      const m = this.meshes[ty];
      m.count = counts[ty];
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
    }
    for (let r = rigN; r < ELITE_RIGS; r++) {
      this.rigs[r].hide();
      this.bars[r].visible = false;
    }
    this.frameKills = 0;
    this.finishMesh(this.shadows, shadowN);
    this.finishMesh(this.toxin, ringN);
    this.finishMesh(this.aura, auraN);
    this.finishMesh(this.reticle, retN);
    for (let g = glyphN; g < GLYPH_POOL; g++) {
      this.glyphs[g].visible = false;
      this.lines[g].visible = false;
    }

    // bolts
    for (let b = 0; b < this.boltCount; b++) {
      const s = 1 + 0.15 * Math.sin(t * 30 + b);
      this.m4.makeScale(s, s, s);
      this.m4.setPosition(this.bx[b], 1.15, this.bz[b]);
      this.boltMesh.setMatrixAt(b, this.m4);
      if (this.bowner[b]) this.col.setRGB(1.5, 1.1, 0.35);
      else if (this.bsrc[b] < 0) this.col.setRGB(1.6, 0.75, 0.2); // boss spore-kunai: hot amber needle
      else this.col.setRGB(1.3, 0.25, 1.3);
      this.boltMesh.setColorAt(b, this.col);
    }
    this.finishMesh(this.boltMesh, this.boltCount);
  }

  private finishMesh(m: THREE.InstancedMesh, n: number): void {
    m.count = n;
    m.instanceMatrix.needsUpdate = true;
    if (m.instanceColor) m.instanceColor.needsUpdate = true;
  }

  private readonly scratchC = new THREE.Color();
  private v3c(r: number, g: number, b: number): THREE.Color {
    return this.scratchC.setRGB(r, g, b);
  }
}
