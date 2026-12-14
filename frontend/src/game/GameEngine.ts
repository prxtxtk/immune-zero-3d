import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { getBenchmarks, getHealth, safeWsUrl, WS_URL, type ServerMode } from '../api/client';
import { IntelWebSocketSwarmProvider } from '../ai/IntelWebSocketSwarmProvider';
import { LocalHeuristicSwarmProvider } from '../ai/LocalHeuristicSwarmProvider';
import type { SwarmProvider } from '../ai/SwarmProvider';
import { EndModal, type EndStats } from '../ui/EndModal';
import { HudOverlay } from '../ui/HudOverlay';
import { ENGINE_LABELS, IntelDashboard } from '../ui/IntelDashboard';
import { Arena } from './Arena';
import { AudioSynth } from './AudioSynth';
import { Boss, COLOSSUS, VANGUARD } from './Boss';
import { Input } from './Input';
import { ParticleFX } from './ParticleFX';
import { Player, HEAL_MAX, HEAL_RECHARGE, RIPOSTE_WINDOW, SHOCKWAVE_COOLDOWN, WHIRL_COOLDOWN, type SlashEvent } from './Player';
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
      // 9 tactical stalkers + 1 Horned Elite Duelist: a deliberate duel, not a crowd
      rules: [rule(EnemyType.Swarmer, 9, 5, 1.6, 1.0), rule(EnemyType.Elite, 1, 1, 12, 7)],
    },
    {
      name: 'SPORE BLOOM',
      sub: 'Pathogens now EVOLVE resistance to your most-used stance',
      start: 35,
      boss: false,
      mutations: true,
      // 7 flankers + 4 spore-shooters supporting the Vanguard duel (max 2 swarmers swing at once)
      rules: [rule(EnemyType.Swarmer, 7, 4, 1.8, 1.0), rule(EnemyType.Shooter, 4, 2, 4.0, 2.0)],
    },
    {
      name: 'MRSA-Ω',
      sub: 'Deflect the rhythm · Mikiri the thrust · Jump the sweep',
      start: 75,
      boss: true,
      mutations: true,
      // no flood: the Colossus summons small tactical packs (8–10) at its Phase 2 transition
      rules: [],
    },
  ];
}

type GameState = 'menu' | 'playing' | 'paused' | 'ended';
type LockTarget = { kind: 'boss'; boss: Boss } | { kind: 'swarm'; slot: number; id: number };

/** Restrained, cinematic bloom: only crisp accents and parry sparks glow. */
/** adaptive render resolution steps (pixel ratio); see GameEngine.adaptResolution */
const RENDER_SCALES = [1, 0.85, 0.72, 0.6];

/** "ANGLE (Intel, Intel(R) UHD Graphics (0x00004626) Direct3D11 vs_5_0 ps_5_0, D3D11)" -> "Intel(R) UHD Graphics" */
function webglRendererName(renderer: THREE.WebGLRenderer): string {
  try {
    const gl = renderer.getContext();
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const raw = String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
    const angle = /^ANGLE \([^,]+, (.+?)(?: \(0x[0-9a-fA-F]+\))?(?: Direct3D.*| OpenGL.*| Vulkan.*)?, [^,]+\)$/.exec(raw);
    return angle ? angle[1] : raw;
  } catch {
    return '';
  }
}

const BLOOM_STRENGTH = 0.42;
const BLOOM_RADIUS = 0.35;
const BLOOM_THRESHOLD = 0.72;
/** Wave-2 mini-boss enters this many seconds into the wave. */
const VANGUARD_AT = 10;
/** Thrown when no WebGL context can be created at all; main.ts turns it into an on-screen card. */
export class WebGLUnavailableError extends Error {
  constructor(readonly cause?: unknown) {
    super('WebGL is unavailable in this browser');
    this.name = 'WebGLUnavailableError';
  }
}

/**
 * Create the renderer defensively: first the preferred settings, then a conservative retry
 * (no AA, default power preference, accept slow/software GPUs). Throws WebGLUnavailableError.
 */
function createRenderer(): THREE.WebGLRenderer {
  const attempts: THREE.WebGLRendererParameters[] = [
    { antialias: false, powerPreference: 'high-performance' },
    { antialias: false, powerPreference: 'default', failIfMajorPerformanceCaveat: false },
  ];
  let last: unknown;
  for (const opts of attempts) {
    try {
      return new THREE.WebGLRenderer(opts);
    } catch (e) {
      last = e;
      console.warn('[immune-zero] WebGLRenderer init failed with', opts, e);
    }
  }
  throw new WebGLUnavailableError(last);
}

const FLASH_KEY = 'immune-zero-3d:flash';
function loadFlashMode(): 'soft' | 'full' | 'off' {
  try {
    const v = localStorage.getItem(FLASH_KEY);
    return v === 'full' || v === 'off' ? v : 'soft';
  } catch {
    return 'soft';
  }
}

/** A running stance ultimate (style = stance index). The world is frozen while it plays. */
interface UltState {
  style: 0 | 1 | 2;
  phase: 'cut' | 'still' | 'rise' | 'blade' | 'flurry' | 'spiral' | 'boom';
  i: number;
  t: number;
  center: THREE.Vector3;
}
const ULT_NAMES = ['千 THOUSAND-CUT LYSIS', '☀ SUNDERING SUN', '✿ VERDANT TEMPEST'] as const;
const ULT_SUBS = [
  'Cyan ultimate · ten cuts hang in the air, then everything detonates',
  'Amber ultimate · a colossal blade of light · shatters posture',
  'Emerald ultimate · hyper-speed flurry · heals and purges resistance',
] as const;
/** Verdant Tempest micro-cuts. */
const ULT_FLURRY = 24;
/** Thousand-Cut Lysis: number of blink-cuts, real seconds between them, and the silent sheathe beat. */
const ULT_CUTS = 10;
const ULT_CUT_GAP = 0.075;
const ULT_STILL = 0.55;

/** Swarmers allowed to swing at once during the mission (the stress test uses 3). */
const MISSION_ATTACKERS = 2;

/** Owns the Three.js scene, the 60 FPS loop, combat routing, waves and the third-person camera. */
export class GameEngine implements CombatHost {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  /** null = post-processing unavailable on this GPU: frames render directly */
  private composer: EffectComposer | null = null;
  private bloom: UnrealBloomPass | null = null;
  readonly input: Input;
  readonly audio = new AudioSynth();
  readonly fx: ParticleFX;
  readonly weapons: Weapons;
  readonly player: Player;
  readonly swarm: SwarmManager;
  /** Wave 3 final boss (MRSA-Omega Colossus). */
  readonly boss: Boss;
  /** Wave 2 mini-boss (Bio-Ronin Vanguard). */
  readonly vanguard: Boss;
  readonly arena: Arena;
  private vanguardSpawned = false;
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
  private lastFrameError = -1e9;
  // ---- combat feel
  /** anime impact frame: inverted high-contrast flash on the canvas (real seconds left) */
  private impactT = 0;
  private impactOn = false;
  private flashMode: 'soft' | 'full' | 'off' = loadFlashMode();
  private deflectChain = 0;
  private lastDeflectAt = -10;
  private hitCombo = 0;
  private comboT = 0;
  // ---- Thousand-Cut Lysis (ultimate) sequence
  private ult: UltState | null = null;
  private readonly slashLines: { mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial; t: number; life: number; flash: number; thick: number }[] = [];
  private readonly lineA = new THREE.Vector3();
  private readonly lineB = new THREE.Vector3();
  private readonly ultFocus = new THREE.Vector3();
  private probeDelay = 4000;
  /** smoothed tall-boss framing factor (0 = normal rig) */
  private camTall = 0;
  /** smoothed lock-on shoulder shift (0 free … 1 locked) */
  private camLockSh = 0;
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
  private readonly lockMarker = new THREE.Group();
  private hadPointerLock = false;

