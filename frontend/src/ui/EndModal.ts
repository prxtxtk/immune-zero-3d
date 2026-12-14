import { getLeaderboard, postRun, type RunRow, type ServerMode } from '../api/client';
import { RESIST_THRESHOLD, STANCES } from '../game/Weapons';
import { STANCE_CSS } from '../game/types';

export interface EndStats {
  victory: boolean;
  score: number;
  durationS: number;
  peakResistPct: number;
  peakPerStance: readonly number[];
  hitsPerStance: readonly number[];
  stanceSwitches: number;
  kills: number;
  deflects: number;
  mikiris: number;
  deathblows: number;
  bossDefeated: boolean;
  mode: ServerMode;
}

const NAME_KEY = 'immune-zero-3d:name';
/** Below this many landed hits the run is too short to judge stewardship. */
const MIN_VERDICT_HITS = 15;

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

function fmtTime(t: number): string {
  return `${Math.floor(t / 60)}:${Math.floor(t % 60)
    .toString()
    .padStart(2, '0')}`;
}

/**
 * Victory / Defeat screen: AMR clinical breakdown of how the player's "antibiotic" use shaped
 * resistance, plus leaderboard submission to POST /api/runs and the top-15 from /api/leaderboard.
 */
export class EndModal {
  private readonly root: HTMLElement;

  constructor(host: HTMLElement) {
    this.root = document.createElement('div');
    this.root.className = 'fixed inset-0 z-50 hidden bg-[#060914]/85 backdrop-blur-sm overflow-y-auto overflow-x-hidden';
    host.appendChild(this.root);
  }

  hide(): void {
    this.root.classList.add('hidden');
    this.root.innerHTML = '';
  }

