import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { LocalHeuristicSwarmProvider } from '../ai/LocalHeuristicSwarmProvider';
import type { SwarmProvider } from '../ai/SwarmProvider';
import { HudOverlay, type RunStats } from '../ui/HudOverlay';
import { AudioSynth } from './AudioSynth';
import { Boss } from './Boss';
import { Input } from './Input';
import { ParticleFX } from './ParticleFX';
import { Player, type SlashEvent } from './Player';
import { SwarmManager, type SlashResult } from './SwarmManager';
import { STANCES, Weapons } from './Weapons';
import { ARENA_RADIUS, EnemyType, STANCE_COLORS, STANCE_CSS, type AttackKind, type CombatHost, type EnemyTypeId, type Outcome } from './types';

const CAM_OFFSET = new THREE.Vector3(0, 26, 22);

interface SpawnRule {
  type: EnemyTypeId;
  total: number;
  cap: number;
  interval: number;
  delay: number;
  spawned: number;
  timer: number;
}

interface WaveDef {
  name: string;
  sub: string;
  start: number;
  boss: boolean;
  mutations: boolean;
  rules: SpawnRule[];
}

function rule(type: EnemyTypeId, total: number, cap: number, interval: number, delay: number): SpawnRule {
  return { type, total, cap, interval, delay, spawned: 0, timer: delay };
}

function makeWaves(): WaveDef[] {
  return [
    {
      name: 'INFECTION ONSET',
      sub: 'Slash · tap RMB on impact to DEFLECT · Deathblow broken foes',
      start: 0,
      boss: false,
      mutations: false,
      rules: [rule(EnemyType.Swarmer, 18, 8, 1.1, 1.0), rule(EnemyType.Elite, 2, 1, 12, 6)],
    },
    {
      name: 'SPORE BLOOM',
      sub: 'Pathogens now EVOLVE resistance to your most-used stance',
      start: 35,
      boss: false,
      mutations: true,
      rules: [rule(EnemyType.Swarmer, 36, 14, 0.8, 1.0), rule(EnemyType.Shooter, 6, 4, 3.5, 2.0)],
    },
    {
      name: 'MRSA-Ω',
      sub: 'Deflect the rhythm · Mikiri the thrust · Jump the sweep',
      start: 75,
      boss: true,
      mutations: true,
      rules: [rule(EnemyType.Swarmer, 56, 12, 1.6, 6.0)],
    },
  ];
}

type GameState = 'menu' | 'playing' | 'paused' | 'ended';

/** Owns the Three.js scene, the 60 FPS loop, combat routing, waves and camera. */
export class GameEngine implements CombatHost {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  private readonly composer: EffectComposer;
  private readonly bloom: UnrealBloomPass;
  readonly input: Input;
  readonly audio = new AudioSynth();
  readonly fx: ParticleFX;
  readonly weapons: Weapons;
  readonly player: Player;
  readonly swarm: SwarmManager;
  readonly boss: Boss;
  readonly hud: HudOverlay;
  provider: SwarmProvider;

  private state: GameState = 'menu';
  private missionTime = 0;
  private score = 0;
  private waves = makeWaves();
  private waveIdx = -1;
  private waveTime = 0;
  /** Stress-test mode pauses the mission spawner. */
  stressMode = false;
  private lockOn = false;
  private endT = -1;
  private victory = false;

  private hitStopT = 0;
  private slowMoT = 0;
  private zoomT = 0;
  private shakeAmt = 0;
  private readonly shakeDir = new THREE.Vector2();

  private readonly stats = { deflects: 0, mikiris: 0, deathblows: 0 };
  private fps = 60;
  private lastNow = 0;

  private readonly floorMat: THREE.ShaderMaterial;
  private readonly rimMat: THREE.MeshBasicMaterial;
  private readonly motes: THREE.Points;
  private readonly raycaster = new THREE.Raycaster();
  private readonly ground = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private readonly aim = new THREE.Vector3();
  private readonly camTarget = new THREE.Vector3();
  private readonly camDesired = new THREE.Vector3();
  private readonly tmpV = new THREE.Vector3();
  private readonly slashOut: SlashResult = { hits: 0, resisted: 0, effective: 0 };

