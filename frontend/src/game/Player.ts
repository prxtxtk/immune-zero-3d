import * as THREE from 'three';
import type { Input } from './Input';
import { PlayerModel } from './Models';
import { STANCES } from './Weapons';
import { ARENA_RADIUS, STANCE_COLORS, angleDiff, clamp, type AttackKind, type Outcome } from './types';

const MOVE_SPEED = 8.0;
/** Sprint: after ~0.7 s of uninterrupted running the T-Cell opens up into a faster stride. */
const SPRINT_SPEED = 10.6;
const SPRINT_AFTER = 0.7;
const GUARD_SPEED = 3.2;
const DASH_SPEED = 25;
/** Iai Flash (hold LMB, release): charge time, dash distance/time. */
export const IAI_CHARGE = 0.42;
const IAI_TIME = 0.14;
const IAI_DIST = 7.5;
/** Iai Flash is a finisher, not a spam button. */
export const IAI_COOLDOWN = 3.5;
/** Cytokine Flask (G): charges, refill time per charge, HP restored, drink duration, when it lands. */
export const HEAL_MAX = 2;
export const HEAL_RECHARGE = 20;
const HEAL_AMOUNT = 35;
const HEAL_TIME = 0.75;
const HEAL_APPLY_AT = 0.45;
/** Riposte: window after a perfect deflect where the next slash hits much harder. */
export const RIPOSTE_WINDOW = 1.1;
const DASH_TIME = 0.2; // i-frames (CLAUDE.md §5)
const DASH_COOLDOWN = 0.6;
const JUMP_TIME = 0.45; // airtime
const JUMP_HEIGHT = 2.1;
const MAX_HP = 100;
const MAX_POSTURE = 100;
/** cos(100°): a HELD guard covers a 200° frontal arc (a perfect deflect works from any side). */
const GUARD_ARC_COS = Math.cos((100 * Math.PI) / 180);
/** A tap keeps the guard up at least this long, so the full deflect window is always live. */
// Must cover the widest deflect window (Emerald 0.34 s): if the guard drops before the window ends,
// a correctly-timed early tap becomes a plain hit. Spam is policed by the mash-press rule instead.
const GUARD_TAP_HOLD = 0.36;
/** After taking a hit: brief invulnerability so stacked swings can't chain-kill. */
const HIT_IFRAMES = 0.45;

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
  /** Iai Flash dash-cut (engine draws the light line + impact frame) */
  iai?: { x0: number; z0: number; x1: number; z1: number };
  /** riposte-empowered slash (landed inside the post-deflect window) */
  riposte?: boolean;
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
  /** guard stays up this long after a press even if the button was already released (tap = parry) */
  private guardHoldT = 0;
  /** did the current guard press make contact (deflect / block)? */
  private lastPressContact = false;
  /** was the last guard press a mash press (sticky until a calm gap) */
  private lastPressMash = false;
  /** post-hit invulnerability remaining */
  private hitIFrameT = 0;
  /** Iai Flash cooldown remaining (s) */
  iaiCd = 0;
  // Cytokine Flask
  healCharges = HEAL_MAX;
  /** seconds accumulated toward the next charge */
  healRefillT = 0;
  private healT = 0;
  private healApplied = false;
  onHeal: (amount: number) => void = () => {};
  onHealStart: () => void = () => {};
  onHealDenied: (reason: 'empty' | 'full') => void = () => {};
  onHealRecharged: () => void = () => {};
  get healing(): boolean {
    return this.healT > 0;
  }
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
  // movement feel
  private runT = 0;
  sprinting = false;
  private stepT = 0;
  private bank = 0;
  /** true while the ultimate's blink-cuts are posing (suppresses the raise pose) */
  private ultCutting = false;
  // Iai Flash
  private lmbHoldT = 0;
  private iaiReadyFired = false;
  private iaiT = 0;
  private readonly iaiFrom = new THREE.Vector2();
  private readonly iaiDir = new THREE.Vector2();
  /** 0..1 charge glow for the blade while holding LMB */
  iaiCharge = 0;
  /** seconds left in the post-deflect Riposte window */
  riposteT = 0;
  onIaiReady: () => void = () => {};
  onFootstep: (x: number, z: number, heavy: boolean) => void = () => {};
  onLand: (x: number, z: number) => void = () => {};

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
    return this.dashT > 0 || this.iaiT > 0;
  }
  get iaiActive(): boolean {
    return this.iaiT > 0;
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
    this.runT = this.stepT = this.bank = 0;
    this.sprinting = this.ultCutting = false;
    this.lmbHoldT = this.iaiT = this.iaiCharge = this.riposteT = 0;
    this.guardHoldT = this.deflectPenalty = this.hitIFrameT = this.iaiCd = 0;
    this.healCharges = HEAL_MAX;
    this.healRefillT = this.healT = 0;
    this.healApplied = false;
    this.lastPressContact = this.lastPressMash = false;
    this.iaiReadyFired = false;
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
    this.riposteT = Math.max(0, this.riposteT - dt);
    this.hitIFrameT = Math.max(0, this.hitIFrameT - dt);
    this.iaiCd = Math.max(0, this.iaiCd - dt);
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

    // --- Cytokine Flask: charges refill over time (one at a time)
    if (this.healCharges < HEAL_MAX) {
      this.healRefillT += dt;
      if (this.healRefillT >= HEAL_RECHARGE) {
        this.healRefillT = 0;
        this.healCharges++;
        this.onHealRecharged();
      }
    } else {
      this.healRefillT = 0;
    }
    // drinking: a committed 0.75 s (slow walk only); the HP lands partway through
    if (this.healT > 0) {
      this.healT -= dt;
      if (!this.healApplied && HEAL_TIME - this.healT >= HEAL_APPLY_AT) {
        this.healApplied = true;
        const before = this.hp;
        this.hp = Math.min(MAX_HP, this.hp + HEAL_AMOUNT);
        this.onHeal(this.hp - before);
      }
    }

    const canAct = this.hurtT <= 0 && this.lockT <= 0 && this.ultPhase === 0 && this.healT <= 0;

    // --- G: drink (not mid-dash, not while guarding; a full-health press doesn't waste a charge)
    if (canAct && this.dashT <= 0 && this.iaiT <= 0 && !this.guarding && input.consume('KeyG', 0.15)) {
      if (this.healCharges <= 0) this.onHealDenied('empty');
      else if (this.hp >= MAX_HP) this.onHealDenied('full');
      else {
        this.healCharges--;
        this.healT = HEAL_TIME;
        this.healApplied = false;
        this.slashT = 0;
        this.lmbHoldT = 0;
        this.iaiCharge = 0;
        this.onHealStart();
      }
    }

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

    // --- guard / deflect (Right-Click): ALWAYS cancels slash wind-up / recovery instantly.
    // A *press* is read from the input buffer (not just "is it held this frame"), so a crisp tap that
    // goes down and up between two frames still opens a full deflect window: the guard is held for at
    // least GUARD_TAP_HOLD after every press, even if the button is already released.
    this.guardHoldT = Math.max(0, this.guardHoldT - dt);
    const pressed = canAct && this.dashT <= 0 && input.consume('Mouse2', 0.15);
    if (pressed) this.guardHoldT = GUARD_TAP_HOLD;
    const wantGuard = canAct && this.dashT <= 0 && (input.isDown('Mouse2') || this.guardHoldT > 0);
    if (wantGuard && (this.slashT > 0 || this.whirlT > 0)) {
      this.slashT = 0;
      this.slashFired = true;
      this.whirlT = 0;
      this.comboWindow = 0;
    }
    if (pressed || (wantGuard && !this.guarding)) {
      // fair anti-mash: only a re-press after a *whiffed* press (nothing deflected or blocked) shrinks
      // the window — rapid correct deflects (kunai volleys, flurries) are never punished
      // a re-press within 0.55 s of a press that met NOTHING is a mash press: its window is cut to 25%.
      // Once you whiff, spam stays penalised until you stop for half a second; a reader's presses each
      // meet an attack (deflect or block), so rhythm deflects (kunai volleys, flurries) keep full windows.
      // Mash mode is sticky: once in it, a lucky deflect doesn't clear it — only a calm 0.55 s gap does.
      const quick = this.time - this.lastGuardPress < 0.45;
      const mash = quick && (!this.lastPressContact || this.lastPressMash);
      this.deflectPenalty = mash ? 0.6 : 0; // mash press keeps 40% of the window
      this.lastPressMash = mash;
      this.lastPressContact = false;
      this.guardStart = this.time;
      this.lastGuardPress = this.time;
      this.yaw = lockYaw ?? camYaw; // snap the guard to the threat immediately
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
      this.guardHoldT = 0;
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

    // a tap-held guard (button already released) yields instantly to an attack: deflect → riposte flows
    if (this.guarding && !input.isDown('Mouse2') && input.peek('Mouse0', 0.2)) {
      this.guardHoldT = 0;
      this.guarding = false;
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
      } else if (this.dashT <= 0 && this.iaiT <= 0 && !this.guarding && this.whirlT <= 0 && (this.slashT <= 0 || this.slashT < this.slashDur * 0.3)) {
        input.consume('Mouse0', 1);
        // attack toward the lock target, else where the camera looks
        this.yaw = lockYaw ?? camYaw;
        this.startSlash(stance);
      }
    }

    // --- Iai Flash: keep holding LMB after a slash to charge, release to dash-cut through the line
    const holding = input.isDown('Mouse0') && canAct && !this.airborne && !this.guarding && this.dashT <= 0 && this.iaiT <= 0 && this.iaiCd <= 0;
    if (holding) {
      this.lmbHoldT += dt;
      this.iaiCharge = Math.min(1, Math.max(0, (this.lmbHoldT - 0.12) / (IAI_CHARGE - 0.12)));
      if (this.lmbHoldT >= IAI_CHARGE && !this.iaiReadyFired) {
        this.iaiReadyFired = true;
        this.onIaiReady();
      }
    } else {
      if (this.lmbHoldT >= IAI_CHARGE && canAct && !this.airborne && this.dashT <= 0 && this.iaiT <= 0) this.startIai(lockYaw ?? camYaw);
      this.lmbHoldT = 0;
      this.iaiCharge = 0;
      this.iaiReadyFired = false;
    }

    // --- velocity: sprint ramps in after a short uninterrupted run
    const freeRun = ml > 0 && canAct && !this.guarding && this.slashT <= 0 && this.whirlT <= 0 && this.lmbHoldT < 0.12;
    this.runT = freeRun ? this.runT + dt : 0;
    this.sprinting = this.runT > SPRINT_AFTER;
    let speed = this.sprinting ? MOVE_SPEED + (SPRINT_SPEED - MOVE_SPEED) * Math.min(1, (this.runT - SPRINT_AFTER) / 0.35) : MOVE_SPEED;
    if (this.guarding) speed = GUARD_SPEED;
    if (this.slashT > 0) speed *= 0.35;
    if (this.whirlT > 0) speed *= 0.55;
    if (this.lmbHoldT > 0.12) speed *= 0.4; // planted while drawing the Iai
    if (!canAct) speed = this.healT > 0 && this.hurtT <= 0 && this.lockT <= 0 ? GUARD_SPEED * 0.7 : 0; // drinking: slow walk
    if (this.iaiT > 0) {
      // Iai Flash: near-instant straight-line dash, i-frames, cut emitted on arrival
      this.iaiT -= dt;
      const v = IAI_DIST / IAI_TIME;
      this.vel.set(this.iaiDir.x * v, 0, this.iaiDir.y * v);
      if (this.iaiT <= 0) this.finishIai(stance);
    } else if (this.dashT > 0) {
      // front-loaded burst that eases out (snappier start, controllable stop)
      const k = Math.max(0, this.dashT) / DASH_TIME;
      const v = DASH_SPEED * (0.45 + 0.95 * k);
      this.dashT -= dt;
      this.vel.set(this.dashDir.x * v, 0, this.dashDir.y * v);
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
        } else {
          this.onLand(this.pos.x, this.pos.z);
        }
      }
    }

    // --- footfalls (dust puffs; heavier while sprinting)
    const groundSpeed = Math.hypot(this.vel.x, this.vel.z);
    if (this.y <= 0.01 && groundSpeed > 3 && this.dashT <= 0 && this.iaiT <= 0) {
      this.stepT -= dt * (groundSpeed / 8);
      if (this.stepT <= 0) {
        this.stepT = 0.33;
        this.onFootstep(this.pos.x, this.pos.z, this.sprinting);
      }
    }

    // --- facing: lock target > combat (camera) > run direction
    let targetYaw = this.yaw;
    if (this.iaiT > 0) targetYaw = Math.atan2(this.iaiDir.x, this.iaiDir.y);
    else if (lockYaw !== null) targetYaw = lockYaw;
    else if (this.slashT > 0 || this.guarding) targetYaw = this.yaw;
    else if (this.dashT > 0) targetYaw = Math.atan2(this.dashDir.x, this.dashDir.y);
    else if (ml > 0) targetYaw = Math.atan2(mx, mz);
    const turn = this.slashT > 0 ? 10 : this.sprinting ? 9 : 14; // sprint turns carve wider arcs
    this.yaw += angleDiff(this.yaw, targetYaw) * (1 - Math.exp(-dt * turn));

    // --- slash timeline
    if (this.slashT > 0) {
      this.slashT -= dt;
      const prog = 1 - this.slashT / this.slashDur;
      if (!this.slashFired && prog >= STANCES[this.slashStance].activeAt) {
        this.slashFired = true;
        // Riposte: the first slash after a perfect deflect lands with +70% HP/posture
        const riposte = this.riposteT > 0;
        if (riposte) this.riposteT = 0;
        this.onSlash({
          x: this.pos.x,
          z: this.pos.z,
          yaw: this.yaw,
          stance: this.slashStance,
          combo: this.comboIdx,
          id: this.slashSeq,
          kind: 'slash',
          mul: riposte ? 1.7 : undefined,
          riposte: riposte || undefined,
        });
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

  /** Iai Flash: commit to a straight-line dash-cut along `yaw`. */
  private startIai(yaw: number): void {
    this.iaiDir.set(Math.sin(yaw), Math.cos(yaw));
    this.iaiFrom.set(this.pos.x, this.pos.z);
    this.iaiT = IAI_TIME;
    this.iaiCd = IAI_COOLDOWN;
    this.yaw = yaw;
    this.slashT = 0;
    this.slashFired = true;
    this.comboWindow = 0;
    for (let i = 0; i < 3; i++) this.ghostT[i] = -i * 0.03;
    this.onDash();
  }

  /** Arrival: one wide true-line cut covering the whole path (+ finisher pose). */
  private finishIai(stance: number): void {
    this.iaiT = 0;
    this.vel.multiplyScalar(0.15);
    const x0 = this.iaiFrom.x;
    const z0 = this.iaiFrom.y;
    const x1 = this.pos.x;
    const z1 = this.pos.z;
    const len = Math.hypot(x1 - x0, z1 - z0);
    this.slashSeq++;
    // anchored just behind the start point: a narrow wedge along the dash covers the whole path
    this.onSlash({
      x: x0 - this.iaiDir.x * 1.5,
      z: z0 - this.iaiDir.y * 1.5,
      yaw: Math.atan2(this.iaiDir.x, this.iaiDir.y),
      stance,
      combo: STANCES[stance].comboLen - 1,
      id: this.slashSeq,
      kind: 'slash',
      range: len + 3.2,
      arc: 0.5,
      mul: 2.1,
      iai: { x0, z0, x1, z1 },
    });
    // follow-through pose
    this.comboIdx = 2;
    this.slashStance = stance;
    this.slashDur = 0.3;
    this.slashT = 0.12;
    this.slashFired = true;
  }

  /** Resolve an attack landing on the player. Pure game logic; feedback is the engine's job. */
  resolve(kind: AttackKind, srcX: number, srcZ: number, hpDmg: number, postureDmg: number, stance: number): Outcome {
    if (this.dead) return 'evade';
    // i-frames while locked in our own Lysis Deathblow or the Phage Severance charge/release
    if (this.lockT > 0 || this.ultPhase > 0 || this.iaiT > 0) return 'evade';
    // post-hit invulnerability (not for ground hazards / the Nova, which are about positioning)
    if (this.hitIFrameT > 0 && kind !== 'nova') return 'evade';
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
    if (kind === 'nova') return this.takeHit(hpDmg, postureDmg, tx / tl, tz / tl);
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
      // perfect deflect: correct timing wins from ANY side (the blade whips round to meet it) —
      // blink-behind attacks are a timing test, not a camera-angle lottery
      const window = STANCES[stance].deflectWindow * (1 - this.deflectPenalty);
      if (this.time - this.guardStart <= window) {
        this.posture = Math.min(MAX_POSTURE - 1, this.posture + postureDmg * 0.12);
        this.postureIdle = 0;
        this.parryFlash = 1;
        this.lastPressContact = true;
        this.deflectPenalty = 0;
        this.yaw = Math.atan2(tx, tz);
        return 'deflect';
      }
      const facing = (Math.sin(this.yaw) * tx + Math.cos(this.yaw) * tz) / tl;
      if (facing > GUARD_ARC_COS) {
        // a block is NOT "contact" for the anti-mash rule — only a real deflect proves the read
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
    this.guardHoldT = 0;
    this.hitIFrameT = HIT_IFRAMES;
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
    this.ultCutting = false;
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

  /**
   * Thousand-Cut Lysis: teleport to the end of a cut and freeze in its follow-through pose
   * (the engine drives the sequence while the world is time-frozen).
   */
  ultCutTo(x: number, z: number, yaw: number, cut: number): void {
    this.pos.x = x;
    this.pos.z = z;
    this.yaw = yaw;
    this.prevYaw = yaw;
    this.vel.set(0, 0, 0);
    this.ultCutting = true;
    this.comboIdx = cut % 3;
    this.slashDur = 0.3;
    this.slashT = 0.3 * 0.18; // late follow-through: blade fully extended
    this.slashFired = true;
    for (let i = 0; i < 3; i++) this.ghostT[i] = 0;
  }

  /** Sundering Sun: hover above the target with the blade raised overhead. */
  ultHover(x: number, z: number, y: number, yaw: number): void {
    this.pos.x = x;
    this.pos.z = z;
    this.y = y;
    this.yaw = yaw;
    this.prevYaw = yaw;
    this.vel.set(0, 0, 0);
    this.slashT = 0;
    this.ultCutting = false; // raise pose
  }

  /** Strike a pose at the centre for the sheathe beat. */
  ultSheathePose(x: number, z: number, yaw: number): void {
    this.pos.x = x;
    this.pos.z = z;
    this.yaw = yaw;
    this.prevYaw = yaw;
    this.slashT = 0;
    this.ultCutting = false;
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
      ultRaise: this.ultPhase === 1 && !this.ultCutting,
      ultSpin: this.ultPhase === 2 ? 1 - this.ultT / SEVERANCE_SPIN_TIME : -1,
      dt,
      t: this.time,
      speed,
      fwd,
      dashing: this.dashT > 0 || this.iaiT > 0,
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

    // bank into turns while running (rolls about the forward axis; stronger at sprint)
    const moving = speed > 1 && this.slashT <= 0 && this.y < 0.05;
    const bankTarget = moving ? clamp(-turnRate * 0.045 * Math.min(1, speed / 8), -0.3, 0.3) : 0;
    this.bank += (bankTarget - this.bank) * (1 - Math.exp(-dt * 10));
    m.root.rotation.z = this.bank;

    this.light.intensity = 9 + (this.hurtT > 0 ? 30 : 0) + this.parryFlash * 25 + this.iaiCharge * 22 + (this.riposteT > 0 ? 14 : 0);
    if (this.hurtT > 0) this.light.color.setHex(0xff3355);
    else if (this.parryFlash > 0.5 || this.riposteT > 0) this.light.color.setHex(0xffd34d);
    else if (this.iaiCharge > 0) this.light.color.copy(this.stanceCol);
    else this.light.color.setHex(0x40e8ff);

    // contact shadow + stance ring stay on the ground while jumping
    m.ground.position.set(this.pos.x, 0, this.pos.z);
    m.ground.scale.setScalar(1 - Math.min(0.6, this.y / 4));

    for (let i = 0; i < 3; i++) {
      const g = this.ghosts[i];
      if ((this.dashT > 0 || this.iaiT > 0) && this.ghostT[i] <= 0) {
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
