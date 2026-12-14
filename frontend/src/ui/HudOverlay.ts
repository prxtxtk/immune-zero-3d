import * as THREE from 'three';
import { STANCES, RESIST_THRESHOLD } from '../game/Weapons';
import { STANCE_CSS } from '../game/types';

export interface HudState {
  hp: number;
  maxHp: number;
  posture: number;
  maxPosture: number;
  stance: number;
  resist: readonly number[];
  mutationsEnabled: boolean;
  score: number;
  wave: number;
  waveName: string;
  time: number;
  alive: number;
  fps: number;
  deathblowReady: boolean;
  lockOn: boolean;
  aiLabel: string;
  pointerLocked: boolean;
  playing: boolean;
  shockCd: number;
  shockMax: number;
  whirlCd: number;
  whirlMax: number;
  healCharges: number;
  healMax: number;
  /** seconds until the next charge (0 when full) */
  healRefill: number;
  healRefillMax: number;
  resolve: number;
  harmony: readonly boolean[];
  severanceReady: boolean;
  muted: boolean;
  volume: number;
  boss: {
    visible: boolean;
    name: string;
    key: string;
    hp: number;
    maxHp: number;
    posture: number;
    maxPosture: number;
    pips: number;
    pipsLeft: number;
    resist: number;
  };
}

const FLOAT_POOL = 36;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, parent?: HTMLElement, html?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = cls;
  if (html !== undefined) e.innerHTML = html;
  if (parent) parent.appendChild(e);
  return e;
}

