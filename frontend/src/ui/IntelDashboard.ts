import type { BenchmarkRow } from '../api/client';
import type { IntelWebSocketSwarmProvider } from '../ai/IntelWebSocketSwarmProvider';

/**
 * Live Intel performance dashboard (CLAUDE.md §8). Docked right, toggle with Tab.
 * Zero fake telemetry: every number shown is either measured live by the server (/ws/swarm
 * telemetry, round-trip measured here) or read from docs/benchmarks.csv (labelled "offline bench").
 */

export const ENGINE_LABELS: Record<string, string> = {
  pytorch_cpu: 'PyTorch FP32',
  openvino_cpu_fp32: 'OV FP32 CPU',
  openvino_cpu_int8: 'OV INT8 CPU',
  openvino_igpu_fp16: 'OV FP16 iGPU',
  openvino_npu_or_auto: 'OV INT8 NPU / AUTO',
};
const ENGINE_ORDER = ['pytorch_cpu', 'openvino_cpu_fp32', 'openvino_cpu_int8', 'openvino_igpu_fp16', 'openvino_npu_or_auto'];
const STRESS = [32, 64, 128];
const SPARK_N = 60;

export type DashMode = 'checking' | 'hosted' | 'local';

export interface DashboardState {
  fps: number;
  provider: IntelWebSocketSwarmProvider | null;
  stressN: number;
  agents: number;
  /** current adaptive render resolution (1 = full) */
  renderScale: number;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, parent?: HTMLElement, html?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = cls;
  if (html !== undefined) e.innerHTML = html;
  if (parent) parent.appendChild(e);
  return e;
}

function latencyColor(ms: number): string {
  return ms > 40 ? '#ff3b5c' : ms >= 18 ? '#ffb020' : '#2bff88';
}

export class IntelDashboard {
  private readonly root: HTMLElement;
  private readonly badge: HTMLElement;
  private readonly pills = new Map<string, HTMLButtonElement>();
  private readonly stressBtns: HTMLButtonElement[] = [];
  private readonly missionBtn: HTMLButtonElement;
  private readonly hero: HTMLElement;
  private readonly heroSub: HTMLElement;
  private readonly speedup: HTMLElement;
  private readonly speedupNote: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly detail: HTMLElement;
  private readonly sys: Record<'fps' | 'tick' | 'cpu' | 'device', HTMLElement>;
  private readonly offlinePill: HTMLElement;
  private readonly gpuLine: HTMLElement;
  private gpuName = '';
  private lastGpuText = '';
  private mode: DashMode = 'checking';
  private bench: BenchmarkRow[] = [];
  /** EMA of measured infer_ms per `${engine}@${batchBucket}` (this session). */
  private readonly ema = new Map<string, { v: number; n: number }>();
  private lastHistLen = -1;
  private lastSampleKey = '';
  private visible = true;
  private suppressed = false;
  private throttle = 0;
  /** Notified when Tab shows/hides the dock (the HUD hides its controls card under it). */
  onVisibility: (visible: boolean) => void = () => {};

