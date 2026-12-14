import './style.css';
import { GameEngine, WebGLUnavailableError } from './game/GameEngine';

const stage = document.getElementById('stage')!;
const hud = document.getElementById('hud')!;
let booted = false;

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

/**
 * Never leave a silent blank screen: a self-contained error card (inline styles, so it renders
 * even if the stylesheet or the game never loaded) inside #hud.
 */
function showFatal(title: string, detail: string, hint: string): void {
  document.getElementById('boot')?.remove();
  document.getElementById('fatalCard')?.remove();
  const card = document.createElement('div');
  card.id = 'fatalCard';
  card.setAttribute('role', 'alert');
  card.style.cssText =
    'position:fixed;inset:0;display:flex;align-items:center;justify-content:center;z-index:80;pointer-events:auto;' +
    "background:rgba(6,9,20,.92);font-family:system-ui,-apple-system,'Segoe UI',sans-serif;color:#e2e8f0";
  card.innerHTML = `
    <div style="max-width:560px;margin:24px;padding:28px 32px;border:1px solid rgba(255,64,96,.45);border-radius:14px;background:rgba(15,20,36,.9);box-shadow:0 0 40px rgba(255,42,74,.15)">
      <div style="font-size:11px;letter-spacing:.45em;color:#ff6b82">IMMUNE ZERO 3D</div>
      <div style="margin-top:10px;font-size:24px;font-weight:800;color:#fff">${esc(title)}</div>
      <p style="margin-top:12px;line-height:1.6;color:#cbd5e1;font-size:14px">${esc(hint)}</p>
      <pre style="margin-top:14px;padding:10px 12px;border-radius:8px;background:rgba(0,0,0,.35);color:#94a3b8;font-size:11px;white-space:pre-wrap;word-break:break-word">${esc(detail)}</pre>
      <button id="fatalReload" style="margin-top:16px;padding:10px 22px;border:0;border-radius:8px;background:#22e6ff;color:#020617;font-weight:800;letter-spacing:.25em;cursor:pointer">RELOAD</button>
    </div>`;
  hud.appendChild(card);
  card.querySelector('#fatalReload')?.addEventListener('click', () => window.location.reload());
}

function describe(err: unknown): string {
  if (err instanceof Error) return `${err.name}: ${err.message}`;
  return String(err);
}

// Errors before the game has mounted are fatal (show the card); after boot they are logged only,
// so one bad frame never blanks a running game.
window.addEventListener('error', (e) => {
  if (!booted) showFatal('The arena failed to start', describe(e.error ?? e.message), 'Something went wrong while loading the game. Try reloading; if it keeps happening, try another browser.');
});
window.addEventListener('unhandledrejection', (e) => {
  if (!booted) showFatal('The arena failed to start', describe(e.reason), 'Something went wrong while loading the game. Try reloading; if it keeps happening, try another browser.');
  else console.warn('[immune-zero] unhandled rejection', e.reason);
});

try {
  const engine = new GameEngine(stage, hud);
  booted = true;
  document.getElementById('boot')?.remove();
  if (import.meta.env.DEV) {
    // dev-only handle for debugging / stress tests from the console
    (window as unknown as { __immune: GameEngine }).__immune = engine;
  }
} catch (err) {
  console.error('[immune-zero] startup failed', err);
  stage.replaceChildren();
  hud.replaceChildren();
  if (err instanceof WebGLUnavailableError) {
    showFatal(
      'WebGL is unavailable',
      describe(err.cause ?? err),
      'Immune Zero 3D needs WebGL. Turn on hardware acceleration in your browser settings (Chrome/Edge: Settings → System → "Use graphics acceleration when available"), update your graphics driver, or try another browser, then reload.',
    );
  } else {
    showFatal('The arena failed to start', describe(err), 'Something went wrong while loading the game. Try reloading; if it keeps happening, try another browser.');
  }
}
