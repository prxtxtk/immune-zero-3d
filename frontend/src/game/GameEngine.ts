import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { getBenchmarks, getHealth, WS_URL, type ServerMode } from '../api/client';
import { IntelWebSocketSwarmProvider } from '../ai/IntelWebSocketSwarmProvider';
import { LocalHeuristicSwarmProvider } from '../ai/LocalHeuristicSwarmProvider';
import type { SwarmProvider } from '../ai/SwarmProvider';
import { EndModal, type EndStats } from '../ui/EndModal';
import { HudOverlay } from '../ui/HudOverlay';
import { ENGINE_LABELS, IntelDashboard } from '../ui/IntelDashboard';
import { AudioSynth } from './AudioSynth';
import { Boss } from './Boss';
import { Input } from './Input';
import { ParticleFX } from './ParticleFX';
import { Player, SHOCKWAVE_COOLDOWN, WHIRL_COOLDOWN, type SlashEvent } from './Player';
import { SwarmManager, type SlashResult } from './SwarmManager';
import { RESOLVE_GAIN, STANCES, Weapons } from './Weapons';
import {
  ARENA_RADIUS,
  EnemyType,
  STANCE_COLORS,
  STANCE_CSS,
  angleDiff,
  clamp,
  type AttackKind,
  type CombatHost,
  type EnemyTypeId,
  type Outcome,
} from './types';

// third-person over-the-shoulder rig
const CAM_FOV = 58;
const CAM_FOV_PUNCH = 65;
const CAM_DIST = 8.5;
const CAM_HEIGHT = 3.4;
const CAM_SHOULDER = 0.8;
const CAM_LOOK_Y = 1.6;
const CAM_LOOK_AHEAD = 3.0;
/** pitch that puts the camera at CAM_HEIGHT with the boom pivoting at CAM_LOOK_Y */
const CAM_PITCH0 = Math.asin((CAM_HEIGHT - CAM_LOOK_Y) / CAM_DIST);
const MOUSE_SENS = 0.0024;
const LOCK_RANGE = 24;
const SHOCK_RADIUS = 9;
/** Phage Severance: real-time slow-mo charge and its time scale. */
const SEVERANCE_CHARGE = 0.25;
const SEVERANCE_SCALE = 0.35;
const SEVERANCE_RADIUS = 12;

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
type LockTarget = { kind: 'boss' } | { kind: 'swarm'; slot: number; id: number };

