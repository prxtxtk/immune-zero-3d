import * as THREE from 'three';
import type { Input } from './Input';
import { STANCES } from './Weapons';
import { ARENA_RADIUS, STANCE_COLORS, angleDiff, clamp, glowMaterial, type AttackKind, type Outcome } from './types';

const MOVE_SPEED = 8.5;
const GUARD_SPEED = 3.4;
const DASH_SPEED = 25;
const DASH_TIME = 0.2; // i-frames (CLAUDE.md §5)
const DASH_COOLDOWN = 0.6;
const JUMP_TIME = 0.45; // airtime
const JUMP_HEIGHT = 2.3;
const MAX_HP = 100;
const MAX_POSTURE = 100;

export interface SlashEvent {
  x: number;
  z: number;
  yaw: number;
  stance: number;
  combo: number;
  id: number;
}

/** T-Cell Ronin: footwork, 3-hit Phage-Blade combo, deflect/guard, Mikiri dash, jump + plunge. */
export class Player {
  readonly group = new THREE.Group();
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
  /** Seconds the player is locked in a deathblow animation. */
  lockT = 0;

  /** Set by the engine each frame. */
  onSlash: (e: SlashEvent) => void = () => {};
  onPlunge: (x: number, z: number) => void = () => {};
  onDash: () => void = () => {};
  onJump: () => void = () => {};

  private readonly body: THREE.Mesh;
  private readonly blade: THREE.Mesh;
  private readonly bladeMat: THREE.MeshBasicMaterial;
  private readonly shield: THREE.Mesh;
  private readonly shieldMat: THREE.MeshBasicMaterial;
  private readonly shadow: THREE.Mesh;
  private readonly light: THREE.PointLight;
  private readonly ghosts: THREE.Mesh[] = [];
  private readonly ghostT = new Float32Array(3);
  private shieldFlash = 0;
  private readonly tmp = new THREE.Vector3();

