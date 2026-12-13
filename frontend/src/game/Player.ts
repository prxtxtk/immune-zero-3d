import * as THREE from 'three';
import type { Input } from './Input';
import { PlayerModel } from './Models';
import { STANCES } from './Weapons';
import { ARENA_RADIUS, STANCE_COLORS, angleDiff, clamp, type AttackKind, type Outcome } from './types';

const MOVE_SPEED = 8.0;
const GUARD_SPEED = 3.2;
const DASH_SPEED = 25;
const DASH_TIME = 0.2; // i-frames (CLAUDE.md §5)
const DASH_COOLDOWN = 0.6;
const JUMP_TIME = 0.45; // airtime
const JUMP_HEIGHT = 2.1;
const MAX_HP = 100;
const MAX_POSTURE = 100;
/** cos(100°): perfect deflect/guard covers a 200° frontal arc. */
const GUARD_ARC_COS = Math.cos((100 * Math.PI) / 180);

export const SHOCKWAVE_COOLDOWN = 8;
export const WHIRL_COOLDOWN = 6;
const WHIRL_TIME = 0.5;
const SHOCK_POSE_TIME = 0.35;
const SEVERANCE_SPIN_TIME = 0.5;

export type SlashKind = 'slash' | 'whirl' | 'severance';

export interface SlashEvent {
  x: number;
  z: number;
  yaw: number;
  stance: number;
  combo: number;
  id: number;
  kind: SlashKind;
  /** overrides of the stance profile (whirlwind / severance are 360°) */
  arc?: number;
  range?: number;
  mul?: number;
  /** bypasses all AMR resistance shields */
  trueDamage?: boolean;
}

/**
 * T-Cell Ronin: camera-relative footwork, 3-hit Phage-Katana combo, deflect/guard,
 * Mikiri dash, jump + plunge. Visuals live in `PlayerModel`.
 */
export class Player {
  readonly pos = new THREE.Vector3();
  readonly vel = new THREE.Vector3();
  yaw = 0;
  hp = MAX_HP;
  posture = 0;
  readonly maxHp = MAX_HP;
  readonly maxPosture = MAX_POSTURE;
  y = 0;
  dead = false;

  guarding = false;
  private guardStart = 0; // sim time
  private lastGuardPress = -10;
  private deflectPenalty = 0;
  private dashT = 0;
  private dashCd = 0;
  readonly dashDir = new THREE.Vector2();
  private airT = 0;
  private plungeQueued = false;
  private slashT = 0;
  private slashDur = 0;
  private slashFired = true;
  private comboIdx = 0;
  private comboWindow = 0;
  private slashSeq = 0;
  private slashStance = 0;
  private hurtT = 0;
  private postureIdle = 0;
  private time = 0;
  private parryFlash = 0;
  private prevYaw = 0;
  // abilities
  shockCd = 0;
  whirlCd = 0;
  private whirlT = 0;
  private whirlHits = 0;
  private shockT = 0;
  /** Phage Severance: 1 = raising the tri-colour blade (engine-timed), 2 = 360° release spin */
  private ultPhase = 0;
  private ultT = 0;
  private readonly triCol = [new THREE.Color(STANCE_COLORS[0]), new THREE.Color(STANCE_COLORS[1]), new THREE.Color(STANCE_COLORS[2])];
  /** Seconds the player is locked in a deathblow animation. */
  lockT = 0;

  /** Set by the engine. */
  onSlash: (e: SlashEvent) => void = () => {};
  onPlunge: (x: number, z: number) => void = () => {};
  onDash: () => void = () => {};
  onJump: () => void = () => {};
  onShockwave: (x: number, z: number) => void = () => {};
  onWhirl: () => void = () => {};
  /** Engine checks Bio-Resolve + Harmony; returns true if Phage Severance starts. */
  onSeveranceRequest: () => boolean = () => false;