/** Owns the Three.js scene, the 60 FPS loop, combat routing, waves and the third-person camera. */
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
  readonly dashboard: IntelDashboard;
  private readonly endModal: EndModal;
  provider: SwarmProvider;
  /** Set when the backend reports local_intel mode; null = hosted / browser heuristic. */
  intel: IntelWebSocketSwarmProvider | null = null;
  private intelEngines: string[] = [];
  private serverMode: ServerMode = 'hosted';
  private stressN = 0;

  private state: GameState = 'menu';
  private missionTime = 0;
  private score = 0;
  private waves = makeWaves();
  private waveIdx = -1;
  private waveTime = 0;
  /** Stress-test mode pauses the mission spawner. */
  stressMode = false;
  private lock: LockTarget | null = null;
  private endT = -1;
  private victory = false;

  private hitStopT = 0;
  private slowMoT = 0;
  private sevChargeT = 0;
  private sevZoom = 0;
  private bloomDuck = 0;
  private wasSeveranceReady = false;
  private zoomT = 0;
  private shakeAmt = 0;
  private readonly shakeDir = new THREE.Vector2();

  // camera rig state
  private camYaw = Math.PI;
  private camPitch = CAM_PITCH0;
  private fovKick = 0;
  private recoil = 0;
  private readonly camLook = new THREE.Vector3();
  private readonly camDesired = new THREE.Vector3();
  private readonly lookDesired = new THREE.Vector3();
  private readonly lockPos = new THREE.Vector3();
  private readonly look2 = new THREE.Vector2();
  private readonly lockMarker: THREE.Mesh;
  private hadPointerLock = false;

  private readonly stats = { deflects: 0, mikiris: 0, deathblows: 0 };
  private fps = 60;
  private lastNow = 0;

  private readonly floorMat: THREE.ShaderMaterial;
  private readonly rimMat: THREE.MeshBasicMaterial;
  private readonly sporeMat: THREE.ShaderMaterial;
  private readonly pillarMats: THREE.MeshBasicMaterial[] = [];
  private readonly slashOut: SlashResult = { hits: 0, resisted: 0, effective: 0, unresisted: 0 };

  constructor(stage: HTMLElement, hudRoot: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.1;
    stage.appendChild(this.renderer.domElement);

    this.scene.background = new THREE.Color(0x060914);
    this.scene.fog = new THREE.FogExp2(0x070b18, 0.018);

    this.camera = new THREE.PerspectiveCamera(CAM_FOV, window.innerWidth / window.innerHeight, 0.1, 260);

    // lighting: ambient + cyan hemisphere + soft key; player carries its own point light
    this.scene.add(new THREE.AmbientLight(0x3a4670, 0.45));
    this.scene.add(new THREE.HemisphereLight(0x5fe8ff, 0x22050f, 0.7));
    const key = new THREE.DirectionalLight(0xbfd8ff, 0.9);
    key.position.set(-10, 30, 12);
    this.scene.add(key);
    const rimLight = new THREE.DirectionalLight(0xff3060, 0.5);
    rimLight.position.set(12, 8, -20);
    this.scene.add(rimLight);

    // arena floor + boundary
    this.floorMat = this.makeFloorMaterial();
    const floor = new THREE.Mesh(new THREE.CircleGeometry(ARENA_RADIUS + 0.6, 128), this.floorMat);
    floor.rotation.x = -Math.PI / 2;
    this.scene.add(floor);
    this.rimMat = new THREE.MeshBasicMaterial({ color: 0xff2a4a, toneMapped: false });
    const rim = new THREE.Mesh(new THREE.TorusGeometry(ARENA_RADIUS + 0.35, 0.17, 10, 180), this.rimMat);
    rim.rotation.x = Math.PI / 2;
    rim.position.y = 0.15;
    this.scene.add(rim);
    this.buildEnvironment();
    this.sporeMat = this.makeSporeMaterial();
    this.scene.add(this.makeSpores());

    this.lockMarker = new THREE.Mesh(
      new THREE.RingGeometry(0.32, 0.42, 4, 1, Math.PI / 4),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(2.4, 2.4, 2.4), transparent: true, depthTest: false, depthWrite: false, toneMapped: false, side: THREE.DoubleSide }),
    );
    this.lockMarker.renderOrder = 20;
    this.lockMarker.visible = false;
    this.scene.add(this.lockMarker);

    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    // half-resolution bloom so the Intel iGPU can run WebGL + OpenVINO side by side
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
    this.dashboard = new IntelDashboard(document.body, {
      onEngine: (e) => this.setEngine(e),
      onStress: (n) => (n > 0 ? this.stressTest(n) : this.exitStress()),
    });
    this.endModal = new EndModal(document.body);
    void this.connectBackend();

    this.player.onSlash = (e) => this.onSlash(e);
    this.player.onPlunge = (x, z) => this.onPlunge(x, z);
    this.player.onDash = () => {
      this.audio.dash();
      this.fovKick = Math.max(this.fovKick, 0.8);
    };
    this.player.onJump = () => this.audio.jump();
    this.player.onShockwave = (x, z) => this.castShockwave(x, z);
    this.player.onWhirl = () => {
      this.audio.whirl();
      this.fovKick = Math.max(this.fovKick, 0.4);
    };
    this.player.onSeveranceRequest = () => this.beginSeverance();
    this.player.reset();
    this.snapCamera();

    // audio: unlock on the very first gesture anywhere; M toggles mute; HUD speaker button
    this.audio.installUnlock();
    this.hud.onToggleMute = () => {
      this.audio.init();
      this.audio.toggleMute();
    };
    this.hud.onVolume = (v) => {
      this.audio.init();
      this.audio.setVolume(v);
    };
    window.addEventListener('keydown', (e) => {
      if (e.repeat) return;
      if (e.code === 'KeyM') this.audio.toggleMute();
      // demo hotkeys that work without freeing the mouse: B cycles engine, N cycles stress test
      if (e.code === 'KeyB' && this.intel && this.intelEngines.length) {
        const i = this.intelEngines.indexOf(this.intel.engine);
        this.setEngine(this.intelEngines[(i + 1) % this.intelEngines.length]);
      }
      if (e.code === 'KeyN') {
        const seq = [32, 64, 128, 0];
        const next = seq[(seq.indexOf(this.stressN) + 1) % seq.length];
        if (next > 0) this.stressTest(next);
        else this.exitStress();
      }
    });

    window.addEventListener('resize', () => this.resize());
    window.addEventListener('keydown', (e) => {
      // Escape while pointer-locked only releases the cursor (handled by pointerlockchange)
      if (e.code === 'Escape' && !this.input.locked) this.togglePause();
    });
    this.renderer.domElement.addEventListener('click', () => {
      if (this.state === 'playing') this.input.requestLock();
    });
    document.addEventListener('pointerlockchange', () => {
      if (this.input.locked) {
        this.hadPointerLock = true;
      } else if (this.state === 'playing' && this.hadPointerLock) {
        // Escape released the cursor: pause so HUD/menus are clickable
        this.togglePause();
      }
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && this.state === 'playing') this.togglePause();
    });

    this.hud.showStart(() => {
      this.start();
      this.input.requestLock();
    });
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
        // bright radial gold spark fountain + side sprays
        this.fx.burst(cx, 1.5, cz, 34, 0xffd34d, 12, 0.55, 0.11, 0.95, 3.2, 14);
        this.fx.spray(cx, 1.5, cz, -dz / dl, dx / dl, 12, 0xffe9a0, 14);
        this.fx.spray(cx, 1.5, cz, dz / dl, -dx / dl, 12, 0xffe9a0, 14);
        this.fx.ring(cx, cz, 0xffd34d, 1.8, 0.22);
        this.hitStop(0.06);
        this.shake(0.2, dx / dl, dz / dl);
        this.recoil = 1; // camera micro-kick
        this.stats.deflects++;
        this.weapons.addResolve(RESOLVE_GAIN.deflect);
        this.floatText(cx, 2.4, cz, 'DEFLECT', '#ffd34d', 15);
        this.addScore(25);
        break;
      case 'guard':
        this.audio.guard();
        this.fx.spray(cx, 1.4, cz, -dx / dl, -dz / dl, 6, 0xc8f6ff, 7);
        this.shake(0.1, dx / dl, dz / dl);
        this.recoil = Math.max(this.recoil, 0.4);
        break;
      case 'guardbreak':
        this.audio.hurt();
        this.hud.hurt();
        this.floatText(p.pos.x, 2.6, p.pos.z, 'GUARD BROKEN', '#ff9a3d', 18);
        this.shake(0.55, dx / dl, dz / dl);
        break;
      case 'hit':
        this.audio.hurt();
        this.hud.hurt();
        this.fx.burst(p.pos.x, 1.2, p.pos.z, 16, 0xff3355, 7, 0.45, 0.13);
        this.hitStop(0.04);
        this.shake(0.4, dx / dl, dz / dl);
        break;
      case 'evade':
        if (kind === 'sweep' || kind === 'thrust') this.floatText(p.pos.x, 2.6, p.pos.z, 'EVADED', '#a8f0ff', 14);
        break;
      case 'mikiri':
        this.audio.mikiri();
        this.fx.burst(cx, 1.4, cz, 50, 0x7ff8ff, 14, 0.7, 0.18);
        this.fx.burst(cx, 1.4, cz, 30, 0xffd34d, 11, 0.6, 0.14);
        this.fx.ring(cx, cz, 0x7ff8ff, 6, 0.5);
        this.hitStop(0.09);
        this.slowMo(0.3);
        this.shake(0.7, dx / dl, dz / dl);
        this.fovKick = 1;
        this.stats.mikiris++;
        this.weapons.addResolve(RESOLVE_GAIN.mikiri);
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
    this.shakeAmt = Math.min(1.2, Math.max(this.shakeAmt, amount * 0.7));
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
    this.lock = null;
    this.stressMode = false;
    this.stressN = 0;
    this.sevChargeT = 0;
    this.wasSeveranceReady = false;
    this.stats.deflects = this.stats.mikiris = this.stats.deathblows = 0;
    this.weapons.reset();
    this.player.reset();
    this.swarm.reset();
    this.boss.reset();
    this.fx.clear();
    this.input.clearBuffers();
    this.camYaw = Math.PI;
    this.camPitch = CAM_PITCH0;
    this.snapCamera();
  }

  private togglePause(): void {
    if (this.state === 'playing') {
      this.state = 'paused';
      this.hud.showPause(true, () => this.togglePause());
    } else if (this.state === 'paused') {
      this.state = 'playing';
      this.hud.showPause(false, () => {});
      this.input.clearBuffers();
      this.input.requestLock();
      this.lastNow = performance.now();
    }
  }

  /** Intel Dashboard demo hook (Slice 3): spawn n agents and freeze the mission spawner. */
  stressTest(n: number): void {
    if (this.state === 'menu' || this.state === 'ended') {
      this.hud.hideModal();
      this.endModal.hide();
      this.start();
    }
    this.stressMode = true;
    this.stressN = n;
    this.swarm.stressTest(n, this.weapons.mutationsEnabled ? this.weapons.dominantResist() : -1);
    const brain = this.intel?.live ? ENGINE_LABELS[this.intel.engine] : 'browser heuristic';
    this.hud.banner(`STRESS TEST · ${n}`, `RL swarm agents · ${brain}`, '#22e6ff', 1.6);
  }

  /** Leave the stress test: clear the arena and let the mission spawner resume. */
  exitStress(): void {
    if (!this.stressMode) return;
    this.stressMode = false;
    this.stressN = 0;
    this.swarm.reset();
    this.hud.banner('MISSION RESUMED', '', '#22e6ff', 1.2);
  }

  setEngine(engine: string): void {
    if (!this.intel || !this.intelEngines.includes(engine)) return;
    this.intel.setEngine(engine);
    if (this.state === 'playing') this.floatText(this.player.pos.x, 3.2, this.player.pos.z, ENGINE_LABELS[engine] ?? engine, '#22e6ff', 14);
  }

  /** Probe the backend: local_intel -> OpenVINO WebSocket brain; otherwise stay on the browser heuristic. */
  private async connectBackend(): Promise<void> {
    const health = await getHealth();
    if (health?.mode === 'local_intel' && health.engines.length > 0) {
      this.serverMode = 'local_intel';
      this.intelEngines = health.engines;
      const def = health.engines.includes('openvino_cpu_int8') ? 'openvino_cpu_int8' : health.engines[0];
      this.intel = new IntelWebSocketSwarmProvider(WS_URL, def);
      this.provider = this.intel;
      this.swarm.provider = this.intel;
      this.dashboard.setMode('local', health.engines);
      const bench = await getBenchmarks();
      if (bench) this.dashboard.setBenchmarks(bench);
    } else {
      this.serverMode = 'hosted';
      this.dashboard.setMode('hosted', []);
      // backend unreachable (not merely hosted): keep probing so starting it later upgrades live
      if (health === null) window.setTimeout(() => void this.connectBackend(), 4000);
    }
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
        lockOn: this.lock !== null,
        aiLabel: this.intel ? (this.intel.live ? `Intel ${ENGINE_LABELS[this.intel.engine] ?? this.intel.engine}` : 'Heuristic fallback') : 'Local Heuristic',
        pointerLocked: this.input.locked,
        playing: this.state === 'playing',
        shockCd: this.player.shockCd,
        shockMax: SHOCKWAVE_COOLDOWN,
        whirlCd: this.player.whirlCd,
        whirlMax: WHIRL_COOLDOWN,
        resolve: this.weapons.resolve,
        harmony: this.weapons.harmony,
        severanceReady: this.weapons.severanceReady,
        muted: this.audio.muted,
        volume: this.audio.level,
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
    this.dashboard.update({ fps: this.fps, provider: this.intel, stressN: this.stressN, agents: this.swarm.alive }, realDt);
    this.composer.render(realDt);
  }

  private simulate(realDt: number): void {
    let scale = 1;
    if (this.sevChargeT > 0) {
      // Phage Severance charge: dramatic 0.35x slow-mo, then release
      this.sevChargeT -= realDt;
      scale = SEVERANCE_SCALE;
      if (this.sevChargeT <= 0) this.releaseSeverance();
    } else if (this.hitStopT > 0) {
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
    if (this.input.consume('KeyF', 0.2) || this.input.consume('Mouse1', 0.2)) this.toggleLock();
    const hasLock = this.resolveLock();

    // deathblow candidates (crimson reticle highlight + prompt)
    const p = this.player;
    this.boss.deathblowCandidate = this.boss.canDeathblow(p.pos.x, p.pos.z, 4.5);
    this.swarm.deathblowCandidate = this.boss.deathblowCandidate ? -1 : this.swarm.findDeathblow(p.pos.x, p.pos.z, p.yaw, 3.6);

    const lockYaw = hasLock ? Math.atan2(this.lockPos.x - p.pos.x, this.lockPos.z - p.pos.z) : null;
    p.update(dt, this.input, this.camYaw, lockYaw, this.weapons.stance, () => this.tryDeathblow());
    this.weapons.update(dt);
    this.fx.cueBegin();
    this.swarm.update(dt, p, this.weapons, this, this.camera, realDt);
    this.boss.update(dt, p, this.weapons, this, this.swarm, this.camera);
    this.fx.cueEnd(this.camera);
    const ready = this.weapons.severanceReady;
    if (ready && !this.wasSeveranceReady) {
      this.audio.ready();
      this.hud.banner('PHAGE SEVERANCE READY', 'Press X', '#ffd34d', 1.4);
    }
    this.wasSeveranceReady = ready;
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
    this.lock = null;
    if (this.victory) this.audio.victory();
    if (this.input.locked) document.exitPointerLock();
    const stats: EndStats = {
      victory: this.victory,
      score: this.score,
      durationS: this.missionTime,
      peakResistPct: this.weapons.peakResist,
      peakPerStance: [...this.weapons.peakPer],
      hitsPerStance: [...this.weapons.hitsPer],
      stanceSwitches: this.weapons.switches,
      kills: this.swarm.kills + (this.boss.state === 'dead' ? 1 : 0),
      deflects: this.stats.deflects,
      mikiris: this.stats.mikiris,
      deathblows: this.stats.deathblows,
      bossDefeated: this.boss.state === 'dead' || this.boss.state === 'dying',
      mode: this.serverMode,
    };
    this.endModal.show(stats, () => {
      this.start();
      this.input.requestLock();
    });
  }

  // ------------------------------------------------------------------ lock-on

  private toggleLock(): void {
    if (this.lock) {
      this.lock = null;
      return;
    }
    const p = this.player.pos;
    if (this.boss.targetable && Math.hypot(this.boss.pos.x - p.x, this.boss.pos.z - p.z) < LOCK_RANGE + 6) {
      this.lock = { kind: 'boss' };
      return;
    }
    const i = this.swarm.findLockTarget(p.x, p.z, this.camYaw, LOCK_RANGE);
    if (i >= 0) this.lock = { kind: 'swarm', slot: i, id: this.swarm.idOf(i) };
  }

  /** Validates the lock target and writes its framing point into lockPos. */
  private resolveLock(): boolean {
    const l = this.lock;
    if (!l) return false;
    if (l.kind === 'boss') {
      // keep framing through the intro rise and phase transitions; release once it's dying
      if (!this.boss.active || this.boss.defeated) {
        this.lock = null;
        return false;
      }
      this.lockPos.set(this.boss.pos.x, this.boss.centerY, this.boss.pos.z);
      return true;
    }
    if (!this.swarm.isAlive(l.slot, l.id)) {
      // target died: hop to the next one in view (Sekiro-style), else release
      const p = this.player.pos;
      const i = this.swarm.findLockTarget(p.x, p.z, this.camYaw, LOCK_RANGE);
      if (i < 0) {
        this.lock = null;
        return false;
      }
      l.slot = i;
      l.id = this.swarm.idOf(i);
    }
    this.lockPos.set(this.swarm.x[l.slot], this.swarm.centerY(l.slot), this.swarm.z[l.slot]);
    return true;
  }

  // ------------------------------------------------------------------ combat routing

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
      this.floatText(this.player.pos.x, 2.8, this.player.pos.z, `${STANCES[s].short} STANCE`, STANCE_CSS[s], 13);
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
      this.breathOfLife();
      if (res === 'phase') {
        this.addScore(2000);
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
      this.breathOfLife();
      this.floatText(ex, 2.8, ez, 'LYSIS', '#ff4060', t === EnemyType.Elite ? 24 : 16);
      this.swarm.deathblowCandidate = -1;
      return true;
    }
    return false;
  }

  /** Breath of Life: every Lysis Deathblow restores +15 Vitality and +30% Bio-Resolve. */
  private breathOfLife(): void {
    const p = this.player;
    p.heal(15);
    this.weapons.addResolve(RESOLVE_GAIN.deathblow);
    this.floatText(p.pos.x, 2.9, p.pos.z, '+15 VITALITY', '#2bff88', 15);
    this.fx.burst(p.pos.x, 1.2, p.pos.z, 16, 0x2bff88, 4, 0.7, 0.1, 0.95, 2, -2);
  }

  private deathblowFX(x: number, z: number, big: boolean): void {
    this.audio.deathblow();
    this.slowMo(big ? 0.35 : 0.2);
    this.zoomT = big ? 0.9 : 0.45; // low-angle execution cam
    this.shake(big ? 0.9 : 0.45);
    this.fx.ring(x, z, 0xff3050, big ? 9 : 4, 0.6);
  }

  private onSlash(e: SlashEvent): void {
    if (e.kind === 'slash') {
      this.weapons.spawnSlash(e.x, this.player.y, e.z, e.yaw, e.stance, e.combo, STANCES[e.stance].dur);
      this.audio.slash(e.stance, e.combo);
    } else if (e.kind === 'whirl') {
      this.fx.ring(e.x, e.z, STANCE_COLORS[e.stance], (e.range ?? 4) + 0.5, 0.3);
      this.fx.burst(e.x, 1.2, e.z, 18, STANCE_COLORS[e.stance], 9, 0.4, 0.1, 0.2);
    }
    const out = this.slashOut;
    out.hits = out.resisted = out.effective = out.unresisted = 0;
    this.swarm.applySlash(e, this.weapons, this, out);
    const b = this.boss.applySlash(e, this.weapons, this);
    if (b !== 0) {
      out.hits++;
      if (b < 0) out.resisted++;
      else out.unresisted++;
    }
    if (e.kind === 'severance') {
      if (out.hits > 0) this.addScore(out.hits * 50);
      return;
    }
    this.weapons.addHits(e.stance, out.hits);
    if (out.hits > 0) this.weapons.markHarmony(e.stance); // Tri-Stance Harmony pip
    if (out.unresisted > 0) this.weapons.addResolve(RESOLVE_GAIN.unresistedHit);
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
    this.weapons.addResolve(RESOLVE_GAIN.airSlam);
    this.shake(0.5);
  }

  // ------------------------------------------------------------------ abilities

  /** R — Cytokine Shockwave: expanding cyan wall, knockback, bolt vaporize, AoE posture. */
  private castShockwave(x: number, z: number): void {
    this.audio.shockwave();
    this.fx.wall(x, z, 0x22e6ff, SHOCK_RADIUS, 0.55, 1.8);
    this.fx.ring(x, z, 0x7ff8ff, SHOCK_RADIUS, 0.5);
    this.fx.burst(x, 1, z, 28, 0x22e6ff, 14, 0.5, 0.11, 0.3, 1.4);
    const hit = this.swarm.applyRadial(x, z, SHOCK_RADIUS, 8, 34, this, 18);
    const vapor = this.swarm.vaporizeBolts(x, z, SHOCK_RADIUS + 0.5);
    this.boss.applyRadial(x, z, SHOCK_RADIUS, 0, 30, this);
    if (vapor > 0) this.floatText(x, 2.6, z, `${vapor} SPORES VAPORIZED`, '#9ff8ff', 13);
    this.addScore(hit * 15);
    this.shake(0.45);
    this.fovKick = Math.max(this.fovKick, 0.5);
    this.bloomDuck = Math.max(this.bloomDuck, 0.6);
  }

  /** X — Phage Severance gate: 100% Bio-Resolve AND Tri-Stance Harmony. */
  private beginSeverance(): boolean {
    if (!this.weapons.severanceReady || this.sevChargeT > 0) return false;
    this.sevChargeT = SEVERANCE_CHARGE;
    this.sevZoom = 1; // micro push-in (stays high so the blast walls never cross the lens)
    this.bloomDuck = 1;
    this.audio.severanceCharge();
    const p = this.player.pos;
    this.floatText(p.x, 3.2, p.z, 'PHAGE SEVERANCE', '#ffffff', 22);
    this.fx.burst(p.x, 2.5, p.z, 20, 0x22e6ff, 3, 0.4, 0.1, 0.9, 2, -3);
    this.fx.burst(p.x, 2.5, p.z, 20, 0xffb020, 3, 0.4, 0.1, 0.9, 2, -3);
    this.fx.burst(p.x, 2.5, p.z, 20, 0x2bff88, 3, 0.4, 0.1, 0.9, 2, -3);
    return true;
  }

  /** 360° Triple-Helix Crescent: true damage r=12, shatters projectiles, purifies AMR −35%. */
  private releaseSeverance(): void {
    const p = this.player;
    const x = p.pos.x;
    const z = p.pos.z;
    p.releaseSeverance(this.weapons.stance); // emits the true-damage 360° slash event
    this.swarm.vaporizeBolts(x, z, SEVERANCE_RADIUS + 0.5);
    this.weapons.consumeSeverance();
    this.audio.severance();
    const cols = STANCE_COLORS;
    for (let k = 0; k < 3; k++) {
      this.fx.wall(x, z, cols[k], SEVERANCE_RADIUS * (0.86 + k * 0.07), 0.6 + k * 0.12, 1.3 - k * 0.3);
      this.fx.ring(x, z, cols[k], SEVERANCE_RADIUS + k * 0.6, 0.55 + k * 0.15);
      this.fx.burst(x, 1.2, z, 24, cols[k], 16, 0.7, 0.12, 0.4, 1.3);
    }
    // vertical light pillars spiralling out through the blast radius (never on top of the camera)
    const cam = this.camera.position;
    for (let k = 0; k < 12; k++) {
      const a = k * 2.399963 + this.missionTime;
      const r = 2.5 + (k / 12) * (SEVERANCE_RADIUS - 2.5);
      const px = x + Math.cos(a) * r;
      const pz = z + Math.sin(a) * r;
      if (Math.hypot(px - cam.x, pz - cam.z) < 4) continue;
      this.fx.pillar(px, pz, cols[k % 3], 0.7 + (k % 4) * 0.08);
    }
    this.floatText(x, 3.4, z, 'AMR PURIFIED −35%', '#ffffff', 17);
    this.bloomDuck = 1;
    this.hitStop(0.08);
    this.shake(1.1);
    this.fovKick = 1;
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
      this.lock = { kind: 'boss' };
      this.shake(0.8);
    }
  }

  // ------------------------------------------------------------------ third-person camera

  private snapCamera(): void {
    this.computeCameraGoal(0);
    this.camera.position.copy(this.camDesired);
    this.camLook.copy(this.lookDesired);
    this.camera.lookAt(this.camLook);
  }

  /** Writes desired camera position + look point for the current rig state. */
  private computeCameraGoal(zoomK: number): void {
    const p = this.player.pos;
    const fx = Math.sin(this.camYaw);
    const fz = Math.cos(this.camYaw);
    const rx = -fz; // right vector of (sin, cos)
    const rz = fx;
    // deathblow: drop to a low, close execution angle
    const dist = CAM_DIST * (1 - 0.42 * zoomK) * (1 - 0.18 * this.sevZoom) - this.recoil * 0.6;
    const pitch = this.camPitch * (1 - 0.75 * zoomK) - 0.05 * zoomK;
    const shoulder = CAM_SHOULDER * (1 + 0.6 * zoomK);
    const pivotY = p.y * 0.5 + CAM_LOOK_Y - 0.5 * zoomK;
    const px = p.x + rx * shoulder;
    const pz = p.z + rz * shoulder;
    const horiz = Math.cos(pitch) * dist;
    this.camDesired.set(px - fx * horiz, Math.max(0.5, pivotY + Math.sin(pitch) * dist), pz - fz * horiz);

    if (this.lock && this.lock.kind) {
      // frame the player in the foreground and the target ahead of us
      const tFrame = this.lock.kind === 'boss' ? 0.42 : 0.5;
      this.lookDesired.set(
        p.x + (this.lockPos.x - p.x) * tFrame + rx * shoulder * 0.4,
        CAM_LOOK_Y + (this.lockPos.y - CAM_LOOK_Y) * 0.45,
        p.z + (this.lockPos.z - p.z) * tFrame + rz * shoulder * 0.4,
      );
    } else {
      this.lookDesired.set(px + fx * CAM_LOOK_AHEAD, pivotY, pz + fz * CAM_LOOK_AHEAD);
    }
  }

  private updateCamera(dt: number): void {
    const playing = this.state === 'playing';
    this.input.takeLook(this.look2);
    const hasLock = playing && this.lock !== null && this.resolveLockSafe();

    if (playing && !hasLock) {
      this.camYaw -= this.look2.x * MOUSE_SENS;
      this.camPitch = clamp(this.camPitch + this.look2.y * MOUSE_SENS * 0.8, -0.12, 0.95);
    } else if (hasLock) {
      // Sekiro lock-on: camera swings behind the player, facing the target
      const p = this.player.pos;
      const want = Math.atan2(this.lockPos.x - p.x, this.lockPos.z - p.z);
      this.camYaw += angleDiff(this.camYaw, want) * (1 - Math.exp(-dt * 7));
      const wantPitch = this.lock?.kind === 'boss' ? 0.16 : CAM_PITCH0 * 0.9;
      this.camPitch += (wantPitch - this.camPitch) * (1 - Math.exp(-dt * 4));
    } else if (this.state === 'menu') {
      this.camYaw += dt * 0.08; // slow attract-mode orbit
    }

    const zoomK = Math.min(1, this.zoomT / 0.3);
    this.computeCameraGoal(zoomK);
    const k = 1 - Math.exp(-dt * 12);
    this.camera.position.lerp(this.camDesired, k);
    this.camLook.lerp(this.lookDesired, 1 - Math.exp(-dt * 14));

    if (this.shakeAmt > 0.001) {
      const s = this.shakeAmt * 0.5;
      this.camera.position.x += (Math.random() - 0.5) * s + this.shakeDir.x * s * 0.5;
      this.camera.position.y += (Math.random() - 0.5) * s * 0.7;
      this.camera.position.z += (Math.random() - 0.5) * s + this.shakeDir.y * s * 0.5;
      this.shakeAmt *= Math.exp(-dt * 10);
    }
    this.camera.lookAt(this.camLook);

    // FOV punch (dash / Mikiri) + deflect recoil decay
    this.fovKick *= Math.exp(-dt * 4.5);
    this.sevZoom *= Math.exp(-dt * (this.sevChargeT > 0 ? 0.5 : 3));
    // bloom duck: big AoE moments briefly lower bloom so stacked additive FX never white out
    this.bloomDuck *= Math.exp(-dt * 1.6);
    this.bloom.strength = 0.9 * (1 - 0.6 * this.bloomDuck);
    this.recoil *= Math.exp(-dt * 9);
    const fov = CAM_FOV + (CAM_FOV_PUNCH - CAM_FOV) * this.fovKick + zoomK * 4;
    if (Math.abs(fov - this.camera.fov) > 0.01) {
      this.camera.fov = fov;
      this.camera.updateProjectionMatrix();
    }

    // lock-on marker on the target's chest
    this.lockMarker.visible = hasLock;
    if (hasLock) {
      this.lockMarker.position.copy(this.lockPos);
      this.lockMarker.quaternion.copy(this.camera.quaternion);
      this.lockMarker.scale.setScalar(this.lock?.kind === 'boss' ? 1.6 : 1);
    }
  }

  private resolveLockSafe(): boolean {
    return this.resolveLock();
  }

  // ------------------------------------------------------------------ arena & environment

  private updateArena(t: number): void {
    this.floorMat.uniforms.uTime.value = t;
    (this.floorMat.uniforms.uPlayer.value as THREE.Vector2).set(this.player.pos.x, -this.player.pos.z);
    const danger = this.boss.active ? 1 : this.waveIdx >= 1 ? 0.5 : 0;
    this.floorMat.uniforms.uDanger.value += (danger - (this.floorMat.uniforms.uDanger.value as number)) * 0.02;
    const pulse = 0.6 + 0.4 * Math.sin(t * (2 + danger * 2));
    this.rimMat.color.setRGB(1.1 * pulse + 0.2, 0.06 * pulse, 0.16 * pulse);
    this.sporeMat.uniforms.uTime.value = t;
    for (let i = 0; i < this.pillarMats.length; i++) {
      const v = 0.5 + 0.5 * Math.sin(t * 1.3 + i * 0.9);
      this.pillarMats[i].color.setRGB(0.02 + 0.12 * v * danger, 0.1 + 0.1 * v * (1 - danger * 0.6), 0.16 + 0.08 * v);
    }
  }

  /** Bio-vascular pillars, membrane arches, outer ground and distant cells for horizon depth. */
  private buildEnvironment(): void {
    // outer dark tissue ground so the arena isn't a floating disc
    const outer = new THREE.Mesh(
      new THREE.RingGeometry(ARENA_RADIUS + 0.5, 160, 96, 1),
      new THREE.MeshStandardMaterial({ color: 0x0a0f1e, roughness: 0.95, metalness: 0 }),
    );
    outer.rotation.x = -Math.PI / 2;
    outer.position.y = -0.02;
    this.scene.add(outer);

    const n = 12;
    const ringR = ARENA_RADIUS + 5;
    const shellGeo = new THREE.CylinderGeometry(1.0, 1.5, 20, 12, 1, true);
    shellGeo.translate(0, 10, 0);
    const veinGeo = new THREE.CylinderGeometry(0.16, 0.24, 20, 6, 1, true);
    veinGeo.translate(0, 10, 0);
    const bulbGeo = new THREE.IcosahedronGeometry(1.6, 1);
    const shellMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(0.03, 0.1, 0.16),
      transparent: true,
      opacity: 0.3,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    const archGeo = new THREE.TorusGeometry(1, 0.28, 8, 40, Math.PI);
    const archMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(0.16, 0.025, 0.07),
      transparent: true,
      opacity: 0.45,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      const x = Math.cos(a) * ringR;
      const z = Math.sin(a) * ringR;
      const h = 0.75 + ((i * 7) % 5) * 0.12;
      const shell = new THREE.Mesh(shellGeo, shellMat);
      shell.position.set(x, 0, z);
      shell.scale.set(1, h, 1);
      shell.rotation.z = Math.sin(i * 1.7) * 0.06;
      this.scene.add(shell);
      const vm = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.1, 0.6, 0.8), toneMapped: false });
      this.pillarMats.push(vm);
      const vein = new THREE.Mesh(veinGeo, vm);
      vein.position.copy(shell.position);
      vein.scale.y = h;
      vein.rotation.z = shell.rotation.z;
      this.scene.add(vein);
      const bulb = new THREE.Mesh(bulbGeo, shellMat);
      bulb.position.set(x, 20 * h + 0.6, z);
      this.scene.add(bulb);

      // curved membrane arch to the next pillar (every other gap)
      if (i % 2 === 0) {
        const b = ((i + 1) / n) * Math.PI * 2;
        const mx = (x + Math.cos(b) * ringR) / 2;
        const mz = (z + Math.sin(b) * ringR) / 2;
        const half = Math.hypot(Math.cos(b) * ringR - x, Math.sin(b) * ringR - z) / 2;
        const arch = new THREE.Mesh(archGeo, archMat);
        arch.position.set(mx, 11 * h, mz);
        arch.scale.set(half, half * 0.9, 1);
        arch.rotation.y = -((a + b) / 2) + Math.PI / 2;
        this.scene.add(arch);
      }
    }

    // distant giant cells looming in the fog
    const cellMat = new THREE.MeshStandardMaterial({ color: 0x1a0c22, emissive: 0x2a0a18, emissiveIntensity: 0.6, roughness: 0.8, flatShading: true });
    for (let i = 0; i < 9; i++) {
      const a = (i / 9) * Math.PI * 2 + 0.3;
      const d = 75 + (i % 3) * 22;
      const r = 8 + (i % 4) * 4;
      const cell = new THREE.Mesh(new THREE.IcosahedronGeometry(r, 2), cellMat);
      cell.position.set(Math.cos(a) * d, r * 0.4 + (i % 2) * 6, Math.sin(a) * d);
      this.scene.add(cell);
    }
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
        varying float vFogDepth;
        void main() {
          vP = position.xy;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vFogDepth = -mv.z;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform vec2 uPlayer;
        uniform float uDanger;
        uniform float uR;
        varying vec2 vP;
        varying float vFogDepth;
        float line(float coord, float width) {
          float w = fwidth(coord) * width;
          float f = abs(fract(coord - 0.5) - 0.5);
          return 1.0 - smoothstep(0.0, w, f);
        }
        void main() {
          float r = length(vP);
          float a = atan(vP.y, vP.x);
          float rings = line(r / 2.0, 1.2);
          float spokes = line(a / 6.2831853 * 32.0, 1.2) * smoothstep(4.0, 8.0, r);
          float pulse = 0.5 + 0.5 * sin(r * 0.55 - uTime * 2.2);
          vec3 base = mix(vec3(0.014, 0.026, 0.055), vec3(0.07, 0.012, 0.03), smoothstep(8.0, uR, r));
          vec3 cyan = vec3(0.1, 0.75, 1.0);
          vec3 crimson = vec3(1.0, 0.1, 0.22);
          vec3 gridCol = mix(cyan, crimson, clamp(uDanger * smoothstep(6.0, uR, r), 0.0, 1.0));
          // keep the grid under the bloom threshold so only gameplay objects glow
          float grid = max(rings, spokes * 0.5) * (0.04 + 0.07 * pulse);
          float cells = 0.5 + 0.5 * sin(vP.x * 1.3 + sin(vP.y * 0.9 + uTime * 0.3) * 2.0) * sin(vP.y * 1.1 + sin(vP.x * 0.7) * 2.0);
          vec3 col = base + gridCol * grid + vec3(0.006, 0.014, 0.026) * cells;
          float pd = length(vP - uPlayer);
          col += cyan * 0.07 * exp(-pd * pd / 5.0);
          col += crimson * (0.35 + 0.25 * pulse) * smoothstep(uR - 1.2, uR, r) * (1.0 - smoothstep(uR, uR + 0.6, r));
          // match scene FogExp2 so the floor melts into the horizon
          float fog = 1.0 - exp(-0.018 * 0.018 * vFogDepth * vFogDepth);
          col = mix(col, vec3(0.027, 0.043, 0.094), clamp(fog, 0.0, 1.0));
          gl_FragColor = vec4(col, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
  }

  private makeSporeMaterial(): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 } },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        uniform float uTime;
        attribute float aSeed;
        varying float vAlpha;
        void main() {
          vec3 p = position;
          float t = uTime * (0.25 + fract(aSeed * 7.3) * 0.35);
          p.y = mod(p.y + t * 1.6, 16.0);
          p.x += sin(t + aSeed * 6.28) * 1.2;
          p.z += cos(t * 0.8 + aSeed * 4.0) * 1.2;
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          gl_Position = projectionMatrix * mv;
          gl_PointSize = (1.0 + fract(aSeed * 13.1) * 1.6) * (40.0 / max(1.0, -mv.z));
          vAlpha = smoothstep(0.0, 2.0, p.y) * (1.0 - smoothstep(12.0, 16.0, p.y)) * exp(-0.0004 * mv.z * mv.z);
        }`,
      fragmentShader: /* glsl */ `
        varying float vAlpha;
        void main() {
          float d = length(gl_PointCoord - 0.5);
          float a = smoothstep(0.5, 0.0, d) * vAlpha;
          gl_FragColor = vec4(vec3(0.3, 0.9, 0.8) * a * 0.45, a);
        }`,
    });
  }

  private makeSpores(): THREE.Points {
    const n = 900;
    const pos = new Float32Array(n * 3);
    const seed = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = Math.sqrt(Math.random()) * 55;
      pos[i * 3] = Math.cos(a) * r;
      pos[i * 3 + 1] = Math.random() * 16;
      pos[i * 3 + 2] = Math.sin(a) * r;
      seed[i] = Math.random();
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
    const pts = new THREE.Points(geo, this.sporeMat);
    pts.frustumCulled = false;
    return pts;
  }
}