  constructor(scene: THREE.Scene) {
    const bodyMat = glowMaterial(0.3, { color: 0x18c8f0 });
    this.body = new THREE.Mesh(new THREE.IcosahedronGeometry(0.62, 2), bodyMat);
    this.body.position.y = 0.9;
    this.group.add(this.body);

    // TCR receptor spikes
    const spikeGeo = new THREE.ConeGeometry(0.09, 0.42, 5);
    const spikeMat = glowMaterial(0.7, { color: 0x7ff0ff });
    for (let i = 0; i < 10; i++) {
      const s = new THREE.Mesh(spikeGeo, spikeMat);
      const a = (i / 10) * Math.PI * 2;
      const tilt = i % 2 ? 0.35 : -0.25;
      s.position.set(Math.cos(a) * 0.62, 0.9 + tilt * 0.8, Math.sin(a) * 0.62);
      s.lookAt(Math.cos(a) * 2, 0.9 + tilt * 3, Math.sin(a) * 2);
      s.rotateX(Math.PI / 2);
      this.group.add(s);
    }

    // Phage-Blade
    this.bladeMat = new THREE.MeshBasicMaterial({ color: 0x22e6ff, toneMapped: false });
    this.blade = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.05, 1.7), this.bladeMat);
    this.blade.position.set(0.62, 0.95, 0.75);
    this.group.add(this.blade);

    // Guard hex shield
    this.shieldMat = new THREE.MeshBasicMaterial({
      color: 0x88f4ff,
      transparent: true,
      opacity: 0.0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    this.shield = new THREE.Mesh(new THREE.CircleGeometry(0.95, 6), this.shieldMat);
    this.shield.position.set(0, 0.95, 0.85);
    this.group.add(this.shield);

    this.light = new THREE.PointLight(0x40e8ff, 10, 12, 1.6);
    this.light.position.y = 2.2;
    this.group.add(this.light);
    scene.add(this.group);

    // blob shadow stays on the ground while jumping
    this.shadow = new THREE.Mesh(
      new THREE.CircleGeometry(0.7, 24),
      new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.45, depthWrite: false }),
    );
    this.shadow.rotation.x = -Math.PI / 2;
    this.shadow.position.y = 0.03;
    scene.add(this.shadow);

    const ghostGeo = new THREE.OctahedronGeometry(0.7, 0);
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

  reset(): void {
    this.pos.set(0, 0, 6);
    this.vel.set(0, 0, 0);
    this.yaw = Math.PI;
    this.hp = MAX_HP;
    this.posture = 0;
    this.dead = false;
    this.guarding = false;
    this.dashT = this.dashCd = this.airT = this.slashT = this.hurtT = this.lockT = 0;
    this.y = 0;
    this.plungeQueued = false;
    this.slashFired = true;
    this.comboIdx = 0;
    this.group.visible = true;
    this.group.scale.setScalar(1);
  }

  /**
   * @param aimX/aimZ  world point to face (mouse ground hit or lock-on target)
   * @param stance     active stance index (blade color / deflect window)
   * @param tryDeathblow engine hook: returns true if LMB was consumed by a deathblow
   */
  update(dt: number, input: Input, aimX: number, aimZ: number, stance: number, tryDeathblow: () => boolean): void {
    this.time += dt;
    if (this.dead) {
      this.group.scale.multiplyScalar(Math.exp(-dt * 3));
      return;
    }
    this.dashCd -= dt;
    this.comboWindow -= dt;
    this.postureIdle += dt;
    this.shieldFlash = Math.max(0, this.shieldFlash - dt * 4);
    if (this.hurtT > 0) this.hurtT -= dt;
    if (this.lockT > 0) this.lockT -= dt;

    const canAct = this.hurtT <= 0 && this.lockT <= 0;

    // --- movement intent (camera looks toward -Z, so W = -Z)
    let mx = 0;
    let mz = 0;
    if (input.anyDown('KeyW', 'ArrowUp')) mz -= 1;
    if (input.anyDown('KeyS', 'ArrowDown')) mz += 1;
    if (input.anyDown('KeyA', 'ArrowLeft')) mx -= 1;
    if (input.anyDown('KeyD', 'ArrowRight')) mx += 1;
    const ml = Math.hypot(mx, mz);
    if (ml > 0) {
      mx /= ml;
      mz /= ml;
    }

    // --- guard / deflect (Right-Click)
    const wantGuard = canAct && input.isDown('Mouse2') && this.dashT <= 0;
    if (wantGuard && !this.guarding) {
      // anti-mash: re-pressing quickly shrinks the perfect-deflect window
      this.deflectPenalty = this.time - this.lastGuardPress < 0.38 ? Math.min(0.7, this.deflectPenalty + 0.35) : 0;
      this.guardStart = this.time;
      this.lastGuardPress = this.time;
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
      } else if (this.dashT <= 0 && !this.guarding && (this.slashT <= 0 || this.slashT < this.slashDur * 0.3)) {
        input.consume('Mouse0', 1);
        this.startSlash(stance);
      }
    }

    // --- velocity
    let speed = MOVE_SPEED;
    if (this.guarding) speed = GUARD_SPEED;
    if (this.slashT > 0) speed *= 0.4;
    if (!canAct) speed = 0;
    if (this.dashT > 0) {
      this.dashT -= dt;
      this.vel.set(this.dashDir.x * DASH_SPEED, 0, this.dashDir.y * DASH_SPEED);
    } else {
      const k = 1 - Math.exp(-dt * (ml > 0 ? 16 : 11));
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

    // --- facing
    if (this.dashT <= 0) {
      const target = Math.atan2(aimX - this.pos.x, aimZ - this.pos.z);
      const turn = this.slashT > 0 ? 9 : 20;
      this.yaw += angleDiff(this.yaw, target) * (1 - Math.exp(-dt * turn));
    }

    // --- slash timeline
    if (this.slashT > 0) {
      this.slashT -= dt;
      const prog = 1 - this.slashT / this.slashDur;
      if (!this.slashFired && prog >= STANCES[this.slashStance].activeAt) {
        this.slashFired = true;
        this.onSlash({ x: this.pos.x, z: this.pos.z, yaw: this.yaw, stance: this.slashStance, combo: this.comboIdx, id: this.slashSeq });
      }
      if (this.slashT <= 0) this.comboWindow = 0.45;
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
      if (facing > 0.1) {
        const window = STANCES[stance].deflectWindow * (1 - this.deflectPenalty);
        if (this.time - this.guardStart <= window) {
          this.posture = Math.min(MAX_POSTURE - 1, this.posture + postureDmg * 0.12);
          this.postureIdle = 0;
          this.shieldFlash = 1;
          return 'deflect';
        }
        this.posture += postureDmg;
        this.postureIdle = 0;
        this.shieldFlash = 0.5;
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
    this.slashT = 0;
  }

  private updateVisuals(dt: number, stance: number): void {
    this.group.position.set(this.pos.x, this.y, this.pos.z);
    this.group.rotation.y = this.yaw;
    const pulse = 1 + Math.sin(this.time * 6) * 0.03;
    this.body.scale.setScalar(this.dashT > 0 ? 0.8 : pulse);
    this.body.rotation.y += dt * 1.5;

    // blade swing animation
    this.bladeMat.color.setHex(STANCE_COLORS[stance]).multiplyScalar(2.2);
    if (this.slashT > 0) {
      const prog = 1 - this.slashT / this.slashDur;
      const side = this.comboIdx % 2 === 0 ? 1 : -1;
      const a = side * (1.3 - prog * 2.6);
      this.blade.position.set(Math.sin(a) * 0.9, 0.95, Math.cos(a) * 0.9);
      this.blade.rotation.y = a;
    } else if (this.guarding) {
      this.blade.position.set(0, 1.05, 0.8);
      this.blade.rotation.y = Math.PI / 2;
    } else {
      this.blade.position.set(0.62, 0.95, 0.6);
      this.blade.rotation.y = 0.25;
    }

    const shieldTarget = this.guarding ? 0.35 : 0;
    this.shieldMat.opacity += (Math.max(shieldTarget, this.shieldFlash) - this.shieldMat.opacity) * Math.min(1, dt * 20);
    this.shieldMat.color.setHex(this.shieldFlash > 0.6 ? 0xffd34d : 0x88f4ff).multiplyScalar(1.5);
    this.shield.visible = this.shieldMat.opacity > 0.01;

    this.light.intensity = 10 + (this.hurtT > 0 ? 30 : 0);
    this.light.color.setHex(this.hurtT > 0 ? 0xff3355 : 0x40e8ff);

    this.shadow.position.set(this.pos.x, 0.03, this.pos.z);
    const ss = 1 - Math.min(0.6, this.y / 4);
    this.shadow.scale.setScalar(ss);

    for (let i = 0; i < 3; i++) {
      const g = this.ghosts[i];
      if (this.dashT > 0 && this.ghostT[i] <= 0) {
        this.ghostT[i] += dt;
        if (this.ghostT[i] > 0) {
          g.visible = true;
          g.position.set(this.pos.x, this.y + 0.9, this.pos.z);
          this.ghostT[i] = 0.0001;
        }
      } else if (this.ghostT[i] > 0) {
        this.ghostT[i] += dt;
        const k = this.ghostT[i] / 0.35;
        const mat = g.material as THREE.MeshBasicMaterial;
        mat.opacity = Math.max(0, 0.6 * (1 - k));
        g.scale.setScalar(1 + k * 0.4);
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
