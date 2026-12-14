/**
 * REST client for the FastAPI backend (CLAUDE.md §6).
 * Base URL: VITE_API_BASE (default http://localhost:8000). Every call has a timeout and never throws
 * into the game loop: failures resolve to `null` (health/benchmarks/leaderboard) or reject (postRun)
 * so the UI can show an "offline" state.
 */

export type ServerMode = 'hosted' | 'local_intel';

export interface Health {
  status: 'ok';
  mode: ServerMode;
  engines: string[];
}

export interface RunSubmit {
  player_name: string;
  score: number;
  duration_s: number;
  peak_resistance_pct: number;
  weapons_switched: number;
  boss_defeated: boolean;
  mode: ServerMode;
}

export interface RunRow extends RunSubmit {
  id: number;
  created_at: string;
}

export interface BenchmarkRow {
  engine: string;
  device: string;
  precision: string;
  batch: number;
  mean_ms: number;
  p95_ms: number;
  agents_per_sec: number;
  speedup_vs_pytorch: number;
  cpu_pct: number;
  model_size_mb: number;
  action_mae_vs_fp32: number;
}

const envBase = (import.meta.env.VITE_API_BASE as string | undefined)?.trim();
const LOCAL_PAGE_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
/**
 * No VITE_API_BASE: the Vite dev server talks to the backend on :8000; a production build opened from
 * a local host is being served BY the backend (FastAPI static mount / desktop exe), so use its origin.
 */
function defaultBase(): string {
  if (!import.meta.env.DEV && LOCAL_PAGE_HOSTS.has(window.location.hostname) && window.location.protocol === 'http:') {
    return window.location.origin;
  }
  return 'http://localhost:8000';
}
export const API_BASE = (envBase && envBase.length > 0 ? envBase : defaultBase()).replace(/\/+$/, '');

const envWs = (import.meta.env.VITE_WS_URL as string | undefined)?.trim();
/** ws(s)://<api host>/ws/swarm unless VITE_WS_URL overrides it. */
export const WS_URL = envWs && envWs.length > 0 ? envWs : `${API_BASE.replace(/^http/, 'ws')}/ws/swarm`;

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** True when this page is served from the local dev machine (Mode B lives here). */
export function isLocalPage(): boolean {
  return LOCAL_HOSTS.has(window.location.hostname);
}

/**
 * The swarm WebSocket URL this page may open, or null. An https page never opens a plain
 * `ws://` socket (mixed content); plain `ws://` is only used from a local http page.
 * An explicitly configured `wss://` URL is always allowed.
 */
export function safeWsUrl(url: string = WS_URL): string | null {
  try {
    const u = new URL(url);
    if (u.protocol === 'wss:') return url;
    if (u.protocol !== 'ws:') return null;
    if (window.location.protocol === 'https:') return null;
    return isLocalPage() || LOCAL_HOSTS.has(u.hostname) ? url : null;
  } catch {
    return null;
  }
}

async function request<T>(path: string, init: RequestInit = {}, timeoutMs = 2500): Promise<T> {
  // an https page can't reach a plain-http API (mixed content): fail fast and quietly instead
  if (window.location.protocol === 'https:' && API_BASE.startsWith('http:') && !isLocalPage()) {
    throw new Error('mixed content: http API from an https page');
  }
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${API_BASE}${path}`, { ...init, signal: ctrl.signal });
    if (!res.ok) {
      let detail = `${res.status}`;
      try {
        detail += ` ${JSON.stringify(await res.json())}`;
      } catch {
        /* non-JSON error body */
      }
      throw new Error(`HTTP ${detail}`);
    }
    return (await res.json()) as T;
  } finally {
    window.clearTimeout(timer);
  }
}

export async function getHealth(): Promise<Health | null> {
  try {
    return await request<Health>('/api/health', {}, 1500);
  } catch {
    return null;
  }
}

export async function getLeaderboard(): Promise<RunRow[] | null> {
  try {
    // generous: a free-tier Render instance may be waking from sleep
    return await request<RunRow[]>('/api/leaderboard', {}, 15000);
  } catch {
    return null;
  }
}

export async function getBenchmarks(): Promise<BenchmarkRow[] | null> {
  try {
    return await request<BenchmarkRow[]>('/api/benchmarks');
  } catch {
    return null;
  }
}

export function postRun(run: RunSubmit): Promise<RunRow> {
  return request<RunRow>(
    '/api/runs',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(run),
    },
    15000,
  );
}