  constructor(
    host: HTMLElement,
    private readonly deps: { onEngine: (e: string) => void; onStress: (n: number) => void },
  ) {
    this.root = el('div', 'fixed top-16 right-4 w-[310px] z-40 pointer-events-auto hud-panel p-3 text-slate-200 select-none transition-opacity duration-200', host);

    const head = el('div', 'flex items-center justify-between', this.root);
    el('div', 'text-[11px] font-black tracking-[0.22em] text-cyan-200', head, 'INTEL OPENVINO · SWARM AI');
    el('div', 'text-[9px] text-slate-500 tracking-widest', head, 'TAB');
    this.badge = el('div', 'mt-1.5 inline-block text-[10px] font-bold tracking-widest px-2 py-0.5 rounded', this.root);

    // engine pills
    const pillRow = el('div', 'mt-2.5 grid grid-cols-2 gap-1.5', this.root);
    for (const e of ENGINE_ORDER) {
      const b = el('button', 'text-[11px] font-bold py-1.5 rounded border border-white/10 bg-white/5 cursor-pointer transition disabled:opacity-30 disabled:cursor-not-allowed', pillRow, ENGINE_LABELS[e]);
      if (ENGINE_ORDER.length % 2 === 1 && e === ENGINE_ORDER[ENGINE_ORDER.length - 1]) b.classList.add('col-span-2');
      b.addEventListener('click', () => this.deps.onEngine(e));
      this.pills.set(e, b);
    }

    // hero metrics
    const heroRow = el('div', 'mt-3 flex items-end justify-between', this.root);
    const heroL = el('div', '', heroRow);
    this.hero = el('div', 'text-4xl font-black tabular-nums leading-none', heroL, '—');
    this.heroSub = el('div', 'text-[10px] text-slate-400 mt-1 tracking-wider', heroL, 'inference latency');
    const heroR = el('div', 'text-right', heroRow);
    this.speedup = el('div', 'text-lg font-black px-2 py-0.5 rounded bg-emerald-400/15 text-emerald-300 tabular-nums', heroR, '—');
    this.speedupNote = el('div', 'text-[9px] text-slate-500 mt-1', heroR, '');

    this.canvas = el('canvas', 'mt-2 w-full h-14 rounded bg-black/30', this.root);
    this.canvas.width = 572;
    this.canvas.height = 112;
    this.ctx = this.canvas.getContext('2d')!;
    this.detail = el('div', 'mt-1 text-[10px] text-slate-400 tabular-nums', this.root);

    // stress test
    const st = el('div', 'mt-3', this.root);
    el('div', 'text-[10px] tracking-[0.22em] text-slate-400 mb-1', st, 'SWARM STRESS TEST · RL AGENTS');
    const stRow = el('div', 'flex gap-1.5', st);
    for (const n of STRESS) {
      const b = el('button', 'flex-1 text-xs font-black py-1.5 rounded border border-cyan-300/30 bg-cyan-400/10 text-cyan-100 cursor-pointer hover:bg-cyan-400/25 transition', stRow, String(n));
      b.addEventListener('click', () => this.deps.onStress(n));
      this.stressBtns.push(b);
    }
    this.missionBtn = el('button', 'flex-1 text-[10px] font-bold py-1.5 rounded border border-white/15 bg-white/5 cursor-pointer hover:bg-white/10 transition', stRow, 'MISSION');
    this.missionBtn.addEventListener('click', () => this.deps.onStress(0));

    // system row
    const sysRow = el('div', 'mt-3 grid grid-cols-3 gap-1 text-center', this.root);
    const cell = (label: string) => {
      const c = el('div', 'rounded bg-white/5 py-1', sysRow);
      const v = el('div', 'text-sm font-black tabular-nums', c, '—');
      el('div', 'text-[9px] text-slate-500 tracking-wider', c, label);
      return v;
    };
    this.sys = { fps: cell('RENDER FPS'), tick: cell('AI TICK HZ'), cpu: cell('CPU %'), device: el('div', 'mt-1.5 text-[10px] text-slate-300 truncate', this.root, '') };
    // which GPU draws the game (WebGL renderer string) + the adaptive render resolution
    this.gpuLine = el('div', 'mt-0.5 text-[10px] text-slate-400 truncate', this.root, '');
    this.offlinePill = el('div', 'mt-1.5 hidden text-center text-[10px] font-bold tracking-widest py-1 rounded bg-emerald-400/15 text-emerald-300', this.root, '100% ON-DEVICE • OFFLINE READY');
    el('div', 'mt-1.5 text-[9px] text-slate-500', this.root, 'B cycles engine · N cycles stress test · Esc frees the mouse');

    // drop focus after any click so Space (jump) can't re-trigger a focused button
    this.root.addEventListener('click', () => (document.activeElement as HTMLElement | null)?.blur());
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Tab') this.toggle();
    });
    this.setMode('checking', []);
  }

  toggle(): void {
    this.visible = !this.visible;
    this.applyVisibility();
    this.onVisibility(this.visible);
  }

  /**
   * Keep the dock off the title screen: it sits in a higher layer than the HUD and would cover
   * the PLAY MISSION button on narrow windows. Independent of the Tab toggle.
   */
  setSuppressed(s: boolean): void {
    this.suppressed = s;
    this.applyVisibility();
  }

  private applyVisibility(): void {
    const show = this.visible && !this.suppressed;
    this.root.style.opacity = show ? '1' : '0';
    this.root.style.pointerEvents = show ? 'auto' : 'none';
  }

  setMode(mode: DashMode, engines: string[]): void {
    this.mode = mode;
    const local = mode === 'local';
    this.badge.textContent = mode === 'checking' ? 'CONNECTING…' : local ? 'LOCAL INTEL MODE' : 'Hosted Fallback Active';
    this.badge.className = `mt-1.5 inline-block text-[10px] font-bold tracking-widest px-2 py-0.5 rounded ${
      local ? 'bg-cyan-400/20 text-cyan-200' : 'bg-amber-400/20 text-amber-200'
    }`;
    for (const [e, b] of this.pills) b.disabled = !(local && engines.includes(e));
    this.offlinePill.classList.toggle('hidden', !local);
    if (local) {
      this.detail.textContent = 'start a mission or stress test to stream the swarm';
    } else {
      this.hero.textContent = '—';
      this.heroSub.textContent = 'browser heuristic swarm (no ML)';
      this.speedup.textContent = '—';
      this.speedupNote.textContent = '';
      this.detail.textContent = mode === 'hosted' ? 'Run the local backend with LOCAL_INTEL_MODE=true for OpenVINO inference.' : '';
      this.sys.device.textContent = '';
    }
  }

  setBenchmarks(rows: BenchmarkRow[]): void {
    this.bench = rows;
    if (this.mode !== 'local') this.showHostedBench();
  }

  /**
   * Hosted mode can't run OpenVINO, but the measured results from docs/benchmarks.csv are real:
   * show them (clearly labelled as an offline measurement), pitched as throughput + CPU headroom —
   * per-tick latency (≈1–4 ms inside a 50 ms AI tick) is not something a player can feel.
   */
  private showHostedBench(): void {
    const b = 64;
    const int8 = this.bench.find((r) => r.engine === 'openvino_cpu_int8' && r.batch === b);
    const pt = this.bench.find((r) => r.engine === 'pytorch_cpu' && r.batch === b);
    if (!int8 || !pt) return;
    this.hero.textContent = `${int8.mean_ms.toFixed(2)} ms`;
    this.hero.style.color = latencyColor(int8.mean_ms);
    this.heroSub.textContent = `OV INT8 CPU · ${b} agents · measured offline`;
    this.speedup.textContent = `${(pt.mean_ms / int8.mean_ms).toFixed(1)}× vs PyTorch`;
    this.speedupNote.textContent = 'offline bench · i5-12500H';
    this.detail.textContent = `${Math.round(int8.agents_per_sec).toLocaleString()} agents/s · CPU ${pt.cpu_pct.toFixed(0)}% → ${int8.cpu_pct.toFixed(0)}% vs PyTorch — headroom for the game. Live engine switching runs with the local backend.`;
  }

  private bucket(batch: number): number {
    return Math.max(16, Math.round(batch / 16) * 16);
  }

  private record(engine: string, batch: number, ms: number): void {
    const key = `${engine}@${this.bucket(batch)}`;
    const e = this.ema.get(key);
    if (!e) this.ema.set(key, { v: ms, n: 1 });
    else {
      e.v += (ms - e.v) * 0.15;
      e.n++;
    }
  }

  /** Live speedup from this session's measurements, else the offline benchmark CSV, else null. */
  private speedupFor(engine: string, batch: number): { x: number; note: string } | null {
    const b = this.bucket(batch);
    const cur = this.ema.get(`${engine}@${b}`);
    const base = this.ema.get(`pytorch_cpu@${b}`);
    if (cur && base && cur.n >= 5 && base.n >= 5) return { x: base.v / cur.v, note: `live, B≈${b}` };
    if (this.bench.length) {
      const sizes = [...new Set(this.bench.map((r) => r.batch))];
      const nb = sizes.reduce((a, s) => (Math.abs(s - batch) < Math.abs(a - batch) ? s : a), sizes[0]);
      const row = this.bench.find((r) => r.engine === engine && r.batch === nb);
      const pt = this.bench.find((r) => r.engine === 'pytorch_cpu' && r.batch === nb);
      if (row && pt) return { x: pt.mean_ms / row.mean_ms, note: `offline bench, B=${nb}` };
    }
    return null;
  }

  /** WebGL renderer name, e.g. "Intel(R) UHD Graphics" (read once from the GPU by the engine). */
  setRenderGpu(name: string): void {
    this.gpuName = name;
  }

  update(s: DashboardState, dt: number): void {
    this.sys.fps.textContent = s.fps.toFixed(0);
    if (this.gpuName) {
      const txt = `WebGL render · ${this.gpuName} · ${Math.round(s.renderScale * 100)}% res`;
      if (txt !== this.lastGpuText) {
        this.lastGpuText = txt;
        this.gpuLine.textContent = txt;
        this.gpuLine.title = txt;
      }
    }
    const p = s.provider;
    for (const [i, b] of this.stressBtns.entries()) {
      const on = s.stressN === STRESS[i];
      b.style.background = on ? 'rgba(34,230,255,0.45)' : '';
      b.style.color = on ? '#03131a' : '';
    }
    this.missionBtn.style.opacity = s.stressN ? '1' : '0.5';
    if (this.mode !== 'local' || !p) {
      this.sys.tick.textContent = '—';
      this.sys.cpu.textContent = '—';
      this.drawSpark([]);
      return;
    }

    // ingest new samples (provider.history is a ring of the last 60 replies)
    const h = p.history;
    const last = h[h.length - 1];
    const key = last ? `${h.length}:${last.infer}:${last.rtt}` : '';
    if (last && key !== this.lastSampleKey) {
      this.lastSampleKey = key;
      this.record(last.engine, last.batch, last.infer);
    }

    for (const [e, b] of this.pills) {
      const on = e === p.engine;
      b.style.borderColor = on ? '#22e6ff' : '';
      b.style.background = on ? 'rgba(34,230,255,0.22)' : '';
      b.style.color = on ? '#ffffff' : '';
    }

    this.throttle -= dt;
    if (this.throttle > 0 && h.length === this.lastHistLen) return;
    this.throttle = 0.1;
    this.lastHistLen = h.length;

    const t = p.last;
    const live = p.live;
    this.badge.textContent = live ? 'LOCAL INTEL MODE · LIVE' : p.connected ? 'LOCAL INTEL · WAITING' : 'RECONNECTING · HEURISTIC FALLBACK';
    if (t && live) {
      this.hero.textContent = `${t.infer_ms.toFixed(1)} ms`;
      this.hero.style.color = latencyColor(t.infer_ms);
      this.heroSub.textContent = `${ENGINE_LABELS[t.engine] ?? t.engine} · batch ${t.batch_size}`;
      const sp = this.speedupFor(t.engine, t.batch_size);
      if (t.engine === 'pytorch_cpu') {
        this.speedup.textContent = 'baseline';
        this.speedupNote.textContent = 'PyTorch FP32';
      } else if (sp) {
        this.speedup.textContent = `${sp.x.toFixed(1)}× vs PyTorch`;
        this.speedupNote.textContent = sp.note;
      } else {
        this.speedup.textContent = '—';
        this.speedupNote.textContent = 'switch to PyTorch once to measure';
      }
      this.detail.textContent = `encode ${t.encode_ms.toFixed(2)} ms · round-trip ${p.rttMs.toFixed(1)} ms · ${s.agents} agents`;
      this.sys.tick.textContent = t.tick_fps.toFixed(1);
      this.sys.cpu.textContent = t.cpu_pct.toFixed(0);
      this.sys.device.textContent = t.device;
    } else {
      this.hero.textContent = '—';
      this.hero.style.color = '';
      this.heroSub.textContent = p.lastError ?? 'waiting for /ws/swarm…';
    }
    this.drawSpark(h.map((x) => x.infer));
  }

  private drawSpark(vals: number[]): void {
    const c = this.ctx;
    const W = this.canvas.width;
    const H = this.canvas.height;
    c.clearRect(0, 0, W, H);
    // threshold guides at 18 / 40 ms when in range
    const max = Math.max(10, ...vals.map((v) => v * 1.25));
    c.lineWidth = 1;
    for (const [ms, col] of [
      [18, 'rgba(255,176,32,0.35)'],
      [40, 'rgba(255,59,92,0.35)'],
    ] as const) {
      if (ms < max) {
        const y = H - (ms / max) * (H - 8) - 4;
        c.strokeStyle = col;
        c.setLineDash([6, 6]);
        c.beginPath();
        c.moveTo(0, y);
        c.lineTo(W, y);
        c.stroke();
      }
    }
    c.setLineDash([]);
    if (vals.length < 2) return;
    c.lineWidth = 4;
    const step = W / (SPARK_N - 1);
    const x0 = W - (vals.length - 1) * step;
    for (let i = 1; i < vals.length; i++) {
      const ya = H - (vals[i - 1] / max) * (H - 8) - 4;
      const yb = H - (vals[i] / max) * (H - 8) - 4;
      c.strokeStyle = latencyColor(vals[i]);
      c.beginPath();
      c.moveTo(x0 + (i - 1) * step, ya);
      c.lineTo(x0 + i * step, yb);
      c.stroke();
    }
  }
}