  readonly model: PlayerModel;
  private readonly shadow: THREE.Mesh;
  private readonly light: THREE.PointLight;
  private readonly ghosts: THREE.Mesh[] = [];
  private readonly ghostT = new Float32Array(3);
  private readonly tmp = new THREE.Vector3();
  private readonly stanceCol = new THREE.Color();

  constructor(scene: THREE.Scene) {
    this.model = new PlayerModel(scene);

    this.light = new THREE.PointLight(0x40e8ff, 9, 11, 1.6);
    this.light.position.set(0, 3.2, -0.6);
    this.model.root.add(this.light);

    // blob shadow stays on the ground while jumping
    this.shadow = new THREE.Mesh(
      new THREE.CircleGeometry(0.6, 24),
      new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.5, depthWrite: false }),
    );
    this.shadow.rotation.x = -Math.PI / 2;
    this.shadow.position.y = 0.03;
    scene.add(this.shadow);

    // dash afterimages
    const ghostGeo = new THREE.CapsuleGeometry(0.32, 1.2, 3, 8);
    ghostGeo.translate(0, 1.0, 0);
    for (let i = 0; i < 3; i++) {
      const g = new THREE.Mesh(
        ghostGeo,
        new THREE.MeshBasicMaterial({
          color: 0x22e6ff,
          transparent: true,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          toneMapped: false,
        }),
      );
      g.visible = false;
      scene.add(g);
      this.ghosts.push(g);
    }
  }

  get airborne(): boolean {
    return this.y > 0.45;
  }
  get dashing(): boolean {
    return this.dashT > 0;
  }
  get staggered(): boolean {
    return this.hurtT > 0;
  }
  get slashing(): boolean {
    return this.slashT > 0;
  }
  get comboIndex(): number {
    return this.comboIdx;
  }
  get severanceActive(): boolean {
    return this.ultPhase > 0;
  }

  reset(): void {
    this.pos.set(0, 0, 6);
    this.vel.set(0, 0, 0);
    this.yaw = Math.PI;
    this.prevYaw = this.yaw;
    this.hp = MAX_HP;
    this.posture = 0;
    this.dead = false;
    this.guarding = false;
    this.dashT = this.dashCd = this.airT = this.slashT = this.hurtT = this.lockT = 0;
    this.y = 0;
    this.plungeQueued = false;
    this.slashFired = true;
    this.comboIdx = 0;
    this.parryFlash = 0;
    this.shockCd = this.whirlCd = this.whirlT = this.shockT = 0;
    this.ultPhase = 0;
    this.ultT = 0;
    this.model.root.visible = true;
    this.model.trail.reset();
  }

  /**
   * @param camYaw   camera heading: WASD is relative to it (W = camera forward)
   * @param lockYaw  yaw toward the locked target, or null when free
   * @param stance   active stance index (blade color / deflect window)
   * @param tryDeathblow engine hook: returns true if LMB was consumed by a deathblow
   */
  update(dt: number, input: Input, camYaw: number, lockYaw: number | null, stance: number, tryDeathblow: () => boolean): void {
    this.time += dt;
    this.dashCd -= dt;
    this.comboWindow -= dt;
    this.postureIdle += dt;
    this.parryFlash = Math.max(0, this.parryFlash - dt * 4);
    if (this.hurtT > 0) this.hurtT -= dt;
    if (this.lockT > 0) this.lockT -= dt;
    this.shockCd = Math.max(0, this.shockCd - dt);
    this.whirlCd = Math.max(0, this.whirlCd - dt);
    if (this.shockT > 0) this.shockT -= dt;
    if (this.ultPhase === 2) {
      this.ultT -= dt;
      if (this.ultT <= 0) this.ultPhase = 0;
    }

    if (this.dead) {
      this.vel.multiplyScalar(Math.exp(-dt * 6));
      this.updateVisuals(dt, stance);
      return;
    }

    const canAct = this.hurtT <= 0 && this.lockT <= 0 && this.ultPhase === 0;

    // --- camera-relative movement intent
    let fwd = 0;
    let strafe = 0;
    if (input.anyDown('KeyW', 'ArrowUp')) fwd += 1;
    if (input.anyDown('KeyS', 'ArrowDown')) fwd -= 1;
    if (input.anyDown('KeyA', 'ArrowLeft')) strafe -= 1;
    if (input.anyDown('KeyD', 'ArrowRight')) strafe += 1;
    const fx = Math.sin(camYaw);
    const fz = Math.cos(camYaw);
    // right vector of forward (sin, cos) is (-cos, sin)
    let mx = fx * fwd - fz * strafe;
    let mz = fz * fwd + fx * strafe;
    const ml = Math.hypot(mx, mz);
    if (ml > 0) {
      mx /= ml;
      mz /= ml;
    }

    // --- guard / deflect (Right-Click): ALWAYS cancels slash wind-up / recovery instantly
    const wantGuard = canAct && input.isDown('Mouse2') && this.dashT <= 0;
    if (wantGuard && (this.slashT > 0 || this.whirlT > 0)) {
      this.slashT = 0;
      this.slashFired = true;
      this.whirlT = 0;
      this.comboWindow = 0;
    }
    if (wantGuard && !this.guarding) {
      // anti-mash: re-pressing quickly shrinks the perfect-deflect window
      this.deflectPenalty = this.time - this.lastGuardPress < 0.38 ? Math.min(0.7, this.deflectPenalty + 0.35) : 0;
      this.guardStart = this.time;
      this.lastGuardPress = this.time;
      if (lockYaw === null) this.yaw = camYaw;
    }
    this.guarding = wantGuard;

    // --- dash (Shift)
    if (canAct && this.dashCd <= 0 && input.consumeAny(['ShiftLeft', 'ShiftRight'], 0.12)) {
      if (ml > 0) this.dashDir.set(mx, mz);
      else this.dashDir.set(Math.sin(this.yaw), Math.cos(this.yaw));
      this.dashT = DASH_TIME;
      this.dashCd = DASH_COOLDOWN;
      this.slashT = 0;
      this.guarding = false;
      for (let i = 0; i < 3; i++) this.ghostT[i] = -i * 0.05;
      this.onDash();
    }

    // --- abilities: R Cytokine Shockwave, C Phage Whirlwind, X Phage Severance
    if (canAct && this.dashT <= 0 && !this.guarding) {
      if (this.shockCd <= 0 && input.consume('KeyR', 0.15)) {
        this.shockCd = SHOCKWAVE_COOLDOWN;
        this.shockT = SHOCK_POSE_TIME;
        this.slashT = 0;
        this.onShockwave(this.pos.x, this.pos.z);
      } else if (this.whirlCd <= 0 && this.airT <= 0 && input.consume('KeyC', 0.15)) {
        this.whirlCd = WHIRL_COOLDOWN;
        this.whirlT = WHIRL_TIME;
        this.whirlHits = 0;
        this.slashT = 0;
        if (lockYaw !== null) this.yaw = lockYaw;
        this.onWhirl();
      } else if (input.peek('KeyX', 0.4) && this.onSeveranceRequest()) {
        input.consume('KeyX', 1);
        this.slashT = this.whirlT = 0;
        this.ultPhase = 1;
        this.vel.set(0, 0, 0);
      }
    }

    // --- jump (Space)
    if (canAct && this.airT <= 0 && this.dashT <= 0 && input.consume('Space', 0.12)) {
      this.airT = JUMP_TIME;
      this.onJump();
    }

    // --- slash / plunge / deathblow (Left-Click)
    if (canAct && input.peek('Mouse0', 0.2)) {
      if (tryDeathblow()) {
        input.consume('Mouse0', 1);
      } else if (this.airborne) {
        if (!this.plungeQueued) {
          this.plungeQueued = true;
          this.airT = Math.min(this.airT, 0.16); // slam down fast
        }
        input.consume('Mouse0', 1);
      } else if (this.dashT <= 0 && !this.guarding && this.whirlT <= 0 && (this.slashT <= 0 || this.slashT < this.slashDur * 0.3)) {
        input.consume('Mouse0', 1);
        // attack toward the lock target, else where the camera looks
        this.yaw = lockYaw ?? camYaw;
        this.startSlash(stance);
      }
    }

    // --- velocity
    let speed = MOVE_SPEED;
    if (this.guarding) speed = GUARD_SPEED;
    if (this.slashT > 0) speed *= 0.35;
    if (this.whirlT > 0) speed *= 0.55;
    if (!canAct) speed = 0;
    if (this.dashT > 0) {
      this.dashT -= dt;
      this.vel.set(this.dashDir.x * DASH_SPEED, 0, this.dashDir.y * DASH_SPEED);
    } else {
      const k = 1 - Math.exp(-dt * (ml > 0 ? 14 : 10));
      this.vel.x += (mx * speed - this.vel.x) * k;
      this.vel.z += (mz * speed - this.vel.z) * k;
    }
    this.pos.addScaledVector(this.vel, dt);

    // arena wall
    const r = Math.hypot(this.pos.x, this.pos.z);
    const maxR = ARENA_RADIUS - 0.9;
    if (r > maxR) {
      this.pos.x *= maxR / r;
      this.pos.z *= maxR / r;
    }

    // --- jump arc
    if (this.airT > 0) {
      this.airT -= dt;
      const k = clamp(1 - this.airT / JUMP_TIME, 0, 1);
      this.y = this.plungeQueued ? Math.max(0, this.y - dt * 22) : Math.sin(k * Math.PI) * JUMP_HEIGHT;
      if (this.airT <= 0) {
        this.y = 0;
        if (this.plungeQueued) {
          this.plungeQueued = false;
          this.onPlunge(this.pos.x, this.pos.z);
        }
      }
    }

    // --- facing: lock target > combat (camera) > run direction
    let targetYaw = this.yaw;
    if (lockYaw !== null) targetYaw = lockYaw;
    else if (this.slashT > 0 || this.guarding) targetYaw = this.yaw;
    else if (this.dashT > 0) targetYaw = Math.atan2(this.dashDir.x, this.dashDir.y);
    else if (ml > 0) targetYaw = Math.atan2(mx, mz);
    const turn = this.slashT > 0 ? 10 : 14;
    this.yaw += angleDiff(this.yaw, targetYaw) * (1 - Math.exp(-dt * turn));

    // --- slash timeline
    if (this.slashT > 0) {
      this.slashT -= dt;
      const prog = 1 - this.slashT / this.slashDur;
      if (!this.slashFired && prog >= STANCES[this.slashStance].activeAt) {
        this.slashFired = true;
        this.onSlash({ x: this.pos.x, z: this.pos.z, yaw: this.yaw, stance: this.slashStance, combo: this.comboIdx, id: this.slashSeq, kind: 'slash' });
      }
      if (this.slashT <= 0) this.comboWindow = 0.45;
    }

    // --- Phage Whirlwind: two 360° cuts during the double spin
    if (this.whirlT > 0) {
      this.whirlT -= dt;
      const prog = 1 - this.whirlT / WHIRL_TIME;
      const due = prog >= 0.75 ? 2 : prog >= 0.3 ? 1 : 0;
      while (this.whirlHits < due) {
        this.whirlHits++;
        this.slashSeq++;
        this.onSlash({
          x: this.pos.x,
          z: this.pos.z,
          yaw: this.yaw,
          stance,
          combo: this.whirlHits,
          id: this.slashSeq,
          kind: 'whirl',
          arc: Math.PI * 2,
          range: 4.4,
          mul: 0.9,
        });
      }
    }

    // --- posture recovery (slower at low HP, paused while guarding)
    if (!this.guarding && this.postureIdle > 0.9) {
      this.posture = Math.max(0, this.posture - dt * 22 * (0.45 + 0.55 * (this.hp / MAX_HP)));
    }

    this.updateVisuals(dt, stance);
  }

  private startSlash(stance: number): void {
    const s = STANCES[stance];
    this.comboIdx = this.comboWindow > 0 || this.slashT > 0 ? (this.comboIdx + 1) % s.comboLen : 0;
    this.slashStance = stance;
    this.slashDur = s.dur * (this.comboIdx === s.comboLen - 1 ? 1.25 : 1);
    this.slashT = this.slashDur;
    this.slashFired = false;
    this.slashSeq++;
    this.vel.x += Math.sin(this.yaw) * s.lunge;
    this.vel.z += Math.cos(this.yaw) * s.lunge;
  }

  /** Resolve an attack landing on the player. Pure game logic; feedback is the engine's job. */
  resolve(kind: AttackKind, srcX: number, srcZ: number, hpDmg: number, postureDmg: number, stance: number): Outcome {
    if (this.dead) return 'evade';
    const tx = srcX - this.pos.x;
    const tz = srcZ - this.pos.z;
    const tl = Math.hypot(tx, tz) || 1;

    if (this.dashT > 0) {
      if (kind === 'thrust') {
        const dot = (this.dashDir.x * tx + this.dashDir.y * tz) / tl;
        if (dot > 0.45) return 'mikiri';
      }
      return 'evade';
    }
    if (kind === 'sweep') {
      if (this.airborne) return 'evade';
      return this.takeHit(hpDmg, postureDmg, tx / tl, tz / tl);
    }
    if (kind === 'thrust') {
      // Perilous: unblockable. Jumping does not save you from a thrust.
      return this.takeHit(hpDmg, postureDmg, tx / tl, tz / tl);
    }
    if (kind === 'bolt' && this.y > 1.3) return 'evade';

    if (this.guarding) {
      const facing = (Math.sin(this.yaw) * tx + Math.cos(this.yaw) * tz) / tl;
      if (facing > GUARD_ARC_COS) {
        const window = STANCES[stance].deflectWindow * (1 - this.deflectPenalty);
        if (this.time - this.guardStart <= window) {
          this.posture = Math.min(MAX_POSTURE - 1, this.posture + postureDmg * 0.12);
          this.postureIdle = 0;
          this.parryFlash = 1;
          return 'deflect';
        }
        this.posture += postureDmg;
        this.postureIdle = 0;
        this.parryFlash = 0.35;
        if (this.posture >= MAX_POSTURE) {
          this.posture = MAX_POSTURE * 0.5;
          this.hp -= hpDmg * 0.5;
          this.hurtT = 1.0;
          this.guarding = false;
          if (this.hp <= 0) this.die();
          return 'guardbreak';
        }
        return 'guard';
      }
    }
    return this.takeHit(hpDmg, postureDmg, tx / tl, tz / tl);
  }

  private takeHit(hpDmg: number, postureDmg: number, dirX: number, dirZ: number): Outcome {
    this.hp -= hpDmg;
    this.posture = Math.min(MAX_POSTURE - 1, this.posture + postureDmg * 0.4);
    this.postureIdle = 0;
    this.hurtT = 0.22;
    this.slashT = 0;
    this.vel.x -= dirX * 9;
    this.vel.z -= dirZ * 9;
    if (this.hp <= 0) this.die();
    return 'hit';
  }

  private die(): void {
    this.hp = 0;
    this.dead = true;
    this.guarding = false;
  }

  heal(amount: number): void {
    this.hp = Math.min(MAX_HP, this.hp + amount);
  }

  /** End of the slow-mo raise: unleash the 360° Triple-Helix Crescent. */
  releaseSeverance(stance: number): void {
    this.ultPhase = 2;
    this.ultT = SEVERANCE_SPIN_TIME;
    this.slashSeq++;
    this.onSlash({
      x: this.pos.x,
      z: this.pos.z,
      yaw: this.yaw,
      stance,
      combo: 0,
      id: this.slashSeq,
      kind: 'severance',
      arc: Math.PI * 2,
      range: 12,
      mul: 1,
      trueDamage: true,
    });
  }

  /** Snap next to a target for a deathblow. */
  lungeTo(x: number, z: number, standoff: number): void {
    const dx = x - this.pos.x;
    const dz = z - this.pos.z;
    const d = Math.hypot(dx, dz) || 1;
    if (d > standoff) {
      this.pos.x = x - (dx / d) * standoff;
      this.pos.z = z - (dz / d) * standoff;
    }
    this.yaw = Math.atan2(dx, dz);
    this.vel.set(0, 0, 0);
    this.lockT = 0.3;
    // play the cleave as the execution swing
    this.comboIdx = 1;
    this.slashDur = 0.3;
    this.slashT = 0.3;
    this.slashFired = true;
  }

  private updateVisuals(dt: number, stance: number): void {
    const m = this.model;
    m.root.position.set(this.pos.x, this.y, this.pos.z);
    m.root.rotation.y = this.yaw;
    const speed = Math.hypot(this.vel.x, this.vel.z);
    const fwd = speed > 0.1 ? (Math.sin(this.yaw) * this.vel.x + Math.cos(this.yaw) * this.vel.z) / speed : 0;
    const turnRate = dt > 0 ? angleDiff(this.prevYaw, this.yaw) / dt : 0;
    this.prevYaw = this.yaw;
    if (this.ultPhase > 0) {
      // blade blazes through Cyan -> Amber -> Emerald
      const h = (this.time * 6) % 3;
      const a = Math.floor(h);
      this.stanceCol.copy(this.triCol[a]).lerp(this.triCol[(a + 1) % 3], h - a);
    } else {
      this.stanceCol.setHex(STANCE_COLORS[stance]);
    }
    m.animate({
      whirl: this.whirlT > 0 ? 1 - this.whirlT / WHIRL_TIME : -1,
      shock: this.shockT > 0 ? 1 - this.shockT / SHOCK_POSE_TIME : -1,
      ultRaise: this.ultPhase === 1,
      ultSpin: this.ultPhase === 2 ? 1 - this.ultT / SEVERANCE_SPIN_TIME : -1,
      dt,
      t: this.time,
      speed,
      fwd,
      dashing: this.dashT > 0,
      y: this.y,
      guarding: this.guarding,
      slash: this.slashT > 0 ? 1 - this.slashT / this.slashDur : -1,
      combo: this.comboIdx,
      hurt: this.hurtT > 0,
      parryFlash: this.parryFlash,
      dead: this.dead,
      stanceColor: this.stanceCol,
      turnRate,
    });

    this.light.intensity = 9 + (this.hurtT > 0 ? 30 : 0) + this.parryFlash * 25;
    this.light.color.setHex(this.hurtT > 0 ? 0xff3355 : this.parryFlash > 0.5 ? 0xffd34d : 0x40e8ff);

    this.shadow.position.set(this.pos.x, 0.03, this.pos.z);
    this.shadow.scale.setScalar(1 - Math.min(0.6, this.y / 4));

    for (let i = 0; i < 3; i++) {
      const g = this.ghosts[i];
      if (this.dashT > 0 && this.ghostT[i] <= 0) {
        this.ghostT[i] += dt;
        if (this.ghostT[i] > 0) {
          g.visible = true;
          g.position.set(this.pos.x, this.y, this.pos.z);
          g.rotation.y = this.yaw;
          (g.material as THREE.MeshBasicMaterial).color.copy(this.stanceCol);
          this.ghostT[i] = 0.0001;
        }
      } else if (this.ghostT[i] > 0) {
        this.ghostT[i] += dt;
        const k = this.ghostT[i] / 0.35;
        (g.material as THREE.MeshBasicMaterial).opacity = Math.max(0, 0.5 * (1 - k));
        g.scale.setScalar(1 + k * 0.25);
        if (k >= 1) {
          g.visible = false;
          this.ghostT[i] = 0;
        }
      }
    }
  }

  /** World-space point in front of the player (for FX). */
  front(dist: number): THREE.Vector3 {
    return this.tmp.set(this.pos.x + Math.sin(this.yaw) * dist, this.y + 1, this.pos.z + Math.cos(this.yaw) * dist);
  }

  notePostureHit(): void {
    this.postureIdle = 0;
  }
}