  private readonly stats = { deflects: 0, mikiris: 0, deathblows: 0 };
  private fps = 60;
  private lastNow = 0;
  // adaptive render resolution: weak GPUs (e.g. Intel UHD) step the internal resolution down until the
  // game holds 60+ fps; strong GPUs never leave 100%. See adaptResolution().
  private scaleIdx = 0;
  private scaleWinT = 0;
  private scaleWinFrames = 0;
  private scaleSlowWins = 0;
  private scaleFastWins = 0;

  private readonly slashOut: SlashResult = { hits: 0, resisted: 0, effective: 0, unresisted: 0 };

  constructor(stage: HTMLElement, hudRoot: HTMLElement) {
    this.renderer = createRenderer();
    this.renderer.domElement.addEventListener('webglcontextlost', (e) => {
      // let the browser restore the context instead of killing the page
      e.preventDefault();
      console.warn('[immune-zero] WebGL context lost; waiting for restore');
    });
    // 1:1 pixels: on high-DPI / scaled displays this renders fewer pixels (softer, but 100+ FPS fullscreen)
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.1;
    stage.appendChild(this.renderer.domElement);

    this.camera = new THREE.PerspectiveCamera(CAM_FOV, window.innerWidth / window.innerHeight, 0.1, 260);

    // arena: floor, dais, conduits, perimeter sets, fog, lights, spores — 3 morphing boss themes
    this.arena = new Arena(this.scene);

    // crisp floating 3D diamond lock-on reticle (outer white diamond + inner crimson diamond)
    const diamond = (r0: number, r1: number, color: THREE.ColorRepresentation) => {
      const m = new THREE.Mesh(
        new THREE.RingGeometry(r0, r1, 4, 1),
        new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.95, depthTest: false, depthWrite: false, toneMapped: false, side: THREE.DoubleSide }),
      );
      m.renderOrder = 20;
      return m;
    };
    this.lockMarker.add(diamond(0.36, 0.42, 0xffffff), diamond(0.14, 0.19, 0xff3050));
    this.lockMarker.visible = false;
    this.scene.add(this.lockMarker);

    // half-resolution bloom so the Intel iGPU can run WebGL + OpenVINO side by side;
    // restricted GPUs (no float render targets etc.) fall back to direct rendering
    try {
      const composer = new EffectComposer(this.renderer);
      composer.addPass(new RenderPass(this.scene, this.camera));
      const bloom = new UnrealBloomPass(new THREE.Vector2(window.innerWidth / 2, window.innerHeight / 2), BLOOM_STRENGTH, BLOOM_RADIUS, BLOOM_THRESHOLD);
      composer.addPass(bloom);
      composer.addPass(new OutputPass());
      this.composer = composer;
      this.bloom = bloom;
    } catch (e) {
      console.warn('[immune-zero] bloom post-processing unavailable; rendering directly', e);
      this.composer = null;
      this.bloom = null;
    }
    this.resize();

    this.input = new Input(this.renderer.domElement);
    this.fx = new ParticleFX(this.scene);
    this.weapons = new Weapons(this.scene);
    this.player = new Player(this.scene);
    this.provider = new LocalHeuristicSwarmProvider();
    this.swarm = new SwarmManager(this.scene, this.provider, this.fx, this.audio);
    this.boss = new Boss(this.scene, this.fx, this.audio, COLOSSUS);
    this.vanguard = new Boss(this.scene, this.fx, this.audio, VANGUARD);
    this.swarm.bossBoltHook = (x, z) => this.boss.boltHit(x, z, this) || this.vanguard.boltHit(x, z, this);
    this.swarm.bossAimHook = (out) => {
      const b = this.vanguard.targetable ? this.vanguard : this.boss.targetable ? this.boss : null;
      if (!b) return false;
      out.set(b.pos.x, 0, b.pos.z);
      return true;
    };
    this.swarm.maxSwarmAttackers = MISSION_ATTACKERS;
    this.hud = new HudOverlay(hudRoot);
    this.dashboard = new IntelDashboard(document.body, {
      onEngine: (e) => this.setEngine(e),
      onStress: (n) => (n > 0 ? this.stressTest(n) : this.exitStress()),
    });
    this.dashboard.setRenderGpu(webglRendererName(this.renderer));
    // the controls card now lives on the left, clear of the dock: always visible (H hides it)
    this.hud.setControlsVisible(true);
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
    this.player.onIaiReady = () => {
      this.audio.iaiReady();
      const f = this.player.front(0.9);
      this.fx.star(f.x, 1.5, f.z, STANCE_COLORS[this.weapons.stance]);
    };
    this.player.onFootstep = (x, z, heavy) => {
      this.audio.step(false);
      if (heavy) this.fx.burst(x, 0.08, z, 3, 0x8899aa, 1.4, 0.35, 0.1, 0.9, 0.5, 1);
    };
    this.player.onLand = (x, z) => {
      this.audio.step(true);
      this.fx.ring(x, z, 0x9fb4c8, 1.4, 0.25);
      this.fx.burst(x, 0.08, z, 6, 0x8899aa, 2.2, 0.35, 0.1, 0.6, 0.5, 1);
    };
    // Cytokine Flask (G)
    this.player.onHealStart = () => {
      const p = this.player.pos;
      this.audio.healDrink();
      this.fx.burst(p.x, 1.0, p.z, 10, 0x2bff88, 2, 0.6, 0.09, 0.95, 1.5, -2);
    };
    this.player.onHeal = (amount) => {
      const p = this.player.pos;
      this.audio.healRestore();
      this.fx.ring(p.x, p.z, 0x2bff88, 2.4, 0.45);
      this.fx.burst(p.x, 1.2, p.z, 26, 0x7dffb6, 4, 0.8, 0.11, 0.95, 2.5, -3);
      if (amount > 0) this.hud.floatText(p.x, 2.6, p.z, `+${Math.round(amount)} HP`, '#5dffa0', 17);
    };
    this.player.onHealDenied = (why) => {
      const p = this.player.pos;
      this.audio.healDenied();
      this.hud.floatText(p.x, 2.4, p.z, why === 'empty' ? 'FLASK RECHARGING' : 'HP FULL', '#9fb4c8', 12);
    };
    this.player.onHealRecharged = () => this.audio.healRecharged();
    this.arena.onThunder = () => this.audio.thunder();
    // light-slash pool: the ultimate's hanging cuts + the Iai Flash line
    const lineGeo = new THREE.BoxGeometry(1, 1, 1);
    for (let k = 0; k < 14; k++) {
      const mat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
      const mesh = new THREE.Mesh(lineGeo, mat);
      mesh.visible = false;
      mesh.renderOrder = 15;
      this.scene.add(mesh);
      this.slashLines.push({ mesh, mat, t: 0, life: 0, flash: 0, thick: 0.05 });
    }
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
      if (e.code === 'KeyV') this.cycleFlashMode();
      if (e.code === 'KeyH') this.hud.toggleControls();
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

    // the dock stays hidden behind the title screen until the mission starts (start() reveals it)
    this.dashboard.setSuppressed(true);
    this.hud.showStart(() => {
      this.start();
      this.input.requestLock();
    });
    this.prepareMaterials();
    this.lastNow = performance.now();
    this.renderer.setAnimationLoop((now) => {
      // an exception would stop three's rAF chain for good: log it (throttled) and keep running
      try {
        this.frame(now);
      } catch (e) {
        if (now - this.lastFrameError > 2000) {
          this.lastFrameError = now;
          console.error('[immune-zero] frame error (loop kept alive)', e);
        }
      }
    });
  }

  /**
   * Stutter fixes, run once after every mesh/pool exists:
   * 1. three.js draws transparent DoubleSide materials in TWO passes, flipping `material.side` and
   *    bumping `material.version` in between -> a full program re-resolve (getParameters + cache key)
   *    twice per such object EVERY frame (measured: 40 per frame, about 12% of the frame budget,
   *    plus garbage). `forceSinglePass` draws both faces at once; identical for additive FX.
   * 2. three only compiles a material the first time an object using it is drawn, and every pooled FX
   *    mesh starts hidden -> the first parry / ring / slash of a session paid a shader compile
   *    mid-fight. Precompile everything once here (hidden objects briefly made visible).
   */
  private prepareMaterials(): void {
    const hidden: THREE.Object3D[] = [];
    this.scene.traverse((o) => {
      const mats = (o as THREE.Mesh).material;
      if (mats) {
        for (const m of Array.isArray(mats) ? mats : [mats]) {
          if (m.transparent && m.side === THREE.DoubleSide) m.forceSinglePass = true;
        }
      }
      if (!o.visible) {
        hidden.push(o);
        o.visible = true;
      }
    });
    try {
      // the scene is drawn into the composer's render target (no tone mapping there) when bloom is on
      const target = this.composer ? this.composer.readBuffer : null;
      this.renderer.setRenderTarget(target);
      this.renderer.compile(this.scene, this.camera);
    } catch (e) {
      console.warn('[immune-zero] shader precompile skipped', e);
    } finally {
      this.renderer.setRenderTarget(null);
      for (const o of hidden) o.visible = false;
    }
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
        // focused burst of sharp golden sparks + a small crisp star flash (never a blinding sphere)
        this.fx.spray(cx, 1.45, cz, -dz / dl, dx / dl, 10, 0xffd34d, 15);
        this.fx.spray(cx, 1.45, cz, dz / dl, -dx / dl, 10, 0xffd34d, 15);
        this.fx.spray(cx, 1.45, cz, dx / dl, dz / dl, 8, 0xfff0c0, 12);
        this.fx.star(cx, 1.45, cz, 0xffd890);
        this.hitStop(0.065);
        this.shake(0.18, dx / dl, dz / dl);
        this.hud.deflectPulse(); // subtle gold screen-edge pulse
        this.recoil = 1; // camera micro-kick
        this.stats.deflects++;
        this.weapons.addResolve(RESOLVE_GAIN.deflect);
        // deflect chain: consecutive perfect deflects within 1.6 s escalate sparks, pitch and score
        this.deflectChain = this.missionTime - this.lastDeflectAt < 1.6 ? this.deflectChain + 1 : 1;
        this.lastDeflectAt = this.missionTime;
        if (this.deflectChain >= 2) {
          this.audio.chain(this.deflectChain);
          this.fx.spray(cx, 1.45, cz, dx / dl, dz / dl, 4 + this.deflectChain * 3, 0xffffff, 18);
          this.floatText(cx, 2.4, cz, `DEFLECT ×${this.deflectChain}`, this.deflectChain >= 4 ? '#ffffff' : '#ffd34d', 15 + Math.min(8, this.deflectChain * 1.5));
          if (this.deflectChain >= 4) this.impact(0.05);
        } else {
          this.floatText(cx, 2.4, cz, 'DEFLECT', '#ffd34d', 15);
        }
        // Riposte window: the next slash hits much harder (blade glows gold)
        this.player.riposteT = RIPOSTE_WINDOW;
        this.addScore(25 * this.deflectChain);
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
        this.hitCombo = 0;
        this.deflectChain = 0;
        this.audio.hurt();
        this.hud.hurt();
        this.fx.burst(p.pos.x, 1.2, p.pos.z, 16, 0xff3355, 7, 0.45, 0.13);
        this.hitStop(0.04);
        this.shake(0.4, dx / dl, dz / dl);
        break;
      case 'evade':
        if (kind === 'sweep' || kind === 'thrust' || kind === 'nova') this.floatText(p.pos.x, 2.6, p.pos.z, 'EVADED', '#a8f0ff', 14);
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
        this.impact(0.07);
        this.player.riposteT = RIPOSTE_WINDOW;
        this.weapons.addResolve(RESOLVE_GAIN.mikiri);
        this.addScore(300);
        break;
    }
    return o;
  }

  floatText(x: number, y: number, z: number, text: string, color: string, size = 15): void {
    this.hud.floatText(x, y, z, text, color, size);
  }

  /**
   * Impact frame. Photosensitivity-safe by default: 'soft' = a brief brightness pulse; 'full' = the
   * anime inverted high-contrast flash; 'off' = none. V cycles; the choice is remembered.
   */
  impact(seconds: number): void {
    if (this.flashMode === 'off') return;
    this.impactT = Math.max(this.impactT, Math.min(seconds, 0.09));
  }

  private cycleFlashMode(): void {
    this.flashMode = this.flashMode === 'soft' ? 'full' : this.flashMode === 'full' ? 'off' : 'soft';
    try {
      localStorage.setItem(FLASH_KEY, this.flashMode);
    } catch {
      /* private mode: setting just won't persist */
    }
    const p = this.player.pos;
    this.floatText(p.x, 3, p.z, `IMPACT FLASHES: ${this.flashMode.toUpperCase()}`, '#ffffff', 15);
  }

  // ------------------------------------------------------------------ light-slash lines

  /** Spawn a hanging light-cut from a to b (world). Returns the line so callers can flash it later. */
  private spawnLine(a: THREE.Vector3, b: THREE.Vector3, color: THREE.ColorRepresentation, life: number, thick = 0.06): number {
    let best = 0;
    let bestT = Infinity;
    for (let k = 0; k < this.slashLines.length; k++) {
      const l = this.slashLines[k];
      if (!l.mesh.visible) {
        best = k;
        break;
      }
      if (l.life - l.t < bestT) {
        bestT = l.life - l.t;
        best = k;
      }
    }
    const l = this.slashLines[best];
    const len = a.distanceTo(b);
    l.mesh.position.copy(a).add(b).multiplyScalar(0.5);
    l.mesh.lookAt(b);
    l.mesh.scale.set(thick, thick, 0.001);
    l.mesh.userData.len = len;
    l.mat.color.set(color).multiplyScalar(2.2);
    l.mat.opacity = 1;
    l.mesh.visible = true;
    l.t = 0;
    l.life = life;
    l.flash = 0;
    l.thick = thick;
    return best;
  }

  /** Lines draw in fast (40 ms), hold, then fade; a "flash" fattens + whitens them (detonation). */
  private updateLines(realDt: number): void {
    for (const l of this.slashLines) {
      if (!l.mesh.visible) continue;
      l.t += realDt;
      const len = l.mesh.userData.len as number;
      const grow = Math.min(1, l.t / 0.04);
      let thick = l.thick;
      if (l.flash > 0) {
        l.flash = Math.max(0, l.flash - realDt);
        const k = l.flash / 0.4;
        thick = l.thick * (1 + 7 * k);
        l.mat.color.setRGB(2.5, 2.5, 2.5);
        l.mat.opacity = k;
        if (l.flash <= 0) l.mesh.visible = false;
      } else {
        const fade = l.life - l.t;
        l.mat.opacity = fade < 0.25 ? Math.max(0, fade / 0.25) : 1;
        if (l.t >= l.life) l.mesh.visible = false;
      }
      l.mesh.scale.set(thick, thick, Math.max(0.001, len * grow));
    }
  }

  /** Radial knockback on the player (boss phase-transition shockwave). */
  knockPlayer(fromX: number, fromZ: number, force: number): void {
    const p = this.player;
    const dx = p.pos.x - fromX;
    const dz = p.pos.z - fromZ;
    const d = Math.hypot(dx, dz) || 1;
    p.vel.x += (dx / d) * force;
    p.vel.z += (dz / d) * force;
  }

  /** Bosses currently on the field (Vanguard first so the HUD prefers the final boss when both exist). */
  private get bosses(): Boss[] {
    return [this.vanguard, this.boss];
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
    this.hud.hideModal(); // never leave the start menu over a running mission
    this.dashboard.setSuppressed(false);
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
    this.ult = null;
    this.renderer.toneMappingExposure = 1.1;
    for (const l of this.slashLines) l.mesh.visible = false;
    this.hitCombo = this.deflectChain = 0;
    this.impactT = 0;
    this.stats.deflects = this.stats.mikiris = this.stats.deathblows = 0;
    this.weapons.reset();
    this.player.reset();
    this.swarm.reset();
    this.swarm.maxSwarmAttackers = MISSION_ATTACKERS;
    this.boss.reset();
    this.vanguard.reset();
    this.vanguardSpawned = false;
    this.arena.setTheme(0, true);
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
    this.swarm.maxSwarmAttackers = 3; // benchmark crowd keeps the original pacing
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
    this.swarm.maxSwarmAttackers = MISSION_ATTACKERS;
    this.hud.banner('MISSION RESUMED', '', '#22e6ff', 1.2);
  }

  setEngine(engine: string): void {
    if (!this.intel || !this.intelEngines.includes(engine)) return;
    this.intel.setEngine(engine);
    if (this.state === 'playing') this.floatText(this.player.pos.x, 3.2, this.player.pos.z, ENGINE_LABELS[engine] ?? engine, '#22e6ff', 14);
  }

  /** Probe the backend: local_intel -> OpenVINO WebSocket brain; otherwise stay on the browser heuristic. */
  private async connectBackend(): Promise<void> {
    // never throws: any failure leaves the game on the in-browser heuristic swarm
    try {
      const health = await getHealth();
      const wsUrl = safeWsUrl(WS_URL);
      if (health?.mode === 'local_intel' && health.engines.length > 0 && wsUrl) {
        this.serverMode = 'local_intel';
        this.intelEngines = health.engines;
        const def = health.engines.includes('openvino_cpu_int8') ? 'openvino_cpu_int8' : health.engines[0];
        this.intel = new IntelWebSocketSwarmProvider(wsUrl, def);
        this.provider = this.intel;
        this.swarm.provider = this.intel;
        this.dashboard.setMode('local', health.engines);
        this.hud.setModeBadge('local');
        const bench = await getBenchmarks();
        if (bench) this.dashboard.setBenchmarks(bench);
      } else {
        this.serverMode = 'hosted';
        this.dashboard.setMode('hosted', []);
        this.hud.setModeBadge(health ? 'hosted' : 'offline');
        // the hosted API still serves the real offline benchmark CSV — show it in the dock
        if (health) {
          const bench = await getBenchmarks();
          if (bench) this.dashboard.setBenchmarks(bench);
        }
        // backend unreachable (not merely hosted): keep probing so starting it later upgrades live,
        // backing off 4 s → 30 s so an absent backend doesn't spam the network log
        if (health === null) {
          window.setTimeout(() => void this.connectBackend(), this.probeDelay);
          this.probeDelay = Math.min(30000, this.probeDelay * 1.6);
        } else {
          this.probeDelay = 4000;
        }
      }
    } catch (e) {
      console.warn('[immune-zero] backend probe failed; staying on the browser heuristic swarm', e);
      this.serverMode = 'hosted';
      this.hud.setModeBadge('offline');
    }
  }

  private resize(): void {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    if (this.composer && this.bloom) {
      this.composer.setSize(w, h);
      const pr = this.renderer.getPixelRatio();
      this.bloom.setSize(Math.round((w * pr) / 2), Math.round((h * pr) / 2));
    }
  }

  // ------------------------------------------------------------------ frame

  /**
   * Adaptive render resolution. Over 1 s windows of real frame time while playing: 2 slow windows in a
   * row (avg frame > 17.5 ms, i.e. under ~57 fps) step the pixel ratio down; 6 fast windows in a row
   * (avg < 10 ms) step it back up. Steps are coarse and rare because each one reallocates the bloom
   * targets. A 60 Hz display at a steady 60 fps never triggers either; a strong GPU stays at 100%.
   */
  private adaptResolution(rawDt: number): void {
    if (this.state !== 'playing' || document.hidden || rawDt > 0.25) {
      this.scaleWinT = this.scaleWinFrames = 0; // pauses / tab switches aren't GPU load
      return;
    }
    this.scaleWinT += rawDt;
    this.scaleWinFrames++;
    if (this.scaleWinT < 1) return;
    const avg = this.scaleWinT / this.scaleWinFrames;
    this.scaleWinT = this.scaleWinFrames = 0;
    this.scaleSlowWins = avg > 1 / 57 ? this.scaleSlowWins + 1 : 0;
    this.scaleFastWins = avg < 1 / 100 ? this.scaleFastWins + 1 : 0;
    let next = this.scaleIdx;
    if (this.scaleSlowWins >= 2 && this.scaleIdx < RENDER_SCALES.length - 1) next++;
    else if (this.scaleFastWins >= 6 && this.scaleIdx > 0) next--;
    if (next !== this.scaleIdx) {
      this.scaleIdx = next;
      this.scaleSlowWins = this.scaleFastWins = 0;
      this.renderer.setPixelRatio(RENDER_SCALES[next]);
      this.resize();
    }
  }

  get renderScale(): number {
    return RENDER_SCALES[this.scaleIdx];
  }

  private frame(now: number): void {
    this.adaptResolution(Math.max(0, (now - this.lastNow) / 1000));
    const realDt = Math.min(0.05, Math.max(0, (now - this.lastNow) / 1000));
    this.lastNow = now;
    if (realDt > 0) this.fps += (1 / realDt - this.fps) * 0.05;

    if (this.state === 'playing') this.simulate(realDt);
    else if (this.state === 'ended' || this.state === 'menu') this.fx.update(realDt * 0.5);

    this.updateLines(realDt);
    // anime impact frame (CSS filter on the canvas, real time so hit-stop can't stretch it)
    this.impactT = Math.max(0, this.impactT - realDt);
    const impactOn = this.impactT > 0;
    if (impactOn !== this.impactOn) {
      this.impactOn = impactOn;
      this.renderer.domElement.style.filter = !impactOn
        ? ''
        : this.flashMode === 'full'
          ? 'invert(1) grayscale(1) contrast(2.6)'
          : 'brightness(1.5) contrast(1.2) saturate(0.6)';
    }
    // hit-combo counter decays after 2.4 s without a landed hit
    if (this.hitCombo > 0) {
      this.comboT -= realDt;
      if (this.comboT <= 0) this.hitCombo = 0;
    }
    this.hud.setCombo(this.hitCombo, this.player.riposteT > 0);

    this.updateCamera(realDt);
    // dynamic boss mood: Colossus Phase 2+ or any active AMR resistance ≥ 60% -> crimson-violet
    const resisted = this.weapons.mutationsEnabled && this.weapons.dominantResist() >= 0;
    const mood = (this.boss.active && this.boss.phase >= 2) || resisted ? 1 : 0;
    this.arena.update(realDt, now / 1000, this.player.pos, mood);
    const hb = this.boss.active ? this.boss : this.vanguard.active ? this.vanguard : null;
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
        alive: this.swarm.alive + (this.boss.active ? 1 : 0) + (this.vanguard.active ? 1 : 0),
        fps: this.fps,
        deathblowReady: this.state === 'playing' && (this.swarm.deathblowCandidate >= 0 || this.boss.deathblowCandidate || this.vanguard.deathblowCandidate),
        lockOn: this.lock !== null,
        aiLabel: this.intel ? (this.intel.live ? `Intel ${ENGINE_LABELS[this.intel.engine] ?? this.intel.engine}` : 'Heuristic fallback') : 'Local Heuristic',
        pointerLocked: this.input.locked,
        playing: this.state === 'playing',
        shockCd: this.player.shockCd,
        shockMax: SHOCKWAVE_COOLDOWN,
        whirlCd: this.player.whirlCd,
        whirlMax: WHIRL_COOLDOWN,
        healCharges: this.player.healCharges,
        healMax: HEAL_MAX,
        healRefill: this.player.healCharges < HEAL_MAX ? HEAL_RECHARGE - this.player.healRefillT : 0,
        healRefillMax: HEAL_RECHARGE,
        resolve: this.weapons.resolve,
        harmony: this.weapons.harmony,
        severanceReady: this.weapons.severanceReady,
        muted: this.audio.muted,
        volume: this.audio.level,
        boss: {
          visible: hb !== null && hb.state !== 'intro',
          name: hb?.def.name ?? '',
          hp: hb?.hp ?? 0,
          maxHp: hb?.maxHp ?? 1,
          posture: hb?.posture ?? 0,
          maxPosture: hb?.maxPosture ?? 1,
          pips: hb?.pipCount ?? 0,
          pipsLeft: hb?.pipsLeft ?? 0,
          resist: hb?.resist ?? -1,
          key: hb?.def.key ?? '',
        },
      },
      this.camera,
      realDt,
    );
    this.dashboard.update({ fps: this.fps, provider: this.intel, stressN: this.stressN, agents: this.swarm.alive, renderScale: this.renderScale }, realDt);
    this.renderFrame(realDt);
  }

  /** Bloom composer when available; if it fails at runtime, drop to plain rendering for good. */
  private renderFrame(dt: number): void {
    if (this.composer) {
      try {
        this.composer.render(dt);
        return;
      } catch (e) {
        console.warn('[immune-zero] post-processing failed; falling back to direct rendering', e);
        this.composer = null;
        this.bloom = null;
      }
    }
    this.renderer.render(this.scene, this.camera);
  }

  private simulate(realDt: number): void {
    let scale = 1;
    if (this.ult) {
      // Thousand-Cut Lysis: the whole world is frozen while the cuts play out
      this.updateUlt(realDt);
      scale = 0;
    } else if (this.sevChargeT > 0) {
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
    this.vanguard.deathblowCandidate = !this.boss.deathblowCandidate && this.vanguard.canDeathblow(p.pos.x, p.pos.z, 3.5);
    const bossCand = this.boss.deathblowCandidate || this.vanguard.deathblowCandidate;
    this.swarm.deathblowCandidate = bossCand ? -1 : this.swarm.findDeathblow(p.pos.x, p.pos.z, p.yaw, 3.6);

    const lockYaw = hasLock ? Math.atan2(this.lockPos.x - p.pos.x, this.lockPos.z - p.pos.z) : null;
    p.update(dt, this.input, this.camYaw, lockYaw, this.weapons.stance, () => this.tryDeathblow());
    this.weapons.update(dt);
    this.fx.cueBegin();
    this.swarm.update(dt, p, this.weapons, this, this.camera, realDt);
    const vanguardWasAlive = this.vanguard.active && !this.vanguard.defeated;
    this.vanguard.update(dt, p, this.weapons, this, this.swarm, this.camera);
    this.boss.update(dt, p, this.weapons, this, this.swarm, this.camera);
    this.fx.cueEnd(this.camera);
    if (vanguardWasAlive && this.vanguard.defeated) {
      this.hud.banner('BIO-RONIN VANGUARD LYSED', 'The citadel stirs…', '#ffb347', 2.4);
      this.addScore(2500);
    }
    const ready = this.weapons.severanceReady;
    if (ready && !this.wasSeveranceReady) {
      this.audio.ready();
      this.hud.banner('PHAGE SEVERANCE READY', 'Press X', '#ffd34d', 1.4);
    }
    this.wasSeveranceReady = ready;
    if (!this.stressMode) this.updateWaves(dt);
    this.fx.update(dt);
    this.audio.setIntensity(Math.min(1, this.swarm.alive / 30 + (this.boss.active || this.vanguard.active ? 0.5 : 0)));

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
      kills: this.swarm.kills + (this.boss.state === 'dead' ? 1 : 0) + (this.vanguard.state === 'dead' ? 1 : 0),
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
    for (const b of this.bosses) {
      if (b.targetable && Math.hypot(b.pos.x - p.x, b.pos.z - p.z) < LOCK_RANGE + 6) {
        this.lock = { kind: 'boss', boss: b };
        return;
      }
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
      const b = l.boss;
      if (!b.active || b.defeated) {
        this.lock = null;
        return false;
      }
      this.lockPos.set(b.pos.x, b.centerY, b.pos.z);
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
    for (const b of this.bosses) {
      if (!b.deathblowCandidate) continue;
      p.lungeTo(b.pos.x, b.pos.z, b.radius + 1.3);
      const res = b.deathblow(this, this.swarm);
      this.deathblowFX(b.pos.x, b.pos.z, true);
      this.stats.deathblows++;
      this.breathOfLife();
      if (b === this.boss) {
        if (res === 'phase') {
          this.addScore(2000);
          this.hud.banner('PHASE NODE LYSED', 'MRSA-Omega Colossus enters Phase 2', '#ff4060', 2.4);
        } else if (res === 'hidden') {
          // the false victory: a beat of "LYSED"… then the hidden phase reveals itself
          this.addScore(3000);
          this.hud.banner('MRSA-OMEGA LYSED…?', 'Something in the biofilm refuses to die', '#e0b0ff', 1.6);
          window.setTimeout(() => {
            if (this.state !== 'playing' || !this.boss.apotheosis) return;
            this.hud.banner('MRSA-Ω APOTHEOSIS', 'Hidden phase · a third Deathblow node awakens · the shield now MIRRORS your stance', '#e0b0ff', 3.4);
            this.arena.setTheme(3);
            this.audio.banner();
          }, 1500);
        } else {
          this.addScore(this.boss.apotheosis ? 9000 : 5000);
          this.hud.banner('MRSA-OMEGA LYSED', this.boss.apotheosis ? 'Apotheosis broken · infection cleared' : 'Infection cleared', '#2bff88', 2.8);
        }
      } else if (res === 'phase') {
        this.addScore(1500);
        this.hud.banner('TWIN-FANG AWAKENS', 'The Vanguard draws its second blade · 5-hit strings · Kasumi counter stance', '#ffb347', 2.6);
      }
      b.deathblowCandidate = false;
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
    this.impact(big ? 0.09 : 0.04);
    this.slowMo(big ? 0.35 : 0.2);
    this.zoomT = big ? 0.9 : 0.45; // low-angle execution cam
    this.shake(big ? 0.9 : 0.45);
    this.fx.ring(x, z, 0xff3050, big ? 9 : 4, 0.6);
  }

  private onSlash(e: SlashEvent): void {
    // the katana's translucent ribbon trail carries the slash read — no flat ground crescents
    if (e.iai) {
      // Iai Flash: a razor line of light along the whole dash, drawn after we've already passed
      this.audio.iai();
      this.lineA.set(e.iai.x0, 1.25, e.iai.z0);
      this.lineB.set(e.iai.x1, 1.25, e.iai.z1);
      this.spawnLine(this.lineA, this.lineB, STANCE_COLORS[e.stance], 0.55, 0.07);
      this.fovKick = Math.max(this.fovKick, 0.9);
    } else if (e.kind === 'slash') {
      this.audio.slash(e.stance, e.combo);
    } else if (e.kind === 'whirl') {
      this.fx.ring(e.x, e.z, STANCE_COLORS[e.stance], (e.range ?? 4) + 0.5, 0.3);
    }
    const out = this.slashOut;
    out.hits = out.resisted = out.effective = out.unresisted = 0;
    this.swarm.applySlash(e, this.weapons, this, out);
    for (const boss of this.bosses) {
      const b = boss.applySlash(e, this.weapons, this);
      if (b !== 0) {
        out.hits++;
        if (b < 0) out.resisted++;
        else out.unresisted++;
      }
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
      // hit-stop scales with weight: finishers, ripostes and the Iai land heavier
      const finisher = e.combo === STANCES[e.stance].comboLen - 1;
      this.hitStop(e.iai ? 0.09 : e.riposte ? 0.07 : finisher ? 0.045 : 0.022);
      this.shake(e.iai || e.riposte ? 0.3 : finisher ? 0.16 : 0.08, Math.sin(e.yaw), Math.cos(e.yaw));
      this.addScore(out.hits * 10 + out.effective * 10);
      this.hitCombo += out.hits;
      this.comboT = 2.4;
      if (e.iai) {
        this.impact(0.06);
        this.floatText(this.player.pos.x, 3.0, this.player.pos.z, `IAI FLASH ×${out.hits}`, STANCE_CSS[e.stance], 20);
      }
      if (e.riposte) {
        this.audio.riposte();
        const f = this.player.front(1.4);
        this.fx.spray(f.x, 1.4, f.z, Math.sin(e.yaw), Math.cos(e.yaw), 18, 0xffd34d, 16);
        this.floatText(f.x, 2.8, f.z, 'RIPOSTE!', '#ffd34d', 20);
      }
    }
  }

  private onPlunge(x: number, z: number): void {
    this.audio.slam();
    this.fx.ring(x, z, STANCE_COLORS[this.weapons.stance], 4, 0.4);
    this.fx.burst(x, 0.3, z, 30, STANCE_COLORS[this.weapons.stance], 10, 0.5, 0.14, 0.9);
    this.swarm.applyRadial(x, z, 3.6, 16, 36, this);
    for (const b of this.bosses) b.applyRadial(x, z, 3.6, 20, 45, this);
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
    for (const b of this.bosses) b.applyRadial(x, z, SHOCK_RADIUS, 0, 30, this);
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

  /**
   * End of the charge: the ultimate for the CURRENT stance. Centre = boss in reach / locked swarm / self.
   * The world freezes for each sequence (scale 0), then the cuts detonate as one true-damage blast.
   *  - Cyan    · THOUSAND-CUT LYSIS : 10 blink-cuts hang in the air → silent sheathe → detonate.
   *  - Amber   · SUNDERING SUN      : rise into a darkened sky → a colossal blade of light crashes down →
   *                                   burning star-scar; massive posture damage (guard breaker).
   *  - Emerald · VERDANT TEMPEST    : 24-cut hyper-speed flurry → spiralling cyclone → detonate + heal.
   */
  private releaseSeverance(): void {
    const p = this.player.pos;
    const c = new THREE.Vector3(p.x, 0, p.z);
    let best = 14;
    for (const b of this.bosses) {
      if (!b.targetable) continue;
      const d = Math.hypot(b.pos.x - p.x, b.pos.z - p.z);
      if (d < best) {
        best = d;
        c.set(b.pos.x, 0, b.pos.z);
      }
    }
    if (best === 14 && this.lock?.kind === 'swarm') c.set(this.lockPos.x, 0, this.lockPos.z);
    const style = this.weapons.stance as 0 | 1 | 2;
    this.ult = { style, phase: style === 0 ? 'cut' : style === 1 ? 'rise' : 'flurry', i: 0, t: 0, center: c };
    this.ultFocus.copy(c);
    this.weapons.consumeSeverance();
    this.hud.banner(ULT_NAMES[style], ULT_SUBS[style], STANCE_CSS[style], 1.6);
    this.impact(0.06);
    this.bloomDuck = 0.4;
    if (style === 1) this.audio.leap();
  }

  /** keep a world point inside the arena (cuts / landing spots) */
  private clampArena(v: THREE.Vector3, margin = 1.2): void {
    const rr = Math.hypot(v.x, v.z);
    const lim = ARENA_RADIUS - margin;
    if (rr > lim) {
      v.x *= lim / rr;
      v.z *= lim / rr;
    }
  }

  /** The T-Cell lands beside the centre, back to it, blade sheathing. */
  private ultLand(c: THREE.Vector3, dist: number): void {
    const away = Math.atan2(this.player.pos.x - c.x, this.player.pos.z - c.z) || 0;
    this.lineA.set(c.x + Math.sin(away) * dist, 0, c.z + Math.cos(away) * dist);
    this.clampArena(this.lineA, 1.5);
    this.player.ultSheathePose(this.lineA.x, this.lineA.z, away);
  }

  private updateUlt(realDt: number): void {
    const u = this.ult!;
    u.t += realDt;
    const c = u.center;
    if (u.style === 0) this.updateUltCyan(u, c);
    else if (u.style === 1) this.updateUltAmber(u, c);
    else this.updateUltEmerald(u, c);
  }

  // ---- Cyan · Thousand-Cut Lysis
  private updateUltCyan(u: UltState, c: THREE.Vector3): void {
    if (u.phase === 'cut') {
      if (u.t < ULT_CUT_GAP) return;
      u.t = 0;
      // chord across the target, every cut a different angle, height and tilt
      const a0 = u.i * 2.399963 + Math.random() * 0.4;
      const a1 = a0 + Math.PI + (Math.random() - 0.5) * 1.1;
      const r = 6.2 + Math.random() * 1.6;
      this.lineA.set(c.x + Math.cos(a0) * r, 0.35 + Math.random() * 2.6, c.z + Math.sin(a0) * r);
      this.lineB.set(c.x + Math.cos(a1) * r, 0.35 + Math.random() * 2.6, c.z + Math.sin(a1) * r);
      this.clampArena(this.lineA);
      this.clampArena(this.lineB);
      this.spawnLine(this.lineA, this.lineB, STANCE_COLORS[u.i % 3], 3, 0.05 + Math.random() * 0.03);
      const yaw = Math.atan2(this.lineB.x - this.lineA.x, this.lineB.z - this.lineA.z);
      this.player.ultCutTo(this.lineB.x, this.lineB.z, yaw, u.i);
      this.fx.spray(this.lineB.x, 1.3, this.lineB.z, Math.sin(yaw), Math.cos(yaw), 6, STANCE_COLORS[u.i % 3], 14);
      this.audio.ultCut(u.i);
      this.shake(0.12, Math.sin(yaw), Math.cos(yaw));
      u.i++;
      if (u.i >= ULT_CUTS) {
        u.phase = 'still';
        u.t = 0;
        this.ultLand(c, 5.5);
        this.audio.ultSheathe();
      }
    } else if (u.phase === 'still') {
      // the world drains of light; only the cuts burn
      this.renderer.toneMappingExposure = 1.1 - 0.82 * Math.min(1, u.t / 0.18);
      if (u.t >= ULT_STILL) {
        u.phase = 'boom';
        u.t = 0;
        this.renderer.toneMappingExposure = 1.1;
        for (const l of this.slashLines) if (l.mesh.visible) l.flash = 0.4;
        this.detonateSeverance(c.x, c.z, 0);
      }
    } else if (u.t >= 0.12) {
      this.ult = null; // world resumes
    }
  }

  // ---- Amber · Sundering Sun
  private updateUltAmber(u: UltState, c: THREE.Vector3): void {
    const amber = STANCE_COLORS[1];
    if (u.phase === 'rise') {
      // the T-Cell rises above the target, blade overhead, as the sky goes dark
      const k = Math.min(1, u.t / 0.5);
      const e = 1 - (1 - k) * (1 - k);
      const away = Math.atan2(this.player.pos.x - c.x, this.player.pos.z - c.z) || 0;
      this.player.ultHover(c.x + Math.sin(away) * 2.5, c.z + Math.cos(away) * 2.5, e * 7.5, away + Math.PI);
      this.renderer.toneMappingExposure = 1.1 - 0.7 * e;
      if (Math.random() < 0.6) this.fx.burst(c.x + (Math.random() - 0.5) * 6, 0.3, c.z + (Math.random() - 0.5) * 6, 2, amber, 3, 0.6, 0.12, 0.95, 2, -9);
      if (u.t >= 0.55) {
        u.phase = 'blade';
        u.t = 0;
        // a colossal blade of light: from the sky straight down onto the target
        this.lineA.set(c.x, 34, c.z);
        this.lineB.set(c.x, 0.2, c.z);
        this.spawnLine(this.lineA, this.lineB, amber, 1.4, 0.6);
        this.audio.iai();
        this.impact(0.05);
      }
    } else if (u.phase === 'blade') {
      if (u.t >= 0.14) {
        u.phase = 'boom';
        u.t = 0;
        this.renderer.toneMappingExposure = 1.1;
        // burning star-scar across the floor
        for (let k = 0; k < 4; k++) {
          const a = (k / 4) * Math.PI + 0.35;
          this.lineA.set(c.x + Math.cos(a) * 13, 0.12, c.z + Math.sin(a) * 13);
          this.lineB.set(c.x - Math.cos(a) * 13, 0.12, c.z - Math.sin(a) * 13);
          this.clampArena(this.lineA, 0.6);
          this.clampArena(this.lineB, 0.6);
          this.spawnLine(this.lineA, this.lineB, amber, 2.4, 0.22);
        }
        for (const l of this.slashLines) if (l.mesh.visible && l.thick > 0.5) l.flash = 0.4;
        // guard-breaker: crushing posture damage to everything under the blade (before the true hit)
        for (const b of this.bosses) b.applyRadial(c.x, c.z, SEVERANCE_RADIUS, 0, b.maxPosture * 0.3, this);
        this.swarm.applyRadial(c.x, c.z, SEVERANCE_RADIUS, 0, 120, this, 20);
        this.player.y = 0;
        this.ultLand(c, 3.2);
        this.detonateSeverance(c.x, c.z, 1);
      }
    } else if (u.t >= 0.12) {
      this.ult = null;
    }
  }

  // ---- Emerald · Verdant Tempest
  private updateUltEmerald(u: UltState, c: THREE.Vector3): void {
    const em = STANCE_COLORS[2];
    if (u.phase === 'flurry') {
      if (u.t < 0.028) return;
      u.t = 0;
      // hyper-speed micro-cuts in a tightening helix around the target
      const a = u.i * 0.95;
      const r = 3.4 - (u.i / ULT_FLURRY) * 1.4;
      const h = 0.4 + (u.i / ULT_FLURRY) * 3.6;
      this.lineA.set(c.x + Math.cos(a) * r, h, c.z + Math.sin(a) * r);
      this.lineB.set(c.x + Math.cos(a + 2.4) * r, h + (Math.random() - 0.5) * 2.2, c.z + Math.sin(a + 2.4) * r);
      this.spawnLine(this.lineA, this.lineB, u.i % 4 === 0 ? 0xffffff : em, 1.6, 0.035);
      this.player.ultCutTo(this.lineB.x, this.lineB.z, Math.atan2(c.x - this.lineB.x, c.z - this.lineB.z), u.i);
      if (u.i % 3 === 0) this.audio.ultCut(u.i % 12);
      this.fx.spray(this.lineB.x, h, this.lineB.z, Math.cos(a + 2.4), Math.sin(a + 2.4), 3, em, 10);
      this.shake(0.06);
      u.i++;
      if (u.i >= ULT_FLURRY) {
        u.phase = 'spiral';
        u.t = 0;
        this.ultLand(c, 4.5);
        this.audio.whirl();
      }
    } else if (u.phase === 'spiral') {
      // an emerald cyclone of light pillars winds outward from the target
      const n = Math.floor(u.t / 0.04);
      if (n > u.i - ULT_FLURRY && n < 12) {
        const k = n;
        const a = k * 0.9;
        const r = 1.5 + k * 0.85;
        this.fx.pillar(c.x + Math.cos(a) * r, c.z + Math.sin(a) * r, em, 0.6);
        u.i = ULT_FLURRY + n;
      }
      this.renderer.toneMappingExposure = 1.1 - 0.4 * Math.min(1, u.t / 0.2);
      if (u.t >= 0.5) {
        u.phase = 'boom';
        u.t = 0;
        this.renderer.toneMappingExposure = 1.1;
        for (const l of this.slashLines) if (l.mesh.visible) l.flash = 0.4;
        this.detonateSeverance(c.x, c.z, 2);
        // tempo: the cyclone restores the host and scrubs extra resistance
        this.player.heal(30);
        for (let k = 0; k < 3; k++) this.weapons.resist[k] = Math.max(0, this.weapons.resist[k] - 25);
        this.floatText(this.player.pos.x, 3.0, this.player.pos.z, '+30 VITALITY', '#2bff88', 18);
      }
    } else if (u.t >= 0.12) {
      this.ult = null;
    }
  }

  /** The detonation: 360° true damage r=12 at the centre, shatters projectiles (AMR purified on release). */
  private detonateSeverance(x: number, z: number, style: 0 | 1 | 2): void {
    const p = this.player;
    // the true-damage blast is centred on the cuts, not on where the T-Cell landed
    const px = p.pos.x;
    const pz = p.pos.z;
    p.pos.x = x;
    p.pos.z = z;
    p.releaseSeverance(this.weapons.stance); // emits the true-damage 360° slash event (once)
    p.pos.x = px;
    p.pos.z = pz;
    this.impact(0.08);
    this.swarm.vaporizeBolts(x, z, SEVERANCE_RADIUS + 0.5);
    this.audio.severance();
    const cols = style === 0 ? STANCE_COLORS : [STANCE_COLORS[style], 0xffffff, STANCE_COLORS[style]];
    for (let k = 0; k < 3; k++) {
      this.fx.wall(x, z, cols[k], SEVERANCE_RADIUS * (0.86 + k * 0.07), 0.6 + k * 0.12, (style === 1 ? 1.6 : 1.3) - k * 0.3);
      this.fx.ring(x, z, cols[k], SEVERANCE_RADIUS + k * 0.6, 0.55 + k * 0.15);
      this.fx.burst(x, 1.2, z, 24, cols[k], 16, 0.7, 0.12, 0.4, 1.3);
    }
    // vertical light pillars spiralling out through the blast radius (never on top of the camera)
    const cam = this.camera.position;
    for (let k = 0; k < 12; k++) {
      const a = k * 2.399963 + this.missionTime;
      const r = 2.5 + (k / 12) * (SEVERANCE_RADIUS - 2.5);
      const qx = x + Math.cos(a) * r;
      const qz = z + Math.sin(a) * r;
      if (Math.hypot(qx - cam.x, qz - cam.z) < 4) continue;
      this.fx.pillar(qx, qz, cols[k % 3], 0.7 + (k % 4) * 0.08);
    }
    this.floatText(x, 3.4, z, style === 2 ? 'AMR PURIFIED −60%' : 'AMR PURIFIED −35%', '#ffffff', 17);
    this.bloomDuck = 1;
    this.hitStop(0.08);
    this.shake(style === 1 ? 1.6 : 1.1);
    this.fovKick = 1;
  }

  // ------------------------------------------------------------------ waves

  private updateWaves(dt: number): void {
    this.waveTime += dt;
    const next = this.waves[this.waveIdx + 1];
    const cur = this.waves[this.waveIdx];
    // Wave 2 mini-boss duel: the Bio-Ronin Vanguard enters and the arena morphs into the Synaptic Dojo
    if (this.waveIdx === 1 && !this.vanguardSpawned && this.waveTime >= VANGUARD_AT) {
      this.vanguardSpawned = true;
      const a = Math.atan2(this.player.pos.z, this.player.pos.x) + Math.PI;
      this.vanguard.spawn(Math.cos(a) * 9, Math.sin(a) * 9);
      this.arena.setTheme(1);
      this.lock = { kind: 'boss', boss: this.vanguard };
      this.hud.banner('BIO-RONIN VANGUARD', 'Lightning Step · deflect its Spore-Kunai back · Mikiri the piercing thrust', '#ffb347', 3.0);
      this.audio.banner();
    }
    const duelOn = this.vanguard.active && !this.vanguard.defeated;
    const curDone = !cur || (cur.rules.every((r) => r.spawned >= r.total) && this.swarm.alive === 0 && !cur.boss && !duelOn && this.waveTime > 6);
    // the final boss waits for the Vanguard duel to finish
    if (next && !duelOn && (this.missionTime >= next.start || curDone)) this.beginWave(this.waveIdx + 1);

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
    if (i === 0) this.arena.setTheme(0);
    if (w.boss) {
      this.boss.spawn(0, -10);
      this.arena.setTheme(2); // Necrotic Citadel
      this.lock = { kind: 'boss', boss: this.boss };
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
    // during the ultimate the camera holds on the cut centre (the T-Cell is teleporting around it)
    const p = this.ult ? this.ultFocus : this.player.pos;
    const ultPull = this.ult ? 5.5 : 0;
    const fx = Math.sin(this.camYaw);
    const fz = Math.cos(this.camYaw);
    const rx = -fz; // right vector of (sin, cos)
    const rz = fx;
    // deathblow: drop to a low, close execution angle
    // tall locked boss (Colossus ~6 u): pull the boom back, lift the pivot and widen the shoulder
    // offset so its head, shoulders and ☣ glyph stay in frame and our body doesn't cover its torso
    const tall = this.lock?.kind === 'boss' ? Math.max(0, this.lock.boss.def.topY - 3.2) * (1 - zoomK) : 0;
    this.camTall += (tall - this.camTall) * 0.08;
    const tk = this.camTall;
    const dist = (CAM_DIST + tk * 1.1 + ultPull) * (1 - 0.42 * zoomK) * (1 - 0.18 * this.sevZoom) - this.recoil * 0.6;
    const pitch = this.camPitch * (1 - 0.75 * zoomK) - 0.05 * zoomK;
    // locked on: shift further over the shoulder so our own body doesn't sit on the target's torso/arms
    this.camLockSh += ((this.lock && !this.ult ? 1 : 0) - this.camLockSh) * 0.08;
    const shoulder = CAM_SHOULDER * (1 + 0.6 * zoomK + tk * 0.3) + this.camLockSh * 1.05 * (1 - zoomK);
    const pivotY = p.y * 0.5 + CAM_LOOK_Y - 0.5 * zoomK + tk * 0.45;
    const px = p.x + rx * shoulder;
    const pz = p.z + rz * shoulder;
    const horiz = Math.cos(pitch) * dist;
    this.camDesired.set(px - fx * horiz, Math.max(0.5, pivotY + Math.sin(pitch) * dist), pz - fz * horiz);

    if (this.lock && this.lock.kind) {
      // frame the player in the foreground and the target ahead of us
      const tFrame = this.lock.kind === 'boss' ? 0.42 : 0.5;
      this.lookDesired.set(
        p.x + (this.lockPos.x - p.x) * tFrame + rx * shoulder * 0.4,
        CAM_LOOK_Y + (this.lockPos.y - CAM_LOOK_Y) * 0.45 + tk * 0.55,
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
    if (this.bloom) this.bloom.strength = BLOOM_STRENGTH * (1 - 0.6 * this.bloomDuck);
    this.recoil *= Math.exp(-dt * 9);
    const fov = CAM_FOV + (CAM_FOV_PUNCH - CAM_FOV) * this.fovKick + zoomK * 4;
    if (Math.abs(fov - this.camera.fov) > 0.01) {
      this.camera.fov = fov;
      this.camera.updateProjectionMatrix();
    }

    // lock-on marker on the target's chest
    this.lockMarker.visible = hasLock;
    if (hasLock) {
      const t = performance.now() / 1000;
      this.lockMarker.position.copy(this.lockPos);
      this.lockMarker.quaternion.copy(this.camera.quaternion);
      this.lockMarker.scale.setScalar((this.lock?.kind === 'boss' ? 1.5 : 1) * (1 + 0.06 * Math.sin(t * 6)));
      // outer diamond turns slowly, inner one counter-rotates
      this.lockMarker.children[0].rotation.z = t * 0.8;
      this.lockMarker.children[1].rotation.z = -t * 1.6;
    }
  }

  private resolveLockSafe(): boolean {
    return this.resolveLock();
  }
}