import * as THREE from 'three';
import type { AudioSynth } from './AudioSynth';
import type { ParticleFX } from './ParticleFX';
import type { Player, SlashEvent } from './Player';
import { createGlyphTexture, type SwarmManager } from './SwarmManager';
import { STANCES, type Weapons } from './Weapons';
import { ARENA_RADIUS, EnemyType, STANCE_COLORS, angleDiff, glowMaterial, type CombatHost, type Outcome } from './types';

const R = 2.2;
const MAX_HP = 760;
const MAX_POSTURE = 280;
const SWEEP_RADIUS = 11;

type BossState =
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
  | 'stagger'
  | 'phasebreak'
  | 'dying'
  | 'dead';

/**
 * MRSA-Omega: 2 Deathblow phases, 6 orbiting armor plates, rhythmic 3-hit deflectable combo,
 * Perilous Thrust (Mikiri it) and Perilous Sweep (jump it), periodic minion summons.
 */
export class Boss {
  state: BossState = 'hidden';
  phase = 1;
  hp = MAX_HP;
  posture = 0;
  readonly maxHp = MAX_HP;
  readonly maxPosture = MAX_POSTURE;
  resist = -1;
  readonly pos = new THREE.Vector3(0, 0, -12);
  private vx = 0;
  private vz = 0;
  private yaw = 0;
  private timer = 0;
  private cd = 2;
  private comboLeft = 0;
  private comboIdx = 0;
  private ldx = 0;
  private ldz = 1;
  private resolved = false;
  private sweepR = 0;
  private summonCd = 12;
  private postureIdle = 0;
  private flash = 0;
  private mutateT = 0;
  private lastSlash = -1;
  private y = 0;
  private time = 0;
  private platesAlive = 6;
  deathblowCandidate = false;

  private readonly group = new THREE.Group();
  private readonly coreMat: THREE.MeshStandardMaterial;
  private readonly core: THREE.Mesh;
  private readonly nucleus: THREE.Mesh;
  private readonly plates: THREE.Mesh[] = [];
  private readonly plateMat: THREE.MeshStandardMaterial;
  private readonly auraMat: THREE.MeshBasicMaterial;
  private readonly aura: THREE.Mesh;
  private readonly reticle: THREE.Mesh;
  private readonly glyph: THREE.Sprite;
  private readonly line: THREE.Mesh;
  private readonly lineMat: THREE.MeshBasicMaterial;
  private readonly sweepRing: THREE.Mesh;
  private readonly sweepMat: THREE.MeshBasicMaterial;
  private readonly light: THREE.PointLight;
  private readonly col = new THREE.Color();
  private readonly white = new THREE.Color(2.5, 2.5, 2.5);

