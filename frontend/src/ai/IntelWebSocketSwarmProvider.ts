import { LocalHeuristicSwarmProvider } from './LocalHeuristicSwarmProvider';
import type { SwarmAction, SwarmObservation, SwarmProvider } from './SwarmProvider';

/** Telemetry block of every /ws/swarm reply (measured server-side, CLAUDE.md §6). */
export interface IntelTelemetry {
  infer_ms: number;
  encode_ms: number;
  batch_size: number;
  tick_fps: number;
  cpu_pct: number;
  engine: string;
  device: string;
}

export interface TelemetrySample {
  infer: number;
  rtt: number;
  engine: string;
  batch: number;
}

interface Track {
  prev: Float32Array;
  next: Float32Array;
  cur: Float32Array;
  t: number;
}

const INTERP_MS = 50; // one 20 Hz tick
const STALE_MS = 500; // no reply for this long -> local heuristic takes over
const INFLIGHT_TIMEOUT_MS = 300;
const HISTORY = 60;

/**
 * Local Intel mode brain: streams the observation to ws://…/ws/swarm at the 20 Hz AI tick and
 * interpolates the returned actions between replies so movement stays smooth at 60 FPS.
 *
 * Auto-fallback: a LocalHeuristicSwarmProvider is ticked alongside every frame; whenever the socket
 * is down or replies go stale, `getAction` serves the heuristic instead, so the swarm never freezes.
 * The socket reconnects with backoff.
 */
export class IntelWebSocketSwarmProvider implements SwarmProvider {
  readonly name = 'Intel OpenVINO Swarm';
  readonly kind = 'intel' as const;
  engine: string;
  connected = false;
  last: IntelTelemetry | null = null;
  lastError: string | null = null;
  rttMs = 0;
  readonly history: TelemetrySample[] = [];
  onTelemetry: (t: IntelTelemetry, rtt: number) => void = () => {};

  private ws: WebSocket | null = null;
  private inflight = false;
  private sentAt = 0;
  private lastReplyAt = 0;
  private backoff = 1000;
  private reconnectTimer = 0;
  private disposed = false;
  private readonly fallback = new LocalHeuristicSwarmProvider();
  private readonly tracks = new Map<number, Track>();

  constructor(
    private readonly url: string,
    engine = 'openvino_cpu_int8',
  ) {
    this.engine = engine;
    this.connect();
  }

  /** True while the server is answering; false means the heuristic fallback is driving. */
  get live(): boolean {
    return this.connected && this.lastReplyAt > 0 && performance.now() - this.lastReplyAt < STALE_MS;
  }

  setEngine(engine: string): void {
    this.engine = engine;
  }

  private connect(): void {
    if (this.disposed) return;
    let ws: WebSocket;
    try {
      ws = new WebSocket(this.url);
    } catch (e) {
      this.lastError = String(e);
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      this.connected = true;
      this.inflight = false;
      this.backoff = 1000;
      this.lastError = null;
    };
    ws.onclose = () => {
      this.connected = false;
      this.inflight = false;
      this.ws = null;
      this.scheduleReconnect();
    };
    ws.onerror = () => {
      this.lastError = 'socket error';
    };
    ws.onmessage = (ev) => this.onMessage(ev.data);
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.reconnectTimer) return;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = 0;
      this.connect();
    }, this.backoff);
    this.backoff = Math.min(5000, this.backoff * 2);
  }

  private onMessage(data: unknown): void {
    this.inflight = false;
    if (typeof data !== 'string') return;
    let msg: { actions?: number[][]; telemetry?: IntelTelemetry; error?: string; warning?: string };
    try {
      msg = JSON.parse(data);
    } catch {
      return;
    }
    if (msg.error) {
      this.lastError = msg.error;
      return;
    }
    const now = performance.now();
    this.rttMs = now - this.sentAt;
    this.lastReplyAt = now;
    this.lastError = msg.warning ?? null;
    for (const a of msg.actions ?? []) {
      const id = a[0];
      let tr = this.tracks.get(id);
      if (!tr) {
        tr = { prev: new Float32Array(4), next: new Float32Array(4), cur: new Float32Array(4), t: now };
        for (let k = 0; k < 4; k++) tr.prev[k] = tr.next[k] = tr.cur[k] = a[k + 1];
        this.tracks.set(id, tr);
      } else {
        tr.prev.set(tr.cur); // start from where the interpolation currently is
        for (let k = 0; k < 4; k++) tr.next[k] = a[k + 1];
        tr.t = now;
      }
    }
    if (msg.telemetry) {
      this.last = msg.telemetry;
      this.history.push({ infer: msg.telemetry.infer_ms, rtt: this.rttMs, engine: msg.telemetry.engine, batch: msg.telemetry.batch_size });
      if (this.history.length > HISTORY) this.history.shift();
      this.onTelemetry(msg.telemetry, this.rttMs);
    }
  }

  tick(obs: SwarmObservation, dt: number): void {
    this.fallback.tick(obs, dt); // always warm, so fallback is seamless
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    const now = performance.now();
    if (this.inflight && now - this.sentAt < INFLIGHT_TIMEOUT_MS) return; // backpressure: one tick in flight
    ws.send(JSON.stringify({ engine: this.engine, player: obs.player, bullets: obs.bullets, agents: obs.agents }));
    this.inflight = true;
    this.sentAt = now;
  }

  getAction(id: number): SwarmAction | undefined {
    if (!this.live) return this.fallback.getAction(id);
    const tr = this.tracks.get(id);
    if (!tr) return this.fallback.getAction(id);
    const k = Math.min(1, (performance.now() - tr.t) / INTERP_MS);
    for (let i = 0; i < 4; i++) tr.cur[i] = tr.prev[i] + (tr.next[i] - tr.prev[i]) * k;
    return tr.cur;
  }

  forget(id: number): void {
    this.tracks.delete(id);
    this.fallback.forget(id);
  }

  dispose(): void {
    this.disposed = true;
    window.clearTimeout(this.reconnectTimer);
    this.ws?.close();
    this.tracks.clear();
    this.fallback.dispose();
  }
}
