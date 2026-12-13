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
/** Wind-up before each combo hit: right slash, left slash, delayed heavy overhead. */
const COMBO_WINDUP = [0.5, 0.55, 0.7] as const;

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
  // articulated colossus rig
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
  private readonly coreMat: THREE.MeshBasicMaterial;
  private readonly bladeMat: THREE.MeshBasicMaterial;
  private readonly armorMat: THREE.MeshStandardMaterial;
  private readonly core: THREE.Mesh;
  private stride = 0;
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
  private lastDt = 0;
  private readonly cueP = new THREE.Vector3();
  /** Chest height for camera framing / lock marker. */
  readonly centerY = 3.2;

  constructor(
    scene: THREE.Scene,
    private readonly fx: ParticleFX,
    private readonly audio: AudioSynth,
  ) {
    // ---- biomechanical colossus (~5.5 units tall)
    this.armorMat = new THREE.MeshStandardMaterial({ color: 0x3a1018, metalness: 0.7, roughness: 0.3, flatShading: true });
    const darkMat = new THREE.MeshStandardMaterial({ color: 0x14060a, metalness: 0.5, roughness: 0.5, flatShading: true });
    this.coreMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.8, 0.15, 0.25), toneMapped: false });
    this.bladeMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(2.2, 0.2, 0.3), toneMapped: false });
    const mesh = (g: THREE.BufferGeometry, m: THREE.Material, p: THREE.Object3D, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) => {
      const o = new THREE.Mesh(g, m);
      o.position.set(x, y, z);
      o.rotation.set(rx, ry, rz);
      p.add(o);
      return o;
    };
    this.group.add(this.hips);
    this.hips.position.y = 2.3;
    mesh(new THREE.CylinderGeometry(0.75, 0.85, 0.5, 8), darkMat, this.hips);
    for (const s of [-1, 1]) {
      const th = new THREE.Group();
      th.position.set(s * 0.72, -0.1, 0);
      this.hips.add(th);
      mesh(new THREE.CylinderGeometry(0.4, 0.3, 1.25, 7), this.armorMat, th, 0, -0.6, 0);
      mesh(new THREE.DodecahedronGeometry(0.42, 0), darkMat, th, s * 0.1, -0.05, 0);
      const kn = new THREE.Group();
      kn.position.y = -1.2;
      th.add(kn);
      mesh(new THREE.IcosahedronGeometry(0.3, 0), darkMat, kn);
      mesh(new THREE.CylinderGeometry(0.3, 0.22, 1.05, 7), this.armorMat, kn, 0, -0.55, 0);
      mesh(new THREE.BoxGeometry(0.65, 0.25, 0.95), darkMat, kn, 0, -1.0, 0.15);
      mesh(new THREE.BoxGeometry(0.08, 0.7, 0.08), this.coreMat, kn, 0, -0.5, 0.28);
      this.thighs.push(th);
      this.knees.push(kn);
    }
    // ribcage core
    this.torso.position.y = 0.25;
    this.hips.add(this.torso);
    mesh(new THREE.CylinderGeometry(0.28, 0.34, 1.9, 6), darkMat, this.torso, 0, 0.95, -0.25);
    this.core = mesh(new THREE.IcosahedronGeometry(0.62, 1), this.coreMat, this.torso, 0, 1.15, 0.12);
    for (let k = 0; k < 5; k++) {
      const rr = 0.95 - Math.abs(k - 2) * 0.1;
      const rib = mesh(new THREE.TorusGeometry(rr, 0.085, 5, 18, Math.PI * 1.3), this.armorMat, this.torso, 0, 0.55 + k * 0.28, 0, Math.PI / 2, 0, 0);
      rib.rotation.z = -Math.PI * 0.15 - Math.PI / 2;
    }
    mesh(new THREE.CylinderGeometry(1.2, 0.75, 0.65, 7), this.armorMat, this.torso, 0, 2.0, 0);
    for (const s of [-1, 1]) {
      mesh(new THREE.DodecahedronGeometry(0.6, 0), this.armorMat, this.torso, s * 1.3, 2.15, 0);
      mesh(new THREE.ConeGeometry(0.16, 0.8, 4), darkMat, this.torso, s * 1.45, 2.65, 0, 0, 0, s * -0.5);
    }
    // head + glowing crown
    this.head.position.y = 2.45;
    this.torso.add(this.head);
    mesh(new THREE.IcosahedronGeometry(0.42, 0), darkMat, this.head, 0, 0.15, 0.1);
    mesh(new THREE.BoxGeometry(0.5, 0.06, 0.08), this.coreMat, this.head, 0, 0.18, 0.45);
    mesh(new THREE.ConeGeometry(0.25, 0.45, 5), this.armorMat, this.head, 0, -0.12, 0.35, 2.4, 0, 0);
    for (let k = 0; k < 7; k++) {
      const a = (k / 7) * Math.PI * 2;
      mesh(new THREE.ConeGeometry(0.07, 0.55 + (k % 2) * 0.2, 4), this.coreMat, this.head, Math.cos(a) * 0.34, 0.6, Math.sin(a) * 0.34, Math.sin(a) * 0.35, 0, -Math.cos(a) * 0.35);
    }
    // right arm + massive energy cleaver
    this.armR.position.set(-1.4, 2.05, 0); // character's right = local -X
    this.torso.add(this.armR);
    mesh(new THREE.CylinderGeometry(0.27, 0.21, 1.3, 7), this.armorMat, this.armR, 0, -0.65, 0);
    this.elbowR.position.y = -1.3;
    this.armR.add(this.elbowR);
    mesh(new THREE.IcosahedronGeometry(0.25, 0), darkMat, this.elbowR);
    mesh(new THREE.CylinderGeometry(0.22, 0.3, 1.2, 7), this.armorMat, this.elbowR, 0, -0.6, 0);
    this.wristR.position.y = -1.3;
    this.elbowR.add(this.wristR);
    mesh(new THREE.CylinderGeometry(0.08, 0.08, 0.9, 6), darkMat, this.wristR, 0, 0, 0);
    mesh(new THREE.BoxGeometry(0.14, 3.6, 1.0), darkMat, this.wristR, 0, -2.2, 0.15);
    mesh(new THREE.BoxGeometry(0.07, 3.6, 0.16), this.bladeMat, this.wristR, 0, -2.2, 0.68);
    mesh(new THREE.BoxGeometry(0.16, 0.3, 1.2), this.bladeMat, this.wristR, 0, -0.45, 0.15);
    // left arm claw
    this.armL.position.set(1.4, 2.05, 0);
    this.torso.add(this.armL);
    mesh(new THREE.CylinderGeometry(0.27, 0.21, 1.3, 7), this.armorMat, this.armL, 0, -0.65, 0);
    this.elbowL.position.y = -1.3;
    this.armL.add(this.elbowL);
    mesh(new THREE.CylinderGeometry(0.22, 0.28, 1.2, 7), this.armorMat, this.elbowL, 0, -0.6, 0);
    for (let k = -1; k <= 1; k++) mesh(new THREE.ConeGeometry(0.07, 0.6, 4), this.coreMat, this.elbowL, k * 0.14, -1.45, 0.05, Math.PI, 0, 0);

    // 6 orbiting shield plates at chest height
    this.plateRing.position.y = 3.4;
    this.group.add(this.plateRing);
    this.plateMat = glowMaterial(0.35, { color: 0x6a1a2a, metalness: 0.6, roughness: 0.25 });
    const plateGeo = new THREE.BoxGeometry(1.4, 1.9, 0.22);
    for (let i = 0; i < 6; i++) {
      const p = new THREE.Mesh(plateGeo, this.plateMat);
      this.plateRing.add(p);
      this.plates.push(p);
    }

    this.auraMat = new THREE.MeshBasicMaterial({
      wireframe: true,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    this.aura = new THREE.Mesh(new THREE.IcosahedronGeometry(1, 1), this.auraMat);
    this.aura.position.y = 3.0;
    this.aura.scale.set(2.6, 3.4, 2.6);
    this.group.add(this.aura);

    this.light = new THREE.PointLight(0xff2040, 14, 16, 1.6);
    this.light.position.set(0, 3.5, 1.5);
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
    const range = ev.range ?? s.range;
    const arc = ev.arc ?? s.arc;
    if (dist - R > range) return 0;
    const ang = Math.abs(angleDiff(ev.yaw, Math.atan2(dx, dz)));
    if (arc < Math.PI * 2 - 1e-3 && ang > arc / 2 + Math.atan2(R, dist)) return 0;
    this.lastSlash = ev.id;
    this.flash = 1;

    if (ev.trueDamage) {
      // Phage Severance: true damage through every shield + heavy posture + 1.5 s stagger
      this.fx.burst(this.pos.x, 3, this.pos.z, 40, 0xffffff, 12, 0.7, 0.18);
      if (this.state !== 'stagger') {
        this.hp = Math.max(0, this.hp - 150);
        this.posture += MAX_POSTURE * 0.4;
        this.postureIdle = 0;
        if (this.hp <= 0 || this.posture >= MAX_POSTURE) this.enterStagger(host);
        else this.stun(1.5);
      }
      return 1;
    }

    if (this.state === 'stagger') {
      this.hp = Math.max(1, this.hp - s.hpDmg * 0.5);
      this.fx.spray(this.pos.x, 1.5, this.pos.z, -dx, -dz, 6, 0xff4060, 9);
      return 1;
    }
    // MRSA-Omega guards light stances while idle; Amber smashes through
    if (ev.kind === 'slash' && !s.breaksGuard && this.state === 'idle' && Math.random() < 0.35) {
      this.posture += s.postureDmg * 0.5;
      this.postureIdle = 0;
      this.fx.spray(this.pos.x, 1.5, this.pos.z, -dx, -dz, 8, 0xfff2b0, 9);
      this.audio.guard();
      host.floatText(this.pos.x, 4.2, this.pos.z, 'BLOCKED', '#ffe7a3', 15);
      this.checkBreak(host);
      return 1;
    }
    const dmg = weapons.damageFor(ev.stance, this.resist, (ev.mul ?? 1) * (ev.kind === 'slash' && ev.combo === s.comboLen - 1 ? 1.3 : 1));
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

  /** Interrupt whatever the boss is doing with a short non-deathblow stun. */
  stun(seconds: number): void {
    if (!this.targetable || this.state === 'stagger') return;
    this.sweepRing.visible = false;
    this.vx = this.vz = 0;
    this.comboLeft = 0;
    this.state = 'recover';
    this.timer = seconds;
    this.cd = Math.max(this.cd, 0.6);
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
    this.lastDt = dt;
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
          const heavy = this.comboIdx === 2;
          this.fx.ring(this.pos.x + this.ldx * 2.5, this.pos.z + this.ldz * 2.5, 0xffd890, heavy ? 3.4 : 2.2, 0.25);
          if (dist < R + 2.6) {
            const o = host.incoming('normal', this.pos.x, this.pos.z, heavy ? 22 : 14, heavy ? 32 : 20);
            this.react(o, host, heavy);
          }
        }
        if (this.state === 'combo_strike' && this.timer <= 0) {
          if (this.comboLeft > 0) {
            this.comboLeft--;
            this.comboIdx++;
            this.state = 'combo_windup';
            // clang ... clang ...... CLANG — the heavy overhead is deliberately delayed
            this.timer = COMBO_WINDUP[Math.min(2, this.comboIdx)] * (this.phase === 2 ? 0.9 : 1);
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

    // shrinking gold parry cue on the cleaver 0.45 s before each combo blow lands
    let tti = Infinity;
    if (this.state === 'combo_windup') tti = this.timer + 0.07;
    else if (this.state === 'combo_strike' && !this.resolved) tti = this.timer - 0.13;
    if (tti <= 0.5) {
      this.wristR.getWorldPosition(this.cueP);
      this.fx.cue(this.cueP.x, this.cueP.y, this.cueP.z, tti, this.comboIdx === 2 ? 2.6 : 2.0);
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

  /** Rhythmic 3-hit sword combo: right slash -> 0.55 s -> left slash -> 0.7 s -> heavy overhead cleave. */
  private startCombo(): void {
    this.comboLeft = 2;
    this.comboIdx = 0;
    this.state = 'combo_windup';
    this.timer = COMBO_WINDUP[0] * (this.phase === 2 ? 0.9 : 1);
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
      this.posture += finalHit ? 42 : 28;
      this.postureIdle = 0;
      this.flash = 1;
      if (this.checkBreak(host)) return;
      if (finalHit) {
        // deflecting the heavy cleave rocks the colossus back for 0.5 s
        this.toRecover(0.5);
        this.vx = -this.ldx * 7;
        this.vz = -this.ldz * 7;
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

  /** Procedural pose for every attack state; telegraphs are readable from third person. */
  private animateRig(dt: number, t: number): void {
    const damp = (cur: number, target: number, rate: number) => cur + (target - cur) * (1 - Math.exp(-rate * dt));
    const speed = Math.hypot(this.vx, this.vz);
    const walking = speed > 0.4 && (this.state === 'idle' || this.state === 'recover');
    this.stride += dt * (walking ? 1.2 + speed * 0.5 : 0);
    const s = Math.sin(this.stride);

    // defaults: cleaver hanging forward-down, slow menacing sway
    let hipY = 2.3 + (walking ? Math.abs(s) * 0.12 : Math.sin(t * 1.6) * 0.05);
    let lean = 0.08;
    let twist = 0;
    let ax = -0.25;
    let ay = 0.15;
    let az = 0;
    let el = -0.55;
    let wr = -0.5;
    let lx = walking ? -s * 0.4 : 0.05;
    let lz = -0.15;
    let lel = -0.4;
    let thA = walking ? s * 0.45 : 0;
    let rate = 8;
    // combo hit 0 = right slash, 1 = left (backhand) slash, 2 = delayed heavy overhead cleave
    const hit = Math.min(2, this.comboIdx);

    switch (this.state) {
      case 'combo_windup':
        rate = 16;
        lean = -0.15;
        lx = -0.9;
        if (hit === 0) {
          ax = -1.55;
          ay = 1.45; // cocked far to the right
          el = -0.3;
          wr = -0.1;
          twist = 0.5;
        } else if (hit === 1) {
          ax = -1.6;
          ay = -1.35; // carried across to the left for the backhand
          el = -0.45;
          wr = -0.1;
          twist = -0.55;
        } else {
          ax = -3.0; // cleaver raised high overhead, held... held...
          ay = 0.05;
          el = -0.25;
          wr = -0.15;
          lean = -0.3;
          hipY = 2.45;
          lx = -2.6;
        }
        break;
      case 'combo_strike': {
        rate = 45;
        lean = 0.35;
        if (hit === 0) {
          ax = -1.45;
          ay = -1.35;
          el = -0.1;
          wr = 0;
          twist = -0.5;
        } else if (hit === 1) {
          ax = -1.45;
          ay = 1.3;
          el = -0.1;
          wr = 0;
          twist = 0.5;
        } else {
          ax = -0.35;
          ay = 0;
          el = -0.05;
          wr = -0.1;
          lean = 0.6;
          hipY = 2.0;
        }
        break;
      }
      case 'thrust_windup':
        rate = 14;
        ax = -1.3;
        ay = 1.0;
        el = -1.7;
        wr = -0.2;
        twist = 0.55;
        lean = -0.1;
        lx = -1.4;
        break;
      case 'thrust':
        rate = 40;
        ax = -1.57;
        ay = -0.05;
        el = 0;
        wr = 0;
        lean = 0.45;
        twist = -0.2;
        thA = 0.6;
        break;
      case 'sweep_windup':
        rate = 14;
        hipY = 1.75;
        ax = -1.4;
        ay = 1.75;
        el = -0.2;
        wr = 0;
        twist = 0.7;
        lean = 0.25;
        thA = -0.5;
        break;
      case 'sweep':
        rate = 30;
        hipY = 1.85;
        ax = -1.5;
        ay = 0;
        el = 0;
        wr = 0;
        // full 360° spin with the cleaver held flat
        twist = (1 - Math.max(0, this.timer) / 0.5) * -Math.PI * 2;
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
      case 'stagger':
        rate = 6;
        hipY = 1.45;
        lean = 0.7;
        ax = 0.25;
        el = -0.2;
        wr = -0.3;
        lx = 0.25;
        thA = -1.1;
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
        hipY = 0.9;
        lean = 1.1;
        ax = 0.4;
        lx = 0.4;
        thA = -1.3;
        break;
      default:
        break;
    }

    this.hips.position.y = damp(this.hips.position.y, hipY, 6);
    this.torso.rotation.x = damp(this.torso.rotation.x, lean, rate * 0.6);
    // sweep twist is driven directly so the spin is exact
    this.torso.rotation.y = this.state === 'sweep' ? twist : damp(this.torso.rotation.y, twist, rate * 0.6);
    // poses authored with +y/+z toward the character's right; right is local -X, so mirror
    this.armR.rotation.set(damp(this.armR.rotation.x, ax, rate), damp(this.armR.rotation.y, -ay, rate), damp(this.armR.rotation.z, -az, rate), 'YXZ');
    this.elbowR.rotation.x = damp(this.elbowR.rotation.x, el, rate);
    this.wristR.rotation.x = damp(this.wristR.rotation.x, wr, rate);
    this.armL.rotation.set(damp(this.armL.rotation.x, lx, rate * 0.7), 0, damp(this.armL.rotation.z, -lz, rate * 0.7), 'YXZ');
    this.elbowL.rotation.x = damp(this.elbowL.rotation.x, lel, rate * 0.7);
    this.thighs[0].rotation.x = damp(this.thighs[0].rotation.x, this.state === 'stagger' || this.state === 'dying' ? thA : -thA, 8);
    this.thighs[1].rotation.x = damp(this.thighs[1].rotation.x, thA, 8);
    const kneel = this.state === 'stagger' || this.state === 'dying' || this.state === 'sweep_windup' || this.state === 'sweep';
    this.knees[0].rotation.x = damp(this.knees[0].rotation.x, kneel ? 1.0 : walking ? Math.max(0, -s) * 0.6 : 0.05, 8);
    this.knees[1].rotation.x = damp(this.knees[1].rotation.x, kneel ? 1.0 : walking ? Math.max(0, s) * 0.6 : 0.05, 8);
    this.head.rotation.x = damp(this.head.rotation.x, this.state === 'phasebreak' || this.state === 'summon' ? -0.5 : 0.1, 6);
  }

  private render(camera: THREE.Camera): void {
    const t = this.time;
    const dt = this.lastDt;
    this.group.position.set(this.pos.x, this.y, this.pos.z);
    this.group.rotation.y = this.yaw;
    const pulse = 1 + Math.sin(t * (this.phase === 2 ? 5 : 3)) * 0.06;
    this.core.scale.setScalar(pulse * (this.state === 'combo_windup' ? 1.15 : 1));
    this.core.rotation.y += dt * 0.8;
    this.animateRig(dt, t);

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
    this.coreMat.color.copy(this.col).multiplyScalar(1.6);
    // the cleaver edge carries the telegraph: white-gold = deflect it, red = perilous
    this.bladeMat.color.copy(this.col).multiplyScalar(this.state === 'combo_windup' ? 2.2 : 1.8);
    this.armorMat.emissive.setRGB(this.flash * 0.8, this.flash * 0.8, this.flash * 0.8);

    // plates orbit
    const spin = t * (this.phase === 2 ? 1.6 : 0.9);
    const pr = R + 0.9 + (this.state === 'combo_windup' ? -0.3 : 0) + (this.state === 'stagger' ? 0.8 : 0);
    this.plateRing.position.y = this.state === 'stagger' ? 2.2 : 3.4;
    for (let i = 0; i < 6; i++) {
      const a = spin + (i / 6) * Math.PI * 2;
      const p = this.plates[i];
      p.position.set(Math.cos(a) * pr, Math.sin(t * 2 + i) * 0.5, Math.sin(a) * pr);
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
      this.reticle.position.set(this.pos.x, 4.4, this.pos.z);
      this.reticle.quaternion.copy(camera.quaternion);
      this.reticle.scale.setScalar((this.deathblowCandidate ? 2.2 : 1.7) * (1 + 0.1 * Math.sin(t * 10)));
    }

    const peril = this.state === 'thrust_windup' || this.state === 'sweep_windup';
    this.glyph.visible = peril;
    if (peril) {
      this.glyph.position.set(this.pos.x, 7.2, this.pos.z);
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