  constructor(stage: HTMLElement, hudRoot: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    stage.appendChild(this.renderer.domElement);

    this.scene.background = new THREE.Color(0x060914);
    this.scene.fog = new THREE.FogExp2(0x060914, 0.011);

    this.camera = new THREE.PerspectiveCamera(48, window.innerWidth / window.innerHeight, 0.5, 200);
    this.camera.position.copy(CAM_OFFSET);
    this.camera.lookAt(0, 0, 0);

    // lighting: ambient + cyan hemisphere + soft key; player carries its own point light
    this.scene.add(new THREE.AmbientLight(0x3a4670, 0.35));
    this.scene.add(new THREE.HemisphereLight(0x5fe8ff, 0x22050f, 0.55));
    const key = new THREE.DirectionalLight(0xbfd8ff, 0.6);
    key.position.set(-10, 30, 12);
    this.scene.add(key);

    // arena
    this.floorMat = this.makeFloorMaterial();
    const floor = new THREE.Mesh(new THREE.CircleGeometry(ARENA_RADIUS + 0.6, 128), this.floorMat);
    floor.rotation.x = -Math.PI / 2;
    this.scene.add(floor);
    this.rimMat = new THREE.MeshBasicMaterial({ color: 0xff2a4a, toneMapped: false });
    const rim = new THREE.Mesh(new THREE.TorusGeometry(ARENA_RADIUS + 0.35, 0.17, 10, 180), this.rimMat);
    rim.rotation.x = Math.PI / 2;
    rim.position.y = 0.15;
    this.scene.add(rim);
    const rim2 = new THREE.Mesh(
      new THREE.TorusGeometry(ARENA_RADIUS + 1.6, 0.06, 6, 180),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(0.05, 0.45, 0.6), toneMapped: false }),
    );
    rim2.rotation.x = Math.PI / 2;
    rim2.position.y = 0.6;
    this.scene.add(rim2);
    this.scene.add(this.makePylons());
    this.motes = this.makeMotes();
    this.scene.add(this.motes);

    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    // half-resolution bloom so Iris Xe can run WebGL + OpenVINO side by side
    this.bloom = new UnrealBloomPass(new THREE.Vector2(window.innerWidth / 2, window.innerHeight / 2), 0.9, 0.4, 0.22);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());
    this.resize();

    this.input = new Input(this.renderer.domElement);
    this.fx = new ParticleFX(this.scene);
    this.weapons = new Weapons(this.scene);
    this.player = new Player(this.scene);
    this.provider = new LocalHeuristicSwarmProvider();
    this.swarm = new SwarmManager(this.scene, this.provider, this.fx, this.audio);
    this.boss = new Boss(this.scene, this.fx, this.audio);
    this.swarm.bossBoltHook = (x, z) => this.boss.boltHit(x, z, this);
    this.hud = new HudOverlay(hudRoot);

    this.player.onSlash = (e) => this.onSlash(e);
    this.player.onPlunge = (x, z) => this.onPlunge(x, z);
    this.player.onDash = () => this.audio.dash();
    this.player.onJump = () => this.audio.jump();
    this.player.reset();

    window.addEventListener('resize', () => this.resize());
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Escape') this.togglePause();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && this.state === 'playing') this.togglePause();
    });

    this.hud.showStart(() => this.start());
    this.lastNow = performance.now();
    this.renderer.setAnimationLoop((now) => this.frame(now));
  }

  // ------------------------------------------------------------------ CombatHost

  get playerPos(): THREE.Vector3 {
    return this.player.pos;
  }
  get time(): number {
    return this.missionTime;
  }

  incoming(kind: AttackKind, srcX: number, srcZ: number, hpDmg: number, postureDmg: number): Outcome {
    const p = this.player;
    const o = p.resolve(kind, srcX, srcZ, hpDmg, postureDmg, this.weapons.stance);
    const dx = srcX - p.pos.x;
    const dz = srcZ - p.pos.z;
    const dl = Math.hypot(dx, dz) || 1;
    const cx = p.pos.x + (dx / dl) * 0.9;
    const cz = p.pos.z + (dz / dl) * 0.9;
    switch (o) {
      case 'deflect':
        this.audio.clang();
        this.fx.spray(cx, 1.1, cz, -dz / dl, dx / dl, 14, 0xffd34d, 13);
        this.fx.spray(cx, 1.1, cz, dz / dl, -dx / dl, 14, 0xffd34d, 13);
        this.fx.burst(cx, 1.1, cz, 10, 0xfff2b0, 5, 0.25, 0.1, 0.5, 3);
        this.hitStop(0.055);
        this.shake(0.22, dx / dl, dz / dl);
        this.stats.deflects++;
        this.addScore(25);
        break;
      case 'guard':
        this.audio.guard();
        this.fx.spray(cx, 1.1, cz, -dx / dl, -dz / dl, 6, 0xc8f6ff, 7);
        this.shake(0.1, dx / dl, dz / dl);
        break;
      case 'guardbreak':
        this.audio.hurt();
        this.hud.hurt();
        this.floatText(p.pos.x, 2.4, p.pos.z, 'GUARD BROKEN', '#ff9a3d', 18);
        this.shake(0.55, dx / dl, dz / dl);
        break;
      case 'hit':
        this.audio.hurt();
        this.hud.hurt();
        this.fx.burst(p.pos.x, 1, p.pos.z, 16, 0xff3355, 7, 0.45, 0.13);
        this.hitStop(0.04);
        this.shake(0.4, dx / dl, dz / dl);
        break;
      case 'evade':
        if (kind === 'sweep' || kind === 'thrust') this.floatText(p.pos.x, 2.4, p.pos.z, 'EVADED', '#a8f0ff', 14);
        break;
      case 'mikiri':
        this.audio.mikiri();
        this.fx.burst(cx, 1.2, cz, 50, 0x7ff8ff, 14, 0.7, 0.18);
        this.fx.burst(cx, 1.2, cz, 30, 0xffd34d, 11, 0.6, 0.14);
        this.fx.ring(cx, cz, 0x7ff8ff, 6, 0.5);
        this.hitStop(0.09);
        this.slowMo(0.3);
        this.shake(0.7, dx / dl, dz / dl);
        this.stats.mikiris++;
        this.addScore(300);
        break;
    }
    return o;
  }

  floatText(x: number, y: number, z: number, text: string, color: string, size = 15): void {
    this.hud.floatText(x, y, z, text, color, size);
  }

  addScore(points: number): void {
    if (this.state === 'playing') this.score += points;
  }

  shake(amount: number, dirX = 0, dirZ = 0): void {
    this.shakeAmt = Math.min(1.4, Math.max(this.shakeAmt, amount));
    this.shakeDir.set(dirX, dirZ);
  }

  hitStop(seconds: number): void {
    this.hitStopT = Math.max(this.hitStopT, seconds);
  }

  slowMo(seconds: number): void {
    this.slowMoT = Math.max(this.slowMoT, seconds);
  }

  // ------------------------------------------------------------------ lifecycle

  start(): void {
    this.audio.init();
    this.resetMission();
    this.state = 'playing';
  }

  private resetMission(): void {
    this.missionTime = 0;
    this.score = 0;
    this.waves = makeWaves();
    this.waveIdx = -1;
    this.waveTime = 0;
    this.endT = -1;
    this.victory = false;
    this.lockOn = false;
    this.stressMode = false;
    this.stats.deflects = this.stats.mikiris = this.stats.deathblows = 0;
    this.weapons.reset();
    this.player.reset();
    this.swarm.reset();
    this.boss.reset();
    this.fx.clear();
    this.input.clearBuffers();
    this.camera.position.copy(this.player.pos).add(CAM_OFFSET);
    this.camTarget.copy(this.player.pos);
  }

  private togglePause(): void {
    if (this.state === 'playing') {
      this.state = 'paused';
      this.hud.showPause(true);
    } else if (this.state === 'paused') {
      this.state = 'playing';
      this.hud.showPause(false);
      this.input.clearBuffers();
      this.lastNow = performance.now();
    }
  }

  /** Intel Dashboard demo hook (Slice 3): spawn n agents and freeze the mission spawner. */
  stressTest(n: number): void {
    this.stressMode = true;
    this.swarm.stressTest(n, this.weapons.mutationsEnabled ? this.weapons.dominantResist() : -1);
    this.hud.banner(`STRESS TEST · ${n}`, 'RL swarm agents spawned', '#22e6ff', 1.6);
  }

  private resize(): void {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.composer.setSize(w, h);
    const pr = this.renderer.getPixelRatio();
    this.bloom.setSize(Math.round((w * pr) / 2), Math.round((h * pr) / 2));
  }

  // ------------------------------------------------------------------ frame

  private frame(now: number): void {
    const realDt = Math.min(0.05, Math.max(0, (now - this.lastNow) / 1000));
    this.lastNow = now;
    if (realDt > 0) this.fps += (1 / realDt - this.fps) * 0.05;

    if (this.state === 'playing') this.simulate(realDt);
    else if (this.state === 'ended' || this.state === 'menu') this.fx.update(realDt * 0.5);

    this.updateCamera(realDt);
    this.updateArena(now / 1000);
    this.hud.update(
      {
        hp: this.player.hp,
        maxHp: this.player.maxHp,
        posture: this.player.posture,
        maxPosture: this.player.maxPosture,
        stance: this.weapons.stance,
        resist: this.weapons.resist,
        mutationsEnabled: this.weapons.mutationsEnabled,
        score: this.score,
        wave: Math.max(1, this.waveIdx + 1),
        waveName: this.stressMode ? 'STRESS TEST' : (this.waves[Math.max(0, this.waveIdx)]?.name ?? ''),
        time: this.missionTime,
        alive: this.swarm.alive + (this.boss.active ? 1 : 0),
        fps: this.fps,
        deathblowReady: this.state === 'playing' && (this.swarm.deathblowCandidate >= 0 || this.boss.deathblowCandidate),
        lockOn: this.lockOn,
        boss: {
          visible: this.boss.active && this.boss.state !== 'intro',
          hp: this.boss.hp,
          maxHp: this.boss.maxHp,
          posture: this.boss.posture,
          maxPosture: this.boss.maxPosture,
          phase: this.boss.phase,
          resist: this.boss.resist,
        },
      },
      this.camera,
      realDt,
    );
    this.composer.render(realDt);
  }

  private simulate(realDt: number): void {
    let scale = 1;
    if (this.hitStopT > 0) {
      this.hitStopT -= realDt;
      scale = 0;
    } else if (this.slowMoT > 0) {
      this.slowMoT -= realDt;
      scale = 0.25;
    }
    this.zoomT = Math.max(0, this.zoomT - realDt);
    const dt = realDt * scale;
    this.missionTime += dt;

    this.handleStanceInput();
    if (this.input.consume('KeyF', 0.2) && this.boss.active) this.lockOn = !this.lockOn;

    // aim: mouse ray onto y=0, or locked boss
    this.raycaster.setFromCamera(this.input.ndc, this.camera);
    if (!this.raycaster.ray.intersectPlane(this.ground, this.aim)) this.aim.copy(this.player.front(5));
    if (this.lockOn && this.boss.targetable) this.aim.copy(this.boss.pos);

    // deathblow candidates (crimson reticle highlight + prompt)
    const p = this.player;
    this.boss.deathblowCandidate = this.boss.canDeathblow(p.pos.x, p.pos.z, 4.5);
    this.swarm.deathblowCandidate = this.boss.deathblowCandidate ? -1 : this.swarm.findDeathblow(p.pos.x, p.pos.z, p.yaw, 3.6);

    p.update(dt, this.input, this.aim.x, this.aim.z, this.weapons.stance, () => this.tryDeathblow());
    this.weapons.update(dt);
    this.swarm.update(dt, p, this.weapons, this, this.camera, realDt);
    this.boss.update(dt, p, this.weapons, this, this.swarm, this.camera);
    if (!this.stressMode) this.updateWaves(dt);
    this.fx.update(dt);
    this.audio.setIntensity(Math.min(1, this.swarm.alive / 30 + (this.boss.active ? 0.5 : 0)));

    // end conditions
    if (this.endT < 0) {
      if (p.dead) {
        this.endT = 1.6;
        this.victory = false;
        this.audio.defeat();
        this.hud.banner('HOST OVERWHELMED', 'The infection spreads…', '#ff2a4a', 1.6);
      } else if (this.boss.defeated) {
        this.endT = 3.0;
        this.victory = true;
      }
    } else {
      this.endT -= realDt;
      if (this.endT <= 0) this.finish();
    }
  }

  private finish(): void {
    this.state = 'ended';
    if (this.victory) this.audio.victory();
    const stats: RunStats = {
      victory: this.victory,
      score: this.score,
      durationS: this.missionTime,
      peakResistPct: this.weapons.peakResist,
      stanceSwitches: this.weapons.switches,
      kills: this.swarm.kills + (this.boss.state === 'dead' ? 1 : 0),
      deflects: this.stats.deflects,
      mikiris: this.stats.mikiris,
      deathblows: this.stats.deathblows,
      bossDefeated: this.boss.state === 'dead' || this.boss.state === 'dying',
    };
    this.hud.showEnd(stats, () => this.start());
  }

  private handleStanceInput(): void {
    let target = -1;
    if (this.input.consume('Digit1', 0.2)) target = 0;
    if (this.input.consume('Digit2', 0.2)) target = 1;
    if (this.input.consume('Digit3', 0.2)) target = 2;
    if (this.input.consume('KeyQ', 0.2)) target = this.weapons.stance + 2;
    if (this.input.consume('KeyE', 0.2)) {
      // E is contextual: Deathblow when a posture-broken target is in reach, else next stance
      if (!this.tryDeathblow()) target = this.weapons.stance + 1;
    }
    const w = this.input.takeWheel();
    if (w !== 0) target = this.weapons.stance + (w > 0 ? 1 : 2);
    if (target >= 0 && this.weapons.setStance(target)) {
      const s = this.weapons.stance;
      this.fx.ring(this.player.pos.x, this.player.pos.z, STANCE_COLORS[s], 2.2, 0.3);
      this.floatText(this.player.pos.x, 2.6, this.player.pos.z, `${STANCES[s].short} STANCE`, STANCE_CSS[s], 13);
      this.audio.windup();
    }
  }

  private tryDeathblow(): boolean {
    const p = this.player;
    if (this.boss.deathblowCandidate) {
      p.lungeTo(this.boss.pos.x, this.boss.pos.z, this.boss.radius + 1.3);
      const res = this.boss.deathblow(this, this.swarm);
      this.deathblowFX(this.boss.pos.x, this.boss.pos.z, true);
      this.stats.deathblows++;
      if (res === 'phase') {
        this.addScore(2000);
        p.heal(25);
        this.hud.banner('PHASE NODE LYSED', 'MRSA-Ω mutates into its Omega form', '#ff4060', 2.4);
      } else {
        this.addScore(5000);
        this.hud.banner('MRSA-Ω LYSED', 'Infection cleared', '#2bff88', 2.8);
      }
      this.boss.deathblowCandidate = false;
      return true;
    }
    const i = this.swarm.deathblowCandidate;
    if (i >= 0) {
      const ex = this.swarm.x[i];
      const ez = this.swarm.z[i];
      p.lungeTo(ex, ez, this.swarm.enemyRadius(i) + 1.0);
      const t = this.swarm.executeDeathblow(i, this);
      this.deathblowFX(ex, ez, t === EnemyType.Elite);
      this.stats.deathblows++;
      p.heal(t === EnemyType.Elite ? 15 : 4);
      this.floatText(ex, 2.6, ez, 'LYSIS', '#ff4060', t === EnemyType.Elite ? 24 : 16);
      this.swarm.deathblowCandidate = -1;
      return true;
    }
    return false;
  }

  private deathblowFX(x: number, z: number, big: boolean): void {
    this.audio.deathblow();
    this.slowMo(big ? 0.35 : 0.2);
    this.zoomT = big ? 0.6 : 0.3;
    this.shake(big ? 0.9 : 0.45);
    this.fx.ring(x, z, 0xff3050, big ? 9 : 4, 0.6);
  }

  private onSlash(e: SlashEvent): void {
    this.weapons.spawnSlash(e.x, this.player.y, e.z, e.yaw, e.stance, e.combo, STANCES[e.stance].dur);
    this.audio.slash(e.stance, e.combo);
    const out = this.slashOut;
    out.hits = out.resisted = out.effective = 0;
    this.swarm.applySlash(e, this.weapons, this, out);
    const b = this.boss.applySlash(e, this.weapons, this);
    if (b !== 0) {
      out.hits++;
      if (b < 0) out.resisted++;
    }
    this.weapons.addHits(e.stance, out.hits);
    if (out.hits > 0) {
      if (out.resisted > 0) this.audio.thud();
      else if (out.effective > 0) this.audio.effective();
      else this.audio.hit();
      this.hitStop(0.022);
      this.shake(0.08, Math.sin(e.yaw), Math.cos(e.yaw));
      this.addScore(out.hits * 10 + out.effective * 10);
    }
  }

  private onPlunge(x: number, z: number): void {
    this.audio.slam();
    this.fx.ring(x, z, STANCE_COLORS[this.weapons.stance], 4, 0.4);
    this.fx.burst(x, 0.3, z, 30, STANCE_COLORS[this.weapons.stance], 10, 0.5, 0.14, 0.9);
    this.swarm.applyRadial(x, z, 3.6, 16, 36, this);
    this.boss.applyRadial(x, z, 3.6, 20, 45, this);
    this.weapons.addHits(this.weapons.stance, 1);
    this.shake(0.5);
  }

  // ------------------------------------------------------------------ waves

  private updateWaves(dt: number): void {
    this.waveTime += dt;
    const next = this.waves[this.waveIdx + 1];
    const cur = this.waves[this.waveIdx];
    const curDone = !cur || (cur.rules.every((r) => r.spawned >= r.total) && this.swarm.alive === 0 && !cur.boss && this.waveTime > 6);
    if (next && (this.missionTime >= next.start || curDone)) this.beginWave(this.waveIdx + 1);

    const w = this.waves[this.waveIdx];
    if (!w) return;
    for (const r of w.rules) {
      if (r.spawned >= r.total) continue;
      r.timer -= dt;
      if (r.timer > 0 || this.swarm.countType(r.type) >= r.cap) continue;
      const resist = this.weapons.mutationsEnabled ? this.weapons.dominantResist() : -1;
      if (this.swarm.spawnEdge(r.type, resist, this.player.pos) >= 0) r.spawned++;
      r.timer = r.interval;
    }
  }

  private beginWave(i: number): void {
    this.waveIdx = i;
    this.waveTime = 0;
    const w = this.waves[i];
    if (w.mutations) this.weapons.mutationsEnabled = true;
    this.hud.banner(`WAVE ${i + 1} — ${w.name}`, w.sub, i === 2 ? '#ff2a4a' : i === 1 ? '#c58bff' : '#22e6ff', 3.2);
    this.audio.banner();
    if (w.boss) {
      this.boss.spawn();
      this.lockOn = true;
      this.shake(0.8);
    }
  }

  // ------------------------------------------------------------------ camera & arena

  private updateCamera(dt: number): void {
    const p = this.player.pos;
    this.tmpV.copy(p);
    if (this.lockOn && this.boss.targetable) this.tmpV.lerp(this.boss.pos, 0.22);
    this.camTarget.lerp(this.tmpV, 1 - Math.exp(-dt * 7));
    const zoom = 1 - 0.2 * Math.min(1, this.zoomT / 0.3);
    this.camDesired.copy(CAM_OFFSET).multiplyScalar(zoom).add(this.camTarget);
    if (this.lockOn && this.boss.targetable) this.camDesired.y += 2.5; // lock-on tilt
    this.camera.position.lerp(this.camDesired, 1 - Math.exp(-dt * 6));
    if (this.shakeAmt > 0.001) {
      const s = this.shakeAmt;
      this.camera.position.x += (Math.random() - 0.5) * s + this.shakeDir.x * s * 0.6;
      this.camera.position.y += (Math.random() - 0.5) * s * 0.6;
      this.camera.position.z += (Math.random() - 0.5) * s + this.shakeDir.y * s * 0.6;
      this.shakeAmt *= Math.exp(-dt * 9);
    }
    this.camera.lookAt(this.camTarget.x, 0.8, this.camTarget.z);
  }

  private updateArena(t: number): void {
    this.floorMat.uniforms.uTime.value = t;
    (this.floorMat.uniforms.uPlayer.value as THREE.Vector2).set(this.player.pos.x, -this.player.pos.z);
    const danger = this.boss.active ? 1 : this.waveIdx >= 1 ? 0.5 : 0;
    this.floorMat.uniforms.uDanger.value += (danger - (this.floorMat.uniforms.uDanger.value as number)) * 0.02;
    const pulse = 0.6 + 0.4 * Math.sin(t * (2 + danger * 2));
    this.rimMat.color.setRGB(1.1 * pulse + 0.2, 0.06 * pulse, 0.16 * pulse);
    this.motes.rotation.y = t * 0.015;
  }

  private makeFloorMaterial(): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uPlayer: { value: new THREE.Vector2() },
        uDanger: { value: 0 },
        uR: { value: ARENA_RADIUS },
      },
      vertexShader: /* glsl */ `
        varying vec2 vP;
        void main() {
          vP = position.xy;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform vec2 uPlayer;
        uniform float uDanger;
        uniform float uR;
        varying vec2 vP;
        float line(float coord, float width) {
          float w = fwidth(coord) * width;
          float f = abs(fract(coord - 0.5) - 0.5);
          return 1.0 - smoothstep(0.0, w, f);
        }
        void main() {
          float r = length(vP);
          float a = atan(vP.y, vP.x);
          float ringC = r / 2.0;
          float rings = line(ringC, 1.2);
          float spokeC = a / 6.2831853 * 32.0;
          float spokes = line(spokeC, 1.2) * smoothstep(4.0, 8.0, r);
          float pulse = 0.5 + 0.5 * sin(r * 0.55 - uTime * 2.2);
          vec3 base = mix(vec3(0.012, 0.022, 0.05), vec3(0.07, 0.012, 0.03), smoothstep(8.0, uR, r));
          vec3 cyan = vec3(0.1, 0.75, 1.0);
          vec3 crimson = vec3(1.0, 0.1, 0.22);
          vec3 gridCol = mix(cyan, crimson, clamp(uDanger * smoothstep(6.0, uR, r), 0.0, 1.0));
          // keep the grid under the bloom threshold so only gameplay objects glow
          float grid = max(rings, spokes * 0.5) * (0.035 + 0.06 * pulse);
          // cellular membrane noise
          float cells = 0.5 + 0.5 * sin(vP.x * 1.3 + sin(vP.y * 0.9 + uTime * 0.3) * 2.0) * sin(vP.y * 1.1 + sin(vP.x * 0.7) * 2.0);
          vec3 col = base + gridCol * grid + vec3(0.006, 0.014, 0.026) * cells;
          // player halo
          float pd = length(vP - uPlayer);
          col += cyan * 0.06 * exp(-pd * pd / 5.0);
          // glowing boundary
          col += crimson * (0.35 + 0.25 * pulse) * smoothstep(uR - 1.2, uR, r) * (1.0 - smoothstep(uR, uR + 0.6, r));
          gl_FragColor = vec4(col, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
  }

  private makePylons(): THREE.InstancedMesh {
    const n = 24;
    const mesh = new THREE.InstancedMesh(
      new THREE.CapsuleGeometry(0.22, 1.6, 4, 8),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(0.1, 0.6, 0.85), toneMapped: false }),
      n,
    );
    const m = new THREE.Matrix4();
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      m.makeTranslation(Math.cos(a) * (ARENA_RADIUS + 1.6), 1.0, Math.sin(a) * (ARENA_RADIUS + 1.6));
      mesh.setMatrixAt(i, m);
    }
    return mesh;
  }

  private makeMotes(): THREE.Points {
    const n = 600;
    const pos = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = 6 + Math.random() * 45;
      pos[i * 3] = Math.cos(a) * r;
      pos[i * 3 + 1] = 0.5 + Math.random() * 14;
      pos[i * 3 + 2] = Math.sin(a) * r;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    return new THREE.Points(
      geo,
      new THREE.PointsMaterial({
        color: new THREE.Color(0.4, 0.9, 1.4),
        size: 0.12,
        transparent: true,
        opacity: 0.35,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        toneMapped: false,
      }),
    );
  }
}