  show(r: EndStats, onRetry: () => void): void {
    const title = r.victory ? 'INFECTION CLEARED' : 'HOST OVERWHELMED';
    const color = r.victory ? '#2bff88' : '#ff2a4a';
    const rawHits = r.hitsPerStance.reduce((a, b) => a + b, 0);
    const totalHits = rawHits || 1;
    const worst = r.peakPerStance.indexOf(Math.max(...r.peakPerStance));
    const resisted = r.peakPerStance.filter((p) => p >= RESIST_THRESHOLD).length;
    const topShare = Math.max(...r.hitsPerStance) / totalHits;
    // only praise stewardship that was actually practised: enough strikes, and more than one "drug"
    const verdict =
      resisted > 0
        ? `${STANCES[worst].short} (${STANCES[worst].name}) peaked at ${r.peakPerStance[worst].toFixed(0)}%: over-use selected for resistant pathogens, the same pressure that turned methicillin-sensitive staph into MRSA.`
        : rawHits < MIN_VERDICT_HITS
          ? `Too few strikes (${rawHits}) for a clinical verdict — like a course of antibiotics stopped on day one. Land ${MIN_VERDICT_HITS}+ hits and rotate stances to see how resistance responds.`
          : topShare > 0.6
            ? `${STANCES[r.hitsPerStance.indexOf(Math.max(...r.hitsPerStance))].short} carried ${(topShare * 100).toFixed(0)}% of your hits. It stayed under ${RESIST_THRESHOLD}% this time, but leaning on one "drug" is exactly how resistance starts in a longer infection.`
            : r.stanceSwitches < 3
              ? `Resistance peaked at ${Math.max(...r.peakPerStance).toFixed(0)}% — the infection ended before it could adapt. In a longer course, deliberately rotating stances (antibiotics) is what keeps them working.`
              : `You rotated stances ${r.stanceSwitches} times and never let one cross ${RESIST_THRESHOLD}% — the swarm stayed susceptible. That is antimicrobial stewardship.`;
    const row = (k: string, v: string) =>
      `<div class="flex justify-between py-1 border-b border-white/5"><span class="text-slate-400">${k}</span><span class="text-white font-semibold tabular-nums">${v}</span></div>`;
    const stanceBars = [0, 1, 2]
      .map((k) => {
        const share = (r.hitsPerStance[k] / totalHits) * 100;
        const peak = r.peakPerStance[k];
        return `<div class="mb-2">
          <div class="flex justify-between text-[11px] font-semibold"><span style="color:${STANCE_CSS[k]}">${STANCES[k].short} · ${STANCES[k].name}</span>
          <span class="tabular-nums text-slate-300">${share.toFixed(0)}% of hits · peak ${peak.toFixed(0)}% resist</span></div>
          <div class="relative h-1.5 bg-white/10 rounded mt-1 overflow-hidden">
            <div class="h-full" style="width:${peak.toFixed(1)}%;background:${STANCE_CSS[k]};box-shadow:0 0 8px ${STANCE_CSS[k]}"></div>
            <div class="absolute top-0 h-full w-[2px] bg-white/70" style="left:${RESIST_THRESHOLD}%"></div>
          </div></div>`;
      })
      .join('');

    this.root.innerHTML = `
      <div class="min-h-full grid place-items-center p-6">
        <div class="hud-panel w-[min(900px,96vw)] p-6 grid md:grid-cols-2 gap-6">
          <div>
            <div class="text-3xl font-black tracking-[0.12em]" style="color:${color};text-shadow:0 0 18px ${color}">${title}</div>
            <div class="text-xs tracking-[0.3em] text-slate-400 mt-1">AMR CLINICAL BREAKDOWN</div>
            <div class="mt-4">${stanceBars}</div>
            <p class="mt-2 text-sm text-slate-200 leading-relaxed">${esc(verdict)}</p>
            <p class="mt-2 text-xs text-slate-400 leading-relaxed">In the real world, bacterial antimicrobial resistance was directly responsible for an estimated
              1.27 million deaths in 2019 (GRAM study, <i>The Lancet</i>, 2022). Using the right drug, only when needed, and finishing the course keeps
              antibiotics working.</p>
            <div class="mt-4 text-sm">
              ${row('Score', r.score.toLocaleString())}
              ${row('Duration', fmtTime(r.durationS))}
              ${row('Pathogens lysed', String(r.kills))}
              ${row('Perfect deflects · Mikiri · Deathblows', `${r.deflects} · ${r.mikiris} · ${r.deathblows}`)}
              ${row('Stance switches', String(r.stanceSwitches))}
              ${row('MRSA-Ω defeated', r.bossDefeated ? 'YES' : 'NO')}
            </div>
          </div>
          <div class="flex flex-col">
            <div class="text-xs tracking-[0.3em] text-slate-400">LEADERBOARD · TOP 15</div>
            <form id="runForm" class="mt-2 flex gap-2">
              <input id="runName" maxlength="24" required placeholder="Your name" autocomplete="off"
                class="flex-1 bg-black/40 border border-white/15 rounded px-3 py-2 text-sm text-white outline-none focus:border-cyan-300" />
              <button id="runSubmit" class="px-4 py-2 rounded bg-cyan-400 text-slate-950 font-black text-xs tracking-widest cursor-pointer hover:bg-cyan-300 disabled:opacity-40">SUBMIT</button>
            </form>
            <div id="runMsg" class="text-[11px] text-slate-400 mt-1 h-4"></div>
            <div id="board" class="mt-2 flex-1 min-h-[220px] text-sm"></div>
            <button id="retryBtn" class="mt-4 px-8 py-3 rounded-lg bg-white/10 border border-white/20 text-white font-black tracking-[0.3em] hover:bg-white/20 transition cursor-pointer">RETRY MISSION</button>
          </div>
        </div>
      </div>`;
    this.root.classList.remove('hidden');

    const nameInput = this.root.querySelector<HTMLInputElement>('#runName')!;
    const submit = this.root.querySelector<HTMLButtonElement>('#runSubmit')!;
    const msg = this.root.querySelector<HTMLElement>('#runMsg')!;
    nameInput.value = localStorage.getItem(NAME_KEY) ?? '';
    // keep game hotkeys (WASD, Tab, digits…) from firing while typing
    nameInput.addEventListener('keydown', (e) => e.stopPropagation());

    let highlight = -1;
    const renderBoard = async () => {
      const board = this.root.querySelector<HTMLElement>('#board');
      if (!board) return;
      board.innerHTML = '<div class="text-slate-500 text-xs">loading…</div>';
      const rows = await getLeaderboard();
      if (!this.root.contains(board)) return;
      board.innerHTML = rows === null ? '<div class="text-amber-300 text-xs">Leaderboard offline — backend not reachable.</div>' : this.table(rows, highlight);
    };
    void renderBoard();

    this.root.querySelector<HTMLFormElement>('#runForm')!.addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = nameInput.value.trim();
      if (!name) return;
      submit.disabled = true;
      msg.textContent = 'submitting…';
      try {
        const saved = await postRun({
          player_name: name,
          score: Math.round(r.score),
          duration_s: Math.round(r.durationS * 10) / 10,
          peak_resistance_pct: Math.round(r.peakResistPct * 10) / 10,
          weapons_switched: r.stanceSwitches,
          boss_defeated: r.bossDefeated,
          mode: r.mode,
        });
        localStorage.setItem(NAME_KEY, name);
        highlight = saved.id;
        msg.textContent = 'run saved ✓';
        await renderBoard();
      } catch (err) {
        submit.disabled = false;
        msg.textContent = `could not save run (${err instanceof Error ? err.message : 'offline'})`;
      }
    });

    this.root.querySelector<HTMLButtonElement>('#retryBtn')!.addEventListener('click', () => {
      this.hide();
      onRetry();
    });
  }

  private table(rows: RunRow[], highlight: number): string {
    if (rows.length === 0) return '<div class="text-slate-500 text-xs">No runs yet — be the first.</div>';
    const body = rows
      .map((r, i) => {
        const me = r.id === highlight;
        return `<tr class="${me ? 'bg-cyan-400/20' : i % 2 ? 'bg-white/[0.03]' : ''}">
          <td class="py-1 pl-2 text-slate-400 tabular-nums">${i + 1}</td>
          <td class="py-1 font-semibold ${me ? 'text-cyan-200' : 'text-white'}">${esc(r.player_name)}</td>
          <td class="py-1 text-right tabular-nums">${r.score.toLocaleString()}</td>
          <td class="py-1 text-right tabular-nums text-slate-400">${r.peak_resistance_pct.toFixed(0)}%</td>
          <td class="py-1 pr-2 text-right">${r.boss_defeated ? '☣' : ''}${r.mode === 'local_intel' ? ' <span class="text-cyan-300 text-[10px]">INTEL</span>' : ''}</td>
        </tr>`;
      })
      .join('');
    return `<table class="w-full text-[13px]"><thead><tr class="text-[10px] tracking-widest text-slate-500">
      <th class="text-left pl-2">#</th><th class="text-left">NAME</th><th class="text-right">SCORE</th><th class="text-right">PEAK R</th><th></th>
      </tr></thead><tbody>${body}</tbody></table>`;
  }
}