function fmtTime(t: number): string {
  const m = Math.floor(t / 60);
  const s = Math.floor(t % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

/** DOM HUD: HP, Sekiro posture bar, wave/score, 3 AMR resistance meters, boss bar, floating text. */
export class HudOverlay {
  private readonly root: HTMLElement;
  private readonly hpFill: HTMLElement;
  private readonly hpText: HTMLElement;
  private readonly postureL: HTMLElement;
  private readonly postureR: HTMLElement;
  private readonly postureWrap: HTMLElement;
  private readonly waveText: HTMLElement;
  private readonly timeText: HTMLElement;
  private readonly scoreText: HTMLElement;
  private readonly stanceCards: HTMLElement[] = [];
  private readonly resistFills: HTMLElement[] = [];
  private readonly resistPct: HTMLElement[] = [];
  private readonly resistBadge: HTMLElement[] = [];
  private readonly mutationNote: HTMLElement;
  private readonly bossWrap: HTMLElement;
  private readonly bossHp: HTMLElement;
  private readonly bossPostL: HTMLElement;
  private readonly bossPostR: HTMLElement;
  private readonly bossNodes: HTMLElement[] = [];
  private readonly bossResist: HTMLElement;
  private readonly bossName: HTMLElement;
  private readonly goldPulse: HTMLElement;
  private goldT = 0;
  private readonly bannerEl: HTMLElement;
  private readonly controlsEl: HTMLElement;
  private readonly comboEl: HTMLElement;
  private readonly comboNum: HTMLElement;
  private modeBadge: 'local' | 'hosted' | 'offline' | null = null;
  private readonly bannerTitle: HTMLElement;
  private readonly bannerSub: HTMLElement;
  private bannerT = 0;
  private readonly dbPrompt: HTMLElement;
  private readonly statsText: HTMLElement;
  private readonly vignette: HTMLElement;
  private hurtT = 0;
  private readonly floatLayer: HTMLElement;
  private readonly floats: { el: HTMLElement; x: number; y: number; z: number; t: number; dur: number }[] = [];
  private floatNext = 0;
  private readonly modal: HTMLElement;
  private readonly crosshair: HTMLElement;
  private readonly lockHint: HTMLElement;
  private readonly abilityR: { wrap: HTMLElement; shade: HTMLElement; num: HTMLElement };
  private readonly abilityC: { wrap: HTMLElement; shade: HTMLElement; num: HTMLElement };
  private readonly abilityG: { wrap: HTMLElement; shade: HTMLElement; num: HTMLElement };
  private readonly healBadge: HTMLElement;
  private readonly resolveWrap: HTMLElement;
  private readonly resolveFill: HTMLElement;
  private readonly resolveLabel: HTMLElement;
  private readonly pips: HTMLElement[] = [];
  private readonly muteBtn: HTMLButtonElement;
  private readonly volSlider: HTMLInputElement;
  onToggleMute: () => void = () => {};
  onVolume: (v: number) => void = () => {};
  private readonly v = new THREE.Vector3();
  private readonly last = new Map<string, string>();

  constructor(root: HTMLElement) {
    this.root = root;
    root.innerHTML = '';

    this.vignette = el('div', 'absolute inset-0 vignette-hurt opacity-0 transition-opacity duration-150', root);
    this.goldPulse = el('div', 'absolute inset-0 vignette-gold opacity-0', root);
    this.floatLayer = el('div', 'absolute inset-0 overflow-hidden', root);
    this.crosshair = el(
      'div',
      'absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-1.5 h-1.5 rounded-full bg-white/70 shadow-[0_0_6px_#22e6ff] hidden',
      root,
    );
    this.lockHint = el(
      'div',
      'absolute left-1/2 top-[77%] -translate-x-1/2 text-xs tracking-[0.3em] text-cyan-200/80 hud-panel px-3 py-1.5 hidden',
      root,
      'CLICK TO CAPTURE MOUSE · ESC RELEASES',
    );

    // --- top-left: vitals
    const vit = el('div', 'hud-panel absolute top-4 left-4 px-4 py-3 w-72', root);
    el('div', 'text-[11px] tracking-[0.3em] text-cyan-200/80 font-semibold', vit, 'T-CELL RONIN');
    const hpTrack = el('div', 'bar-track h-3 rounded-sm mt-1.5', vit);
    this.hpFill = el('div', 'bar-fill bg-gradient-to-r from-emerald-400 to-cyan-300 shadow-[0_0_10px_#22e6ff]', hpTrack);
    this.hpText = el('div', 'text-[11px] text-slate-300 mt-1 tabular-nums', vit);

    // --- top-center: wave / timer / score
    const top = el('div', 'absolute top-4 left-1/2 -translate-x-1/2 text-center', root);
    this.waveText = el('div', 'text-xs tracking-[0.35em] text-rose-200/90 font-semibold', top);
    this.timeText = el('div', 'text-3xl font-black tabular-nums text-white drop-shadow-[0_0_8px_rgba(34,230,255,0.6)]', top);
    this.scoreText = el('div', 'text-sm tabular-nums text-amber-200/90 font-semibold', top);

    // --- Sekiro boss HUD: nameplate, Deathblow pips, HP bar, prominent posture bar
    this.bossWrap = el('div', 'absolute top-24 left-1/2 -translate-x-1/2 w-[min(620px,78vw)] hidden text-center', root);
    const plate = el('div', 'flex items-center justify-center gap-3 mb-1.5', this.bossWrap);
    const pipBox = el('div', 'flex gap-2 items-center', plate);
    // up to 3: the Colossus hides a third Deathblow node until its Apotheosis
    for (let i = 0; i < 3; i++) this.bossNodes.push(el('div', 'boss-pip', pipBox));
    this.bossName = el('div', 'text-[15px] font-black tracking-[0.32em] text-rose-100 boss-name', plate, '');
    this.bossResist = el('div', 'text-[10px] tracking-widest font-bold min-w-[90px] text-left', plate);
    const bhp = el('div', 'bar-track h-1.5 rounded-sm mx-auto w-[86%]', this.bossWrap);
    this.bossHp = el('div', 'bar-fill bg-gradient-to-r from-rose-700 to-rose-400', bhp);
    const bpost = el('div', 'relative h-3 mt-1.5 mx-auto w-full flex', this.bossWrap);
    const bpl = el('div', 'bar-track flex-1 h-full flex justify-end rounded-l-sm', bpost);
    const bpr = el('div', 'bar-track flex-1 h-full rounded-r-sm', bpost);
    this.bossPostL = el('div', 'h-full bg-gradient-to-l from-yellow-200 via-orange-400 to-red-600', bpl);
    this.bossPostR = el('div', 'h-full bg-gradient-to-r from-yellow-200 via-orange-400 to-red-600', bpr);
    el('div', 'absolute left-1/2 -translate-x-1/2 -top-1 w-1 h-5 bg-white/85 rounded', bpost);

    // --- bottom-center cluster: [R] | posture + Bio-Resolve | [C]
    const cluster = el('div', 'absolute bottom-6 left-1/2 -translate-x-1/2 flex items-center gap-4 z-10', root);
    const ability = (key: string, name: string, color: string) => {
      const wrap = el('div', 'flex flex-col items-center gap-1', cluster);
      const icon = el('div', 'relative w-12 h-12 rounded-full border-2 grid place-items-center overflow-hidden bg-[#0a1226]/80', wrap);
      icon.style.borderColor = color;
      icon.style.boxShadow = `0 0 10px ${color}`;
      el('div', 'text-lg font-black', icon, key).style.color = color;
      const shade = el('div', 'absolute inset-0 rounded-full', icon);
      const num = el('div', 'absolute inset-0 grid place-items-center text-sm font-black text-white tabular-nums', icon);
      el('div', 'text-[9px] tracking-[0.2em] text-slate-300 font-semibold', wrap, name);
      return { wrap: icon, shade, num };
    };
    this.abilityR = ability('R', 'SHOCKWAVE', '#22e6ff');
    const mid = el('div', 'flex flex-col items-center gap-2', cluster);
    // player posture (Sekiro style, fills from the middle)
    this.postureWrap = el('div', 'relative w-[340px] h-2.5 flex transition-opacity duration-300', mid);
    const pl = el('div', 'bar-track flex-1 h-full flex justify-end rounded-l-sm', this.postureWrap);
    const pr = el('div', 'bar-track flex-1 h-full rounded-r-sm', this.postureWrap);
    this.postureL = el('div', 'h-full bg-gradient-to-l from-yellow-200 to-orange-500 shadow-[0_0_8px_#ffb020]', pl);
    this.postureR = el('div', 'h-full bg-gradient-to-r from-yellow-200 to-orange-500 shadow-[0_0_8px_#ffb020]', pr);
    el('div', 'absolute left-1/2 -translate-x-1/2 -top-1 w-1 h-4.5 bg-white/80 rounded', this.postureWrap);
    // Bio-Resolve bar + Tri-Stance Harmony pips
    this.resolveWrap = el('div', 'w-[340px] rounded-md px-2 py-1 border border-amber-200/20 bg-[#0a1226]/70', mid);
    const rhead = el('div', 'flex justify-between items-center mb-1', this.resolveWrap);
    this.resolveLabel = el('div', 'text-[10px] font-black tracking-[0.25em] text-amber-100/80', rhead, '[X] PHAGE SEVERANCE');
    const pipRow = el('div', 'flex gap-1.5 items-center', rhead);
    el('div', 'text-[9px] tracking-widest text-slate-400 mr-1', pipRow, 'HARMONY');
    for (let k = 0; k < 3; k++) {
      const pip = el('div', 'w-2.5 h-2.5 rotate-45 border', pipRow);
      pip.style.borderColor = STANCE_CSS[k];
      this.pips.push(pip);
    }
    const rtrack = el('div', 'bar-track h-1.5 rounded-sm', this.resolveWrap);
    this.resolveFill = el('div', 'bar-fill bg-gradient-to-r from-amber-500 via-yellow-200 to-amber-400', rtrack);
    this.abilityC = ability('C', 'WHIRLWIND', '#2bff88');
    // Cytokine Flask: icon with charge badge; the shade sweeps while the next charge refills
    this.abilityG = ability('G', 'HEAL', '#5dffa0');
    this.healBadge = el('div', 'absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-emerald-400 text-[#04120a] text-[11px] font-black grid place-items-center shadow-[0_0_8px_#5dffa0]', this.abilityG.wrap.parentElement!);
    this.abilityG.wrap.parentElement!.classList.add('relative');

    // --- top-right: audio toggle (clickable)
    const audioBox = el('div', 'hud-panel absolute top-4 right-4 px-2.5 py-1.5 flex items-center gap-2 pointer-events-auto', root);
    this.muteBtn = el('button', 'text-lg leading-none cursor-pointer w-6 text-center', audioBox, '🔊') as HTMLButtonElement;
    this.muteBtn.title = 'Mute / unmute (M)';
    this.muteBtn.addEventListener('click', () => this.onToggleMute());
    this.volSlider = el('input', 'w-20 accent-cyan-400 cursor-pointer', audioBox) as HTMLInputElement;
    this.volSlider.type = 'range';
    this.volSlider.min = '0';
    this.volSlider.max = '100';
    this.volSlider.value = '60';
    this.volSlider.addEventListener('input', () => this.onVolume(Number(this.volSlider.value) / 100));

    this.dbPrompt = el(
      'div',
      'absolute bottom-36 left-1/2 -translate-x-1/2 text-lg font-black tracking-[0.35em] text-rose-400 drop-shadow-[0_0_10px_#ff2a4a] hidden',
      root,
      '◆ LYSIS DEATHBLOW — CLICK / E ◆',
    );

    // --- bottom-left: stances + AMR resistance meters
    const st = el('div', 'hud-panel absolute bottom-4 left-4 p-3 w-[360px]', root);
    const head = el('div', 'flex justify-between items-baseline mb-2', st);
    el('div', 'text-[11px] tracking-[0.28em] text-slate-300 font-semibold', head, 'PHAGE-BLADE STANCES · AMR');
    this.mutationNote = el('div', 'text-[10px] tracking-widest text-slate-500', head);
    for (let k = 0; k < 3; k++) {
      const s = STANCES[k];
      const card = el('div', 'flex items-center gap-2 px-2 py-1.5 rounded-md border border-transparent transition-all duration-100', st);
      el('div', 'w-6 h-6 rounded grid place-items-center text-xs font-black text-slate-900', card, String(k + 1)).style.background = STANCE_CSS[k];
      const mid = el('div', 'flex-1', card);
      const row = el('div', 'flex justify-between text-[11px] font-semibold', mid);
      el('span', '', row, `${s.short} · ${s.name}`).style.color = STANCE_CSS[k];
      this.resistPct.push(el('span', 'tabular-nums text-slate-300', row));
      const track = el('div', 'bar-track h-1.5 rounded-sm mt-1', mid);
      const fill = el('div', 'bar-fill', track);
      fill.style.background = STANCE_CSS[k];
      fill.style.boxShadow = `0 0 8px ${STANCE_CSS[k]}`;
      const tick = el('div', 'absolute top-0 h-full w-[2px] bg-white/70', track);
      tick.style.left = `${RESIST_THRESHOLD}%`;
      this.resistFills.push(fill);
      this.resistBadge.push(el('div', 'text-[9px] font-black tracking-widest px-1.5 py-0.5 rounded bg-rose-500/90 text-white invisible', card, 'RESISTED'));
      this.stanceCards.push(card);
    }

    // --- left-middle: controls + status (always visible — it used to sit under the Intel dock; H hides it)
    const ctl = el('div', 'hud-panel absolute left-4 top-[120px] px-3 py-2.5 text-[10.5px] leading-[18px] text-slate-300 w-[262px] max-h-[calc(100%-300px)] overflow-hidden max-[760px]:hidden', root);
    this.controlsEl = ctl;
    ctl.innerHTML = [
      '<div class="flex justify-between tracking-[0.25em] text-slate-400 font-semibold mb-1"><span>CONTROLS</span><span class="tracking-normal text-slate-500">H hide</span></div>',
      '<div><b class="text-white">WASD</b> move · <b class="text-white">Mouse</b> look · <b class="text-white">F</b> lock-on</div>',
      '<div><b class="text-white">LMB</b> slash combo · <b class="text-white">hold LMB</b> → release = <span class="text-cyan-200">IAI FLASH</span></div>',
      '<div><b class="text-white">RMB</b> tap on impact = <span class="text-amber-300">DEFLECT</span> → next slash = <span class="text-amber-300">RIPOSTE</span></div>',
      '<div><b class="text-white">Shift</b> dash · into <span class="text-rose-400">☣ thrust</span> = Mikiri</div>',
      '<div><b class="text-white">Space</b> jump <span class="text-rose-400">☣ sweeps</span> · LMB mid-air = slam</div>',
      '<div><b class="text-white">E</b> Deathblow a broken foe · <b class="text-white">1/2/3</b> stance</div>',
      '<div><b class="text-white">R</b> shockwave · <b class="text-white">C</b> whirlwind · <b class="text-emerald-300">G</b> heal (2 charges, refill 20 s) ·<b class="text-amber-300">X</b> stance ultimate</div>',
      '<div class="text-slate-400">Bosses guard while idle — deflect, then punish.</div>',
      '<div class="text-slate-500"><b>M</b> mute · <b>V</b> impact flashes · <b>Tab</b> Intel dock</div>',
    ].join('');
    this.statsText = el('div', 'mt-1.5 pt-1.5 border-t border-white/10 text-[10px] text-slate-400 tabular-nums', ctl);

    // --- center banner
    // --- hit combo counter (right-middle, left of the Intel dock)
    this.comboEl = el('div', 'absolute right-[340px] top-[42%] text-right transition-opacity duration-300 pointer-events-none max-[900px]:right-6', root);
    this.comboEl.style.opacity = '0';
    this.comboNum = el('div', 'text-6xl font-black italic leading-none tabular-nums drop-shadow-[0_0_14px_currentColor]', this.comboEl, '0');
    el('div', 'text-xs font-black tracking-[0.5em] italic opacity-90', this.comboEl, 'HITS');

    // upper band, clear of the player, lock reticle and boss silhouette
    this.bannerEl = el('div', 'absolute top-[17%] left-1/2 -translate-x-1/2 text-center hidden pointer-events-none', root);
    this.bannerTitle = el('div', 'text-4xl font-black tracking-[0.2em] drop-shadow-[0_0_18px_currentColor]', this.bannerEl);
    this.bannerSub = el('div', 'text-sm tracking-[0.35em] text-slate-200 mt-2', this.bannerEl);

    for (let i = 0; i < FLOAT_POOL; i++) {
      const f = el('div', 'float-text', this.floatLayer);
      f.style.opacity = '0';
      this.floats.push({ el: f, x: 0, y: 0, z: 0, t: 1, dur: 1 });
    }

    this.modal = el('div', 'absolute inset-0 hidden pointer-events-auto bg-[#060914]/80 backdrop-blur-sm grid place-items-center', root);
  }

  private set(key: string, elx: HTMLElement, value: string, prop: 'text' | 'width' = 'text'): void {
    if (this.last.get(key) === value) return;
    this.last.set(key, value);
    if (prop === 'text') elx.textContent = value;
    else elx.style.width = value;
  }

  update(s: HudState, camera: THREE.Camera, dt: number): void {
    this.set('hp', this.hpFill, `${((Math.max(0, s.hp) / s.maxHp) * 100).toFixed(1)}%`, 'width');
    this.set('hpt', this.hpText, `VITALITY ${Math.ceil(Math.max(0, s.hp))} / ${s.maxHp}`);
    const pp = `${Math.min(100, (s.posture / s.maxPosture) * 100)}%`;
    this.set('pl', this.postureL, pp, 'width');
    this.set('pr', this.postureR, pp, 'width');
    this.postureWrap.style.opacity = s.posture > 1 ? '1' : '0.25';
    this.set('wave', this.waveText, `WAVE ${s.wave} · ${s.waveName}`);
    this.set('time', this.timeText, fmtTime(s.time));
    this.set('score', this.scoreText, `SCORE ${s.score.toLocaleString()}`);
    this.set('mut', this.mutationNote, s.mutationsEnabled ? 'MUTATIONS ACTIVE' : 'MUTATIONS DORMANT');
    this.mutationNote.style.color = s.mutationsEnabled ? '#ff7a8c' : '';

    for (let k = 0; k < 3; k++) {
      const r = s.resist[k];
      this.set(`rf${k}`, this.resistFills[k], `${r.toFixed(1)}%`, 'width');
      this.set(`rp${k}`, this.resistPct[k], `${r.toFixed(0)}% resist`);
      const active = k === s.stance;
      const card = this.stanceCards[k];
      const key = `card${k}`;
      const v = `${active}`;
      if (this.last.get(key) !== v) {
        this.last.set(key, v);
        card.style.borderColor = active ? STANCE_CSS[k] : 'transparent';
        card.style.background = active ? 'rgba(255,255,255,0.06)' : 'transparent';
        card.style.transform = active ? 'translateX(4px)' : '';
      }
      this.resistBadge[k].style.visibility = s.mutationsEnabled && r >= RESIST_THRESHOLD ? 'visible' : 'hidden';
    }

    // boss
    const b = s.boss;
    this.bossWrap.classList.toggle('hidden', !b.visible);
    if (b.visible) {
      this.set('bname', this.bossName, b.name);
      this.bossName.style.color = b.key === 'vanguard' ? '#ffd9a0' : '#ffd0d6';
      this.set('bhp', this.bossHp, `${((b.hp / b.maxHp) * 100).toFixed(1)}%`, 'width');
      const bp = `${Math.min(100, (b.posture / b.maxPosture) * 100).toFixed(1)}%`;
      this.set('bpl', this.bossPostL, bp, 'width');
      this.set('bpr', this.bossPostR, bp, 'width');
      // Deathblow pips: one per phase; lit = still standing, shattered = lysed
      for (let i = 0; i < 3; i++) {
        const pip = this.bossNodes[i];
        const exists = i < b.pips;
        const lit = i < b.pipsLeft;
        const key = `${exists}:${lit}`;
        if (this.last.get(`pip-b${i}`) === key) continue;
        const wasLit = this.last.get(`pip-b${i}`) === 'true:true';
        this.last.set(`pip-b${i}`, key);
        pip.style.display = exists ? '' : 'none';
        pip.classList.toggle('lit', lit);
        if (wasLit && !lit) {
          pip.classList.remove('shatter');
          void pip.offsetWidth;
          pip.classList.add('shatter');
        }
      }
      this.set('bres', this.bossResist, b.resist >= 0 ? `${STANCES[b.resist].short} RESISTANT` : '');
      this.bossResist.style.color = b.resist >= 0 ? STANCE_CSS[b.resist] : '';
    }

    this.dbPrompt.classList.toggle('hidden', !s.deathblowReady);
    this.crosshair.classList.toggle('hidden', !s.playing || s.lockOn);

    // ability cooldowns (conic sweep + seconds)
    for (const [a, cd, max, key] of [
      [this.abilityR, s.shockCd, s.shockMax, 'r'],
      [this.abilityC, s.whirlCd, s.whirlMax, 'c'],
    ] as const) {
      const pct = cd > 0 ? Math.round((cd / max) * 100) : 0;
      this.set(`ab${key}`, a.num, cd > 0 ? String(Math.ceil(cd)) : '');
      const bg = pct > 0 ? `conic-gradient(rgba(4,8,20,0.78) ${pct}%, transparent ${pct}%)` : 'transparent';
      if (this.last.get(`abg${key}`) !== bg) {
        this.last.set(`abg${key}`, bg);
        a.shade.style.background = bg;
        a.wrap.style.opacity = pct > 0 ? '0.75' : '1';
      }
    }

    // Cytokine Flask: charges badge; the sweep + seconds show the refill of the next charge.
    // Usable whenever at least one charge is left, so it only dims when empty.
    {
      const g = this.abilityG;
      const refilling = s.healRefill > 0;
      const pct = refilling ? Math.round((s.healRefill / s.healRefillMax) * 100) : 0;
      this.set('hgc', this.healBadge, String(s.healCharges));
      this.set('hgn', g.num, s.healCharges === 0 && refilling ? String(Math.ceil(s.healRefill)) : '');
      const bg = pct > 0 ? `conic-gradient(rgba(4,8,20,${s.healCharges > 0 ? 0.45 : 0.78}) ${pct}%, transparent ${pct}%)` : 'transparent';
      if (this.last.get('hgbg') !== bg) {
        this.last.set('hgbg', bg);
        g.shade.style.background = bg;
        g.wrap.style.opacity = s.healCharges > 0 ? '1' : '0.7';
        this.healBadge.style.background = s.healCharges > 0 ? '' : '#475569';
      }
    }

    // Bio-Resolve + Harmony
    this.set('res', this.resolveFill, `${s.resolve.toFixed(1)}%`, 'width');
    for (let k = 0; k < 3; k++) {
      const on = s.harmony[k];
      const v = `${on}`;
      if (this.last.get(`pip${k}`) !== v) {
        this.last.set(`pip${k}`, v);
        this.pips[k].style.background = on ? STANCE_CSS[k] : 'transparent';
        this.pips[k].style.boxShadow = on ? `0 0 8px ${STANCE_CSS[k]}` : 'none';
      }
    }
    const readyKey = `${s.severanceReady}`;
    if (this.last.get('sevReady') !== readyKey) {
      this.last.set('sevReady', readyKey);
      this.resolveWrap.classList.toggle('resolve-ready', s.severanceReady);
      this.resolveLabel.textContent = s.severanceReady ? '[X] PHAGE SEVERANCE — READY' : '[X] PHAGE SEVERANCE';
    }

    // audio toggle
    this.set('mute', this.muteBtn, s.muted || s.volume === 0 ? '🔇' : s.volume < 0.4 ? '🔉' : '🔊');
    this.lockHint.classList.toggle('hidden', !s.playing || s.pointerLocked);
    this.set('stats', this.statsText, `${s.fps.toFixed(0)} FPS · ${s.alive} pathogens · AI: ${s.aiLabel}${s.lockOn ? ' · LOCK-ON' : ''}`);

    // banner
    if (this.bannerT > 0) {
      this.bannerT -= dt;
      if (this.bannerT <= 0) this.bannerEl.classList.add('hidden');
      else this.bannerEl.style.opacity = String(Math.min(1, this.bannerT / 0.4));
    }
    if (this.hurtT > 0) {
      this.hurtT -= dt;
      this.vignette.style.opacity = String(Math.max(0, this.hurtT / 0.35));
    }
    if (this.goldT > 0) {
      this.goldT -= dt;
      this.goldPulse.style.opacity = String(Math.max(0, this.goldT / 0.28) * 0.85);
    }

    // floating texts
    const w = this.root.clientWidth;
    const h = this.root.clientHeight;
    for (const f of this.floats) {
      if (f.t >= f.dur) continue;
      f.t += dt;
      const k = f.t / f.dur;
      if (k >= 1) {
        f.el.style.opacity = '0';
        continue;
      }
      this.v.set(f.x, f.y + k * 1.4, f.z).project(camera);
      const sx = (this.v.x * 0.5 + 0.5) * w;
      const sy = (-this.v.y * 0.5 + 0.5) * h;
      const pop = k < 0.12 ? 1.35 - k * 2.9 : 1;
      f.el.style.transform = `translate(${sx}px, ${sy}px) translate(-50%, -50%) scale(${pop})`;
      f.el.style.opacity = String(k > 0.7 ? (1 - k) / 0.3 : 1);
    }
  }

  floatText(x: number, y: number, z: number, text: string, color: string, size = 15): void {
    const f = this.floats[this.floatNext];
    this.floatNext = (this.floatNext + 1) % FLOAT_POOL;
    f.x = x + (Math.random() - 0.5) * 0.6;
    f.y = y;
    f.z = z;
    f.t = 0;
    f.dur = 0.9;
    f.el.textContent = text;
    f.el.style.color = color;
    f.el.style.fontSize = `${size}px`;
    f.el.style.opacity = '1';
  }

  setControlsVisible(v: boolean): void {
    this.controlsEl.style.display = v ? '' : 'none';
  }

  /** H: hide/show the controls card. */
  toggleControls(): void {
    this.setControlsVisible(this.controlsEl.style.display === 'none');
  }

  banner(title: string, sub: string, color: string, dur = 2.6): void {
    this.bannerTitle.textContent = title;
    this.bannerTitle.style.color = color;
    this.bannerSub.textContent = sub;
    this.bannerEl.classList.remove('hidden');
    this.bannerEl.classList.remove('banner-in');
    void this.bannerEl.offsetWidth; // restart animation
    this.bannerEl.classList.add('banner-in');
    this.bannerEl.style.opacity = '1';
    this.bannerT = dur;
  }

  hurt(): void {
    this.hurtT = 0.35;
  }

  /** Subtle gold screen-edge pulse on a perfect deflect. */
  deflectPulse(): void {
    this.goldT = 0.28;
  }
  showStart(onStart: () => void): void {
    this.modal.classList.remove('hidden');
    this.modal.innerHTML = `
      <div class="max-w-xl text-center px-8">
        <div class="text-xs tracking-[0.5em] text-cyan-300/80 mb-3">INTEL GAME FOR GOOD · HUMANITY XP</div>
        <h1 class="text-6xl font-black tracking-tight text-white drop-shadow-[0_0_24px_#22e6ff]">IMMUNE <span class="text-cyan-300">ZERO</span> 3D</h1>
        <p class="mt-5 text-slate-300 leading-relaxed">
          You are a T-Cell Ronin. Superbugs <b class="text-rose-300">evolve resistance</b> to whatever you over-use —
          just like bacteria do to antibiotics. Rotate your three Phage-Blade stances, deflect on the beat,
          and break MRSA-Ω's posture before it adapts.
        </p>
        <div class="mt-5 grid grid-cols-3 gap-2 text-[11px] text-slate-400">
          <div class="hud-panel py-2"><b class="text-white">RMB on impact</b><br/>Perfect Deflect</div>
          <div class="hud-panel py-2"><b class="text-white">Shift into ☣</b><br/>Mikiri Counter</div>
          <div class="hud-panel py-2"><b class="text-white">Space over ☣</b><br/>Jump the Sweep</div>
        </div>
        <button id="startBtn" class="mt-7 px-10 py-3.5 rounded-lg bg-cyan-400 text-slate-950 font-black tracking-[0.3em] hover:bg-cyan-300 hover:shadow-[0_0_30px_#22e6ff] transition cursor-pointer">PLAY MISSION</button>
        <div class="mt-3 text-[11px] text-slate-500">WASD move · LMB slash · RMB deflect · Shift dash · Space jump · G heal · 1/2/3 stance · Headphones recommended</div>
        <div id="modeBadge" class="mt-4 inline-block px-3 py-1 rounded-full text-[10px] tracking-[0.25em] border border-white/15 text-slate-400">CHECKING BACKEND…</div>
      </div>`;
    this.modal.querySelector<HTMLButtonElement>('#startBtn')!.addEventListener('click', () => {
      this.modal.classList.add('hidden');
      onStart();
    });
    if (this.modeBadge) this.setModeBadge(this.modeBadge);
  }

  showPause(paused: boolean, onResume: () => void): void {
    if (paused) {
      this.modal.classList.remove('hidden');
      this.modal.innerHTML = `<div class="text-center"><div class="text-5xl font-black tracking-[0.3em] text-white">PAUSED</div>
        <button id="resumeBtn" class="mt-6 px-8 py-3 rounded-lg bg-cyan-400 text-slate-950 font-black tracking-[0.3em] hover:bg-cyan-300 transition cursor-pointer">RESUME</button>
        <div class="mt-3 text-slate-400 text-xs tracking-widest">Resuming recaptures the mouse · Esc releases it</div></div>`;
      this.modal.querySelector<HTMLButtonElement>('#resumeBtn')!.addEventListener('click', () => onResume());
    } else {
      this.modal.classList.add('hidden');
    }
  }

  /** Anime-style hit counter on the right; pops on every change, gold while a Riposte is primed. */
  setCombo(n: number, riposte: boolean): void {
    const key = `${n}:${riposte}`;
    if (this.last.get('combo') === key) return;
    const prev = Number((this.last.get('combo') ?? '0:').split(':')[0]);
    this.last.set('combo', key);
    const show = n >= 2;
    this.comboEl.style.opacity = show ? '1' : '0';
    if (!show) return;
    this.comboNum.textContent = String(n);
    this.comboEl.style.color = riposte ? '#ffd34d' : n >= 20 ? '#ff6b82' : n >= 10 ? '#7ff8ff' : '#ffffff';
    if (n > prev) {
      this.comboEl.classList.remove('combo-pop');
      void this.comboEl.offsetWidth;
      this.comboEl.classList.add('combo-pop');
    }
  }

  /** Start-screen badge: which brain drives the swarm. */
  setModeBadge(mode: 'local' | 'hosted' | 'offline'): void {
    this.modeBadge = mode;
    const el = this.modal.querySelector<HTMLElement>('#modeBadge');
    if (!el) return;
    const [text, cls] =
      mode === 'local'
        ? ['LOCAL INTEL MODE · OPENVINO SWARM', 'border-cyan-300/60 text-cyan-200']
        : mode === 'hosted'
          ? ['HOSTED MODE · IN-BROWSER SWARM AI', 'border-emerald-300/50 text-emerald-200']
          : ['OFFLINE · IN-BROWSER SWARM AI', 'border-amber-300/50 text-amber-200'];
    el.textContent = text;
    el.className = `mt-4 inline-block px-3 py-1 rounded-full text-[10px] tracking-[0.25em] border ${cls}`;
  }

  /** Close whatever modal (start / pause) is showing. End screen lives in EndModal. */
  hideModal(): void {
    this.modal.classList.add('hidden');
  }
}