  constructor(
    scene: THREE.Scene,
    private readonly fx: ParticleFX,
    private readonly audio: AudioSynth,
  ) {
    this.coreMat = glowMaterial(0.3, { color: 0xff1e3c });
    this.core = new THREE.Mesh(new THREE.IcosahedronGeometry(R, 1), this.coreMat);
    this.group.add(this.core);
    this.nucleus = new THREE.Mesh(
      new THREE.IcosahedronGeometry(R * 0.55, 0),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(1.6, 0.3, 0.3), toneMapped: false, wireframe: true }),
    );
    this.group.add(this.nucleus);

    this.plateMat = glowMaterial(0.35, { color: 0x6a1a2a, metalness: 0.6, roughness: 0.25 });
    const plateGeo = new THREE.BoxGeometry(1.4, 1.7, 0.22);
    for (let i = 0; i < 6; i++) {
      const p = new THREE.Mesh(plateGeo, this.plateMat);
      this.group.add(p);
      this.plates.push(p);
    }

    this.auraMat = new THREE.MeshBasicMaterial({
      wireframe: true,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    this.aura = new THREE.Mesh(new THREE.IcosahedronGeometry(R * 1.55, 1), this.auraMat);
    this.group.add(this.aura);

    this.light = new THREE.PointLight(0xff2040, 14, 16, 1.6);
    this.light.position.y = 3;
    this.group.add(this.light);
    this.group.visible = false;
    scene.add(this.group);

    this.reticle = new THREE.Mesh(
      new THREE.RingGeometry(0.9, 1.15, 4, 1, Math.PI / 4),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(3, 0.1, 0.15), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false, toneMapped: false, side: THREE.DoubleSide }),
    );
    this.reticle.visible = false;
    this.reticle.renderOrder = 11;
    scene.add(this.reticle);

    this.glyph = new THREE.Sprite(new THREE.SpriteMaterial({ map: createGlyphTexture(), transparent: true, depthTest: false, depthWrite: false, toneMapped: false }));
    this.glyph.visible = false;
    this.glyph.renderOrder = 12;
    scene.add(this.glyph);

    const lineGeo = new THREE.PlaneGeometry(1.1, 1);
    lineGeo.rotateX(-Math.PI / 2);
    lineGeo.translate(0, 0, 0.5);
    this.lineMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(3, 0.05, 0.12), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
    this.line = new THREE.Mesh(lineGeo, this.lineMat);
    this.line.visible = false;
    scene.add(this.line);

    const ringGeo = new THREE.RingGeometry(0.86, 1, 72);
    ringGeo.rotateX(-Math.PI / 2);
    this.sweepMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(3, 0.08, 0.15), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, side: THREE.DoubleSide });
    this.sweepRing = new THREE.Mesh(ringGeo, this.sweepMat);
    this.sweepRing.visible = false;
    scene.add(this.sweepRing);
  }

  get active(): boolean {
    return this.state !== 'hidden' && this.state !== 'dead';
  }
  get targetable(): boolean {
    return this.active && this.state !== 'intro' && this.state !== 'dying' && this.state !== 'phasebreak';
  }
  get staggered(): boolean {
    return this.state === 'stagger';
  }
  get defeated(): boolean {
    return this.state === 'dying' || this.state === 'dead';
  }
  get radius(): number {
    return R;
  }

  reset(): void {
    this.state = 'hidden';
    this.phase = 1;
    this.hp = MAX_HP;
    this.posture = 0;
    this.resist = -1;
    this.platesAlive = 6;
    this.group.visible = false;
    this.reticle.visible = this.glyph.visible = this.line.visible = this.sweepRing.visible = false;
    for (const p of this.plates) p.visible = true;
  }

  spawn(): void {
    this.reset();
    this.state = 'intro';
    this.timer = 2.2;
    this.pos.set(0, 0, -10);
    this.y = -5;
    this.group.visible = true;
    this.cd = 1.5;
    this.summonCd = 12;
    this.audio.bossRoar();
    this.fx.ring(this.pos.x, this.pos.z, 0xff2040, 12, 1.2);
  }

  // ------------------------------------------------------------------ incoming damage

  applySlash(ev: SlashEvent, weapons: Weapons, host: CombatHost): number {
    if (!this.targetable || ev.id === this.lastSlash) return 0;
    const s = STANCES[ev.stance];
    const dx = this.pos.x - ev.x;
    const dz = this.pos.z - ev.z;
    const dist = Math.hypot(dx, dz);
    if (dist - R > s.range) return 0;
    const ang = Math.abs(angleDiff(ev.yaw, Math.atan2(dx, dz)));
    if (ang > s.arc / 2 + Math.atan2(R, dist)) return 0;
    this.lastSlash = ev.id;
    this.flash = 1;

    if (this.state === 'stagger') {
      this.hp = Math.max(1, this.hp - s.hpDmg * 0.5);
      this.fx.spray(this.pos.x, 1.5, this.pos.z, -dx, -dz, 6, 0xff4060, 9);
      return 1;
    }
    // MRSA-Omega guards light stances while idle; Amber smashes through
    if (!s.breaksGuard && this.state === 'idle' && Math.random() < 0.35) {
      this.posture += s.postureDmg * 0.5;
      this.postureIdle = 0;
      this.fx.spray(this.pos.x, 1.5, this.pos.z, -dx, -dz, 8, 0xfff2b0, 9);
      this.audio.guard();
      host.floatText(this.pos.x, 4.2, this.pos.z, 'BLOCKED', '#ffe7a3', 15);
      this.checkBreak(host);
      return 1;
    }
    const dmg = weapons.damageFor(ev.stance, this.resist, ev.combo === s.comboLen - 1 ? 1.3 : 1);
    this.hp -= dmg.hp;
    this.posture += dmg.posture;
    this.postureIdle = 0;
    const sparkCol = dmg.tag === 'resisted' ? 0x8899aa : dmg.tag === 'effective' ? 0xfff27a : 0xff4060;
    this.fx.spray(this.pos.x, 1.5, this.pos.z, -dx, -dz, 10, sparkCol, 10);
    if (dmg.tag === 'resisted') {
      host.floatText(this.pos.x, 4.2, this.pos.z, 'RESISTED', '#9aa7b8', 16);
      this.audio.thud();
    } else if (dmg.tag === 'effective') {
      host.floatText(this.pos.x, 4.4, this.pos.z, 'EFFECTIVE!', '#fff27a', 18);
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
    if (Math.hypot(this.pos.x - x, this.pos.z - z) > radius + R) return;
    this.hp = Math.max(0, this.hp - hpDmg);
    this.posture += postureDmg;
    this.postureIdle = 0;
    this.flash = 1;
    if (this.hp <= 0) this.enterStagger(host);
    else this.checkBreak(host);
  }

  /** Reflected spore-bolt hit test. */
  boltHit(x: number, z: number, host: CombatHost): boolean {
    if (!this.targetable) return false;
    if (Math.hypot(this.pos.x - x, this.pos.z - z) > R + 0.35) return false;
    this.fx.burst(x, 1.5, z, 18, 0xffd34d, 9, 0.45, 0.14);
    this.applyRadial(this.pos.x, this.pos.z, 0, 35, 55, host);
    return true;
  }

  private checkBreak(host: CombatHost): boolean {
    if (this.posture >= MAX_POSTURE) {
      this.enterStagger(host);
      return true;
    }
    return false;
  }

  private enterStagger(host: CombatHost): void {
    this.state = 'stagger';
    this.timer = 4.2;
    this.posture = MAX_POSTURE;
    this.vx = this.vz = 0;
    this.sweepRing.visible = false;
    this.fx.burst(this.pos.x, 2, this.pos.z, 40, 0xff2040, 10, 0.8, 0.2);
    host.floatText(this.pos.x, 5, this.pos.z, 'POSTURE BROKEN — DEATHBLOW!', '#ff4060', 20);
    host.shake(0.5);
  }

  canDeathblow(px: number, pz: number, range: number): boolean {
    return this.state === 'stagger' && Math.hypot(this.pos.x - px, this.pos.z - pz) - R <= range;
  }

  /** Lysis Deathblow: breaks a phase node. */
  deathblow(host: CombatHost, swarm: SwarmManager): 'phase' | 'dead' {
    this.fx.burst(this.pos.x, 2, this.pos.z, 120, 0xff2040, 20, 1.1, 0.28);
    this.fx.burst(this.pos.x, 2, this.pos.z, 60, 0xffd34d, 14, 0.9, 0.18);
    this.fx.ring(this.pos.x, this.pos.z, 0xff3050, 16, 0.9);
    // shatter 3 plates per phase node
    let broken = 0;
    for (const p of this.plates) {
      if (p.visible && broken < 3) {
        p.visible = false;
        broken++;
        const wp = p.getWorldPosition(new THREE.Vector3());
        this.fx.burst(wp.x, wp.y, wp.z, 20, 0xff8090, 10, 0.8, 0.16);
      }
    }
    this.platesAlive -= broken;
    if (this.phase === 1) {
      this.phase = 2;
      this.state = 'phasebreak';
      this.timer = 2.2;
      this.hp = MAX_HP;
      this.posture = 0;
      this.audio.bossRoar();
      swarm.applyRadial(this.pos.x, this.pos.z, 9, 40, 60, host);
      return 'phase';
    }
    this.state = 'dying';
    this.timer = 2.4;
    this.hp = 0;
    return 'dead';
  }

  // ------------------------------------------------------------------ simulation

  update(dt: number, player: Player, weapons: Weapons, host: CombatHost, swarm: SwarmManager, camera: THREE.Camera): void {
    if (this.state === 'hidden' || this.state === 'dead') return;
    this.time += dt;
    this.flash = Math.max(0, this.flash - dt * 5);
    this.postureIdle += dt;
    const f = this.phase === 2 ? 1.25 : 1;
    const px = player.pos.x;
    const pz = player.pos.z;
    const dx = px - this.pos.x;
    const dz = pz - this.pos.z;
    const dist = Math.hypot(dx, dz) || 1e-3;
    const ux = dx / dist;
    const uz = dz / dist;
    let tvx = 0;
    let tvz = 0;
    let direct = false;
    let faceTarget = true;

    // AMR mutation: boss adapts to the over-used stance after a short delay
    const dom = weapons.mutationsEnabled ? weapons.dominantResist() : -1;
    if (dom !== this.resist) {
      this.mutateT += dt;
      if (this.mutateT > 1.6) {
        this.resist = dom;
        this.mutateT = 0;
        if (dom >= 0) {
          this.fx.burst(this.pos.x, 2, this.pos.z, 30, STANCE_COLORS[dom], 8, 0.7, 0.14);
          host.floatText(this.pos.x, 5.2, this.pos.z, `MUTATED: ${STANCES[dom].short} RESIST`, '#ffffff', 16);
          this.audio.mutate();
        }
      }
    } else {
      this.mutateT = 0;
    }

    this.timer -= dt;
    switch (this.state) {
      case 'intro': {
        this.y = Math.min(0, -5 + (1 - Math.max(0, this.timer) / 2.2) * 5.5);
        faceTarget = true;
        if (this.timer <= 0) {
          this.y = 0;
          this.state = 'idle';
        }
        break;
      }
      case 'idle': {
        this.cd -= dt;
        this.summonCd -= dt;
        // approach to striking distance, orbit slightly
        const want = dist > 4.2 ? 1 : dist < 3 ? -0.6 : 0;
        const speed = 3.8 * f;
        tvx = (ux * want + -uz * 0.25) * speed;
        tvz = (uz * want + ux * 0.25) * speed;
        if (this.summonCd <= 0 && swarm.alive < 40) {
          this.state = 'summon';
          this.timer = 1.0;
          this.summonCd = this.phase === 2 ? 10 : 13;
          this.audio.bossRoar();
        } else if (this.cd <= 0 && !player.dead) {
          const r = Math.random();
          if (dist < 6.5) {
            if (r < 0.55) this.startCombo();
            else if (r < 0.8) this.startPerilous('sweep_windup', host);
            else this.startPerilous('thrust_windup', host);
          } else if (r < 0.6) {
            this.startPerilous('thrust_windup', host);
          } else {
            this.cd = 0.4;
          }
        }
        break;
      }
      case 'combo_windup': {
        tvx = -ux * 1.5;
        tvz = -uz * 1.5;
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
        tvx = this.ldx * 14;
        tvz = this.ldz * 14;
        faceTarget = false;
        if (!this.resolved && this.timer <= 0.13) {
          this.resolved = true;
          this.fx.ring(this.pos.x + this.ldx * 2.5, this.pos.z + this.ldz * 2.5, 0xffd890, 2.2, 0.25);
          if (dist < R + 2.4) {
            const o = host.incoming('normal', this.pos.x, this.pos.z, 14, 20);
            this.react(o, host, this.comboLeft === 0);
          }
        }
        if (this.state === 'combo_strike' && this.timer <= 0) {
          if (this.comboLeft > 0) {
            this.comboLeft--;
            this.comboIdx++;
            this.state = 'combo_windup';
            this.timer = 0.3 / f;
            this.audio.windup();
          } else {
            this.toRecover(0.6);
          }
        }
        break;
      }
      case 'recover': {
        tvx = this.vx * 0.5;
        tvz = this.vz * 0.5;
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
          this.timer = 0.45;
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
          const o = host.incoming('thrust', this.pos.x, this.pos.z, 28, 30);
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
          this.sweepRing.visible = false;
          this.toRecover(0.7);
        }
        break;
      }
      case 'summon': {
        tvx = tvz = 0;
        if (this.timer <= 0) {
          const n = this.phase === 2 ? 6 : 4;
          for (let k = 0; k < n; k++) {
            const a = (k / n) * Math.PI * 2 + this.time;
            const sx = this.pos.x + Math.cos(a) * 4.5;
            const sz = this.pos.z + Math.sin(a) * 4.5;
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
          this.posture = MAX_POSTURE * 0.5;
          if (this.hp <= 0) this.hp = MAX_HP * 0.2;
          this.state = 'idle';
          this.cd = 0.6;
        }
        break;
      }
      case 'phasebreak': {
        tvx = tvz = 0;
        if (this.timer <= 0) {
          this.state = 'idle';
          this.cd = 1;
        }
        break;
      }
      case 'dying': {
        tvx = tvz = 0;
        faceTarget = false;
        if (Math.random() < dt * 14) {
          this.fx.burst(this.pos.x + (Math.random() - 0.5) * 4, 1 + Math.random() * 3, this.pos.z + (Math.random() - 0.5) * 4, 16, Math.random() < 0.5 ? 0xff2040 : 0xffd34d, 10, 0.7, 0.18);
        }
        if (this.timer <= 0) {
          this.state = 'dead';
          this.group.visible = false;
          this.fx.burst(this.pos.x, 2, this.pos.z, 160, 0xff2040, 24, 1.3, 0.3);
          this.fx.ring(this.pos.x, this.pos.z, 0xffd34d, 22, 1.2);
          host.shake(1.2);
          this.audio.deathblow();
          this.reticle.visible = this.glyph.visible = this.line.visible = false;
          return;
        }
        break;
      }
      default:
        break;
    }

    // posture regen (slower when wounded)
    if (this.postureIdle > 2 && this.state !== 'stagger' && this.posture > 0) {
      this.posture = Math.max(0, this.posture - dt * 20 * (0.3 + 0.7 * (this.hp / MAX_HP)));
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
    // shove the player out of the body
    const pd = Math.hypot(player.pos.x - this.pos.x, player.pos.z - this.pos.z);
    if (pd < R + 0.6 && pd > 1e-4) {
      const push = R + 0.6 - pd;
      player.pos.x += ((player.pos.x - this.pos.x) / pd) * push;
      player.pos.z += ((player.pos.z - this.pos.z) / pd) * push;
    }
    if (faceTarget) this.yaw += angleDiff(this.yaw, Math.atan2(ux, uz)) * Math.min(1, dt * 6);

    this.render(camera);
  }

  private startCombo(): void {
    this.comboLeft = this.phase === 2 ? 3 : 2; // 3 (or 4) rhythmic deflectable hits
    this.comboIdx = 0;
    this.state = 'combo_windup';
    this.timer = 0.42;
    this.audio.windup();
  }

  private startPerilous(s: 'thrust_windup' | 'sweep_windup', host: CombatHost): void {
    this.state = s;
    this.timer = 0.55;
    this.audio.perilous();
    host.floatText(this.pos.x, 5.4, this.pos.z, s === 'thrust_windup' ? '☣ PERILOUS THRUST — MIKIRI!' : '☣ PERILOUS SWEEP — JUMP!', '#ff2a4a', 18);
    if (s === 'sweep_windup') {
      this.sweepRing.visible = true;
      this.sweepR = 0;
    }
  }

  private toRecover(t: number): void {
    this.state = 'recover';
    this.timer = t;
    this.cd = (this.phase === 2 ? 0.6 : 1.0) + Math.random() * 0.8;
  }

  private react(o: Outcome, host: CombatHost, finalHit: boolean): void {
    if (o === 'deflect') {
      this.posture += finalHit ? 36 : 26;
      this.postureIdle = 0;
      if (this.checkBreak(host)) return;
      if (finalHit) {
        this.vx = -this.ldx * 6;
        this.vz = -this.ldz * 6;
      }
    } else if (o === 'guard') {
      this.posture += 4;
    } else if (o === 'mikiri') {
      this.posture += MAX_POSTURE * 0.35;
      this.postureIdle = 0;
      this.vx = this.vz = 0;
      host.floatText(this.pos.x, 4.8, this.pos.z, 'MIKIRI COUNTER', '#7ff8ff', 24);
      if (!this.checkBreak(host)) this.toRecover(1.4);
    }
  }

  // ------------------------------------------------------------------ visuals

  private render(camera: THREE.Camera): void {
    const t = this.time;
    this.group.position.set(this.pos.x, this.y + R + 0.2, this.pos.z);
    this.group.rotation.y = this.yaw;
    const pulse = 1 + Math.sin(t * (this.phase === 2 ? 5 : 3)) * 0.05;
    this.core.scale.setScalar(pulse * (this.state === 'combo_windup' ? 1.08 : 1));
    this.core.rotation.y += 0.004;
    this.nucleus.rotation.x += 0.02;
    this.nucleus.rotation.y -= 0.03;

    // core color: crimson -> telegraph white-gold / perilous red / stagger dim
    this.col.setRGB(1.0, 0.12, 0.24);
    if (this.state === 'combo_windup') {
      const k = 0.6 + 0.4 * Math.sin(t * 30);
      this.col.setRGB(1.6 * k + 0.6, 1.3 * k + 0.3, 0.5 * k);
    } else if (this.state === 'thrust_windup' || this.state === 'sweep_windup' || this.state === 'thrust') {
      this.col.setRGB(2.4 + Math.sin(t * 28) * 0.6, 0.05, 0.1);
    } else if (this.state === 'stagger') {
      this.col.setRGB(0.35, 0.03, 0.08);
    }
    if (this.flash > 0) this.col.lerp(this.white, this.flash * 0.6);
    this.coreMat.color.copy(this.col);

    // plates orbit
    const spin = t * (this.phase === 2 ? 1.6 : 0.9);
    const pr = R + 1.2 + (this.state === 'combo_windup' ? -0.3 : 0) + (this.state === 'stagger' ? 0.6 : 0);
    for (let i = 0; i < 6; i++) {
      const a = spin + (i / 6) * Math.PI * 2;
      const p = this.plates[i];
      p.position.set(Math.cos(a) * pr, Math.sin(t * 2 + i) * 0.4, Math.sin(a) * pr);
      p.rotation.set(0, -a + Math.PI / 2, Math.sin(t + i) * 0.2);
    }
    if (this.resist >= 0) this.plateMat.color.setHex(STANCE_COLORS[this.resist]).multiplyScalar(0.4);
    else this.plateMat.color.setRGB(0.45, 0.08, 0.14);

    this.aura.visible = this.resist >= 0;
    if (this.resist >= 0) {
      this.auraMat.color.setHex(STANCE_COLORS[this.resist]).multiplyScalar(0.35 + 0.12 * Math.sin(t * 4));
      this.aura.rotation.y = -t * 0.6;
    }
    this.light.intensity = this.state === 'thrust_windup' || this.state === 'sweep_windup' ? 40 : 14;

    // reticle
    this.reticle.visible = this.state === 'stagger';
    if (this.reticle.visible) {
      this.reticle.position.set(this.pos.x, R * 2 + 1.6, this.pos.z);
      this.reticle.quaternion.copy(camera.quaternion);
      this.reticle.scale.setScalar((this.deathblowCandidate ? 2.2 : 1.7) * (1 + 0.1 * Math.sin(t * 10)));
    }

    const peril = this.state === 'thrust_windup' || this.state === 'sweep_windup';
    this.glyph.visible = peril;
    if (peril) {
      this.glyph.position.set(this.pos.x, R * 2 + 2.4, this.pos.z);
      this.glyph.scale.setScalar(2.6 + 0.3 * Math.sin(t * 22));
    }
    this.line.visible = this.state === 'thrust_windup';
    if (this.line.visible) {
      this.line.position.set(this.pos.x, 0.1, this.pos.z);
      this.line.rotation.y = Math.atan2(this.ldx, this.ldz);
      this.line.scale.set(1, 1, 16);
      this.lineMat.opacity = 0.55 + 0.45 * Math.sin(t * 30);
    }
    if (this.state === 'sweep_windup') {
      this.sweepRing.position.set(this.pos.x, 0.12, this.pos.z);
      const k = 1 - Math.max(0, this.timer) / 0.55;
      this.sweepRing.scale.setScalar(SWEEP_RADIUS * (0.15 + 0.1 * k));
      this.sweepMat.opacity = 0.4 + 0.4 * Math.sin(t * 30);
    } else if (this.state === 'sweep') {
      this.sweepRing.position.set(this.pos.x, 0.12, this.pos.z);
      this.sweepRing.scale.setScalar(Math.max(0.5, this.sweepR));
      this.sweepMat.opacity = 1;
    }
  }
}
