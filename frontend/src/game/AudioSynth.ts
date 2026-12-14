/**
 * Procedural Web Audio SFX. Zero audio files: oscillators, FM pairs and filtered noise.
 * The AudioContext is created + resumed on the very first pointerdown/keydown anywhere
 * (`installUnlock`), so browsers never leave it silently suspended.
 */
export class AudioSynth {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private sfx!: GainNode;
  private noiseBuf!: AudioBuffer;
  private shaper!: WaveShaperNode;
  private readonly lastPlay = new Map<string, number>();
  private droneGain: GainNode | null = null;
  private volume = 0.6;
  muted = false;
  /** Notifies the HUD when mute/volume changes. */
  onChange: () => void = () => {};

  /** Create/resume the context on the first user gesture of any kind. */
  installUnlock(): void {
    const unlock = () => {
      this.init();
      if (this.ctx && this.ctx.state === 'running') {
        window.removeEventListener('pointerdown', unlock, true);
        window.removeEventListener('keydown', unlock, true);
      }
    };
    window.addEventListener('pointerdown', unlock, true);
    window.addEventListener('keydown', unlock, true);
  }

  init(): void {
    if (this.ctx) {
      if (this.ctx.state !== 'running') void this.ctx.resume();
      return;
    }
    const ctx = new AudioContext();
    this.ctx = ctx;
    void ctx.resume();
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -12;
    comp.ratio.value = 5;
    comp.attack.value = 0.002;
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : this.volume;
    this.sfx = ctx.createGain();
    this.sfx.connect(comp);
    comp.connect(this.master);
    this.master.connect(ctx.destination);

    const len = ctx.sampleRate;
    this.noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = this.noiseBuf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;

    // soft-clip curve for punchy booms
    this.shaper = ctx.createWaveShaper();
    const curve = new Float32Array(1024);
    for (let i = 0; i < 1024; i++) {
      const x = (i / 1023) * 2 - 1;
      curve[i] = Math.tanh(x * 3);
    }
    this.shaper.curve = curve;
    this.shaper.connect(this.sfx);
    this.startDrone();
  }

  get running(): boolean {
    return !!this.ctx && this.ctx.state === 'running';
  }

  get level(): number {
    return this.volume;
  }

  setMuted(m: boolean): void {
    this.muted = m;
    if (this.ctx) this.master.gain.setTargetAtTime(m ? 0 : this.volume, this.ctx.currentTime, 0.03);
    this.onChange();
  }

  toggleMute(): void {
    this.setMuted(!this.muted);
  }

  setVolume(v: number): void {
    this.volume = Math.max(0, Math.min(1, v));
    if (this.volume > 0 && this.muted) this.muted = false;
    if (this.ctx) this.master.gain.setTargetAtTime(this.muted ? 0 : this.volume, this.ctx.currentTime, 0.03);
    this.onChange();
  }

  /** Throttle identical sounds so 40 simultaneous deaths don't clip. */
  private gate(key: string, minMs: number): boolean {
    if (!this.ctx || this.muted) return false;
    const now = performance.now();
    const last = this.lastPlay.get(key) ?? 0;
    if (now - last < minMs) return false;
    this.lastPlay.set(key, now);
    return true;
  }

  // ------------------------------------------------------------------ voices

  private tone(freq: number, dur: number, type: OscillatorType, gain: number, freqEnd = freq, delay = 0, attack = 0.004, dest?: AudioNode): void {
    const ctx = this.ctx!;
    const t = ctx.currentTime + delay;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (freqEnd !== freq) o.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(dest ?? this.sfx);
    o.start(t);
    o.stop(t + dur + 0.02);
  }

  /** FM pair: metallic bells/chimes. index = modulation depth in Hz at the attack. */
  private fm(carrier: number, ratio: number, index: number, dur: number, gain: number, delay = 0): void {
    const ctx = this.ctx!;
    const t = ctx.currentTime + delay;
    const car = ctx.createOscillator();
    const mod = ctx.createOscillator();
    const modGain = ctx.createGain();
    const g = ctx.createGain();
    car.frequency.value = carrier;
    mod.frequency.value = carrier * ratio;
    modGain.gain.setValueAtTime(index, t);
    modGain.gain.exponentialRampToValueAtTime(Math.max(1, index * 0.05), t + dur * 0.7);
    mod.connect(modGain).connect(car.frequency);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    car.connect(g).connect(this.sfx);
    car.start(t);
    mod.start(t);
    car.stop(t + dur + 0.02);
    mod.stop(t + dur + 0.02);
  }

  private noise(dur: number, gain: number, filter: BiquadFilterType, freq: number, freqEnd = freq, q = 1, delay = 0, dest?: AudioNode): void {
    const ctx = this.ctx!;
    const t = ctx.currentTime + delay;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const f = ctx.createBiquadFilter();
    f.type = filter;
    f.Q.value = q;
    f.frequency.setValueAtTime(freq, t);
    if (freqEnd !== freq) f.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f).connect(g).connect(dest ?? this.sfx);
    src.start(t, Math.random() * 0.5);
    src.stop(t + dur + 0.02);
  }

  private startDrone(): void {
    const ctx = this.ctx!;
    const g = ctx.createGain();
    g.gain.value = 0.0;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 220;
    for (const f of [55, 55.6, 82.4]) {
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.value = f;
      o.connect(lp);
      o.start();
    }
    const lfo = ctx.createOscillator();
    const lfoGain = ctx.createGain();
    lfo.frequency.value = 1.1;
    lfoGain.gain.value = 0.01;
    lfo.connect(lfoGain).connect(g.gain);
    lfo.start();
    lp.connect(g).connect(this.master);
    g.gain.setTargetAtTime(0.025, ctx.currentTime, 2);
    this.droneGain = g;
  }

  setIntensity(level: number): void {
    if (!this.ctx || !this.droneGain) return;
    this.droneGain.gain.setTargetAtTime(0.02 + level * 0.025, this.ctx.currentTime, 0.8);
  }

  // ------------------------------------------------------------------ combat SFX

  /** Sword whoosh: resonant band-passed noise sweeping down; heavier on finishers. */
  slash(stance: number, combo: number): void {
    if (!this.gate('slash', 35)) return;
    const base = [3200, 1900, 4200][stance] ?? 3200;
    const dur = [0.17, 0.3, 0.12][stance] ?? 0.17;
    const heavy = combo >= 2 || stance === 1;
    this.noise(dur, heavy ? 0.42 : 0.32, 'bandpass', base * (1.15 + combo * 0.1), base * 0.25, 2.2);
    this.noise(dur * 0.8, 0.12, 'highpass', 5000, 2500, 0.7);
    if (heavy) this.tone(140, dur, 'sine', 0.12, 60);
  }

  /** Flesh / chitin hit: wet thump + crunchy mid + click transient. */
  hit(): void {
    if (!this.gate('hit', 25)) return;
    this.tone(190, 0.11, 'sine', 0.3, 70);
    this.noise(0.09, 0.3, 'bandpass', 1100, 500, 2.5);
    this.noise(0.025, 0.25, 'highpass', 4500, 4500, 0.6);
  }

  /** Sekiro deflect CLANG: layered FM metal chime + crisp transient + body. */
  clang(): void {
    if (!this.gate('clang', 30)) return;
    const j = 0.97 + Math.random() * 0.06;
    this.fm(1320 * j, 1.414, 2600, 0.7, 0.16);
    this.fm(2480 * j, 2.76, 3400, 0.45, 0.09);
    this.fm(3950 * j, 1.19, 1800, 0.3, 0.05);
    // clean high ringing tail: two slightly detuned inharmonic partials that hang in the air
    this.tone(2637 * j, 1.3, 'sine', 0.045, 2630 * j, 0.01, 0.002);
    this.tone(3520 * j * 1.003, 1.0, 'sine', 0.03, 3515 * j, 0.01, 0.002);
    this.noise(0.03, 0.6, 'highpass', 6500, 6500, 0.7);
    this.noise(0.06, 0.25, 'bandpass', 3000, 1500, 3);
    this.tone(230, 0.14, 'triangle', 0.22, 110);
  }

  guard(): void {
    if (!this.gate('guard', 40)) return;
    this.fm(700, 1.5, 500, 0.14, 0.08);
    this.noise(0.08, 0.25, 'bandpass', 1300, 600, 1.4);
    this.tone(140, 0.1, 'sine', 0.18, 80);
  }

  /** Resisted hit: dull, damped metallic thud. */
  thud(): void {
    if (!this.gate('thud', 60)) return;
    this.tone(110, 0.18, 'sine', 0.35, 62);
    this.fm(330, 2.3, 120, 0.12, 0.05);
    this.noise(0.12, 0.2, 'lowpass', 420, 160);
  }

  effective(): void {
    if (!this.gate('eff', 90)) return;
    this.tone(880, 0.12, 'sine', 0.09, 1320);
    this.tone(1760, 0.16, 'triangle', 0.05, 1760, 0.04);
    this.hit();
  }

  /** Perilous red warning sting: dissonant stab + rising siren. */
  perilous(): void {
    if (!this.gate('peril', 200)) return;
    this.tone(988, 0.22, 'square', 0.07);
    this.tone(1047, 0.22, 'square', 0.06); // minor-second clash
    this.tone(1480, 0.28, 'sawtooth', 0.05, 2200, 0.08);
    this.tone(98, 0.45, 'sawtooth', 0.1, 82);
  }

  windup(): void {
    if (!this.gate('windup', 110)) return;
    this.tone(1500, 0.05, 'sine', 0.04, 1900);
  }

  /** Swarmer wind-up: a soft chitin click-rasp so mob swings are audible, never silent. */
  swarmWindup(): void {
    if (!this.gate('swindup', 140)) return;
    this.noise(0.05, 0.12, 'bandpass', 2600, 1800, 4);
    this.tone(1100, 0.04, 'triangle', 0.025, 1350);
  }

  /** Dash whoosh: fast airy sweep. */
  dash(): void {
    if (!this.gate('dash', 60)) return;
    this.noise(0.22, 0.3, 'bandpass', 3000, 400, 1.3);
    this.noise(0.12, 0.1, 'highpass', 7000, 3000, 0.6);
  }

  jump(): void {
    if (!this.gate('jump', 60)) return;
    this.tone(260, 0.14, 'sine', 0.12, 640);
  }

  slam(): void {
    if (!this.gate('slam', 80)) return;
    this.tone(85, 0.4, 'sine', 0.5, 32, 0, 0.004, this.shaper);
    this.noise(0.3, 0.35, 'lowpass', 1000, 120);
  }

  /** Mikiri counter: bass boom under a sharp clang. */
  mikiri(): void {
    if (!this.gate('mikiri', 80)) return;
    this.clang();
    this.tone(62, 0.7, 'sine', 0.7, 28, 0, 0.004, this.shaper);
    this.tone(124, 0.35, 'triangle', 0.2, 50);
    this.noise(0.45, 0.3, 'lowpass', 1500, 80);
  }

  /** Lysis Deathblow: sub hit + glassy shatter of random metallic pings. */
  deathblow(): void {
    if (!this.gate('deathblow', 100)) return;
    this.tone(70, 0.9, 'sine', 0.6, 26, 0, 0.004, this.shaper);
    this.noise(0.5, 0.5, 'highpass', 2500, 7000, 0.8);
    for (let k = 0; k < 7; k++) {
      this.fm(2000 + Math.random() * 4500, 1.5 + Math.random(), 900, 0.18 + Math.random() * 0.25, 0.035, 0.02 + k * 0.025);
    }
  }

  /** Cytokine Shockwave: inverted swell into a low concussive whoomp. */
  shockwave(): void {
    if (!this.gate('shock', 150)) return;
    this.noise(0.25, 0.25, 'bandpass', 400, 2400, 1.2);
    this.tone(150, 0.6, 'sine', 0.55, 38, 0.05, 0.004, this.shaper);
    this.noise(0.6, 0.35, 'lowpass', 2400, 120, 0.8, 0.05);
    this.fm(520, 1.5, 300, 0.5, 0.05, 0.05);
  }

  /** Phage Whirlwind: two rapid spinning whooshes. */
  whirl(): void {
    if (!this.gate('whirl', 150)) return;
    this.noise(0.24, 0.35, 'bandpass', 3800, 900, 2);
    this.noise(0.24, 0.35, 'bandpass', 4200, 1000, 2, 0.22);
    this.tone(180, 0.45, 'triangle', 0.08, 90);
  }

  /** Phage Severance charge: rising tri-harmonic shimmer during the slow-mo raise. */
  severanceCharge(): void {
    if (!this.gate('sevc', 300)) return;
    for (const [f, d] of [
      [440, 0],
      [660, 0.04],
      [880, 0.08],
    ] as const) {
      this.tone(f, 0.45, 'triangle', 0.06, f * 2, d, 0.08);
    }
    this.noise(0.4, 0.15, 'bandpass', 800, 6000, 3);
  }

  /** Phage Severance release: deep sub-bass drop + resonant triple-harmonic blade chime. */
  severance(): void {
    if (!this.gate('sev', 300)) return;
    this.tone(95, 1.6, 'sine', 0.85, 24, 0, 0.004, this.shaper);
    this.tone(47, 1.8, 'sine', 0.4, 22);
    this.noise(0.9, 0.45, 'lowpass', 3000, 60, 0.7);
    // triple-harmonic chime: cyan, amber, emerald voices
    this.fm(660, 2, 1400, 1.4, 0.12, 0.02);
    this.fm(990, 1.5, 1600, 1.3, 0.1, 0.09);
    this.fm(1320, 1.414, 1900, 1.2, 0.09, 0.16);
    this.noise(0.05, 0.5, 'highpass', 6000, 6000, 0.7);
  }

  enemyDie(): void {
    if (!this.gate('die', 45)) return;
    this.tone(520 + Math.random() * 180, 0.13, 'square', 0.045, 110);
    this.noise(0.14, 0.16, 'bandpass', 900, 260, 1);
  }

  hurt(): void {
    if (!this.gate('hurt', 120)) return;
    this.tone(170, 0.22, 'sawtooth', 0.16, 70);
    this.noise(0.15, 0.2, 'lowpass', 1200, 200);
  }

  bolt(): void {
    if (!this.gate('bolt', 70)) return;
    this.tone(720, 0.12, 'sine', 0.06, 320);
  }

  mutate(): void {
    if (!this.gate('mutate', 400)) return;
    this.tone(300, 0.5, 'sawtooth', 0.04, 900);
    this.tone(303, 0.5, 'sawtooth', 0.04, 880);
  }

  ready(): void {
    if (!this.gate('ready', 600)) return;
    [784, 988, 1175].forEach((f, i) => this.tone(f, 0.3, 'triangle', 0.05, f, i * 0.06));
  }

  /** Cytokine Flask: soft bubbling gulp, then a warm rising chime when the HP lands. */
  healDrink(): void {
    if (!this.gate('healDrink', 300)) return;
    this.noise(0.3, 0.12, 'bandpass', 500, 900, 3);
    this.tone(220, 0.25, 'sine', 0.04, 330);
  }
  healRestore(): void {
    if (!this.gate('healRestore', 300)) return;
    [523, 659, 784, 1047].forEach((f, i) => this.tone(f, 0.45, 'sine', 0.045, f * 1.01, i * 0.05));
  }
  healRecharged(): void {
    if (!this.gate('healRecharged', 500)) return;
    this.tone(1319, 0.25, 'triangle', 0.035, 1319);
  }
  healDenied(): void {
    if (!this.gate('healDenied', 250)) return;
    this.tone(180, 0.12, 'square', 0.03, 150);
  }

  /** Lightning Step crouch glint: tiny bright metallic ting. */
  glint(): void {
    if (!this.gate('glint', 150)) return;
    this.fm(3520, 2.01, 1400, 0.35, 0.05);
    this.tone(5274, 0.25, 'sine', 0.025, 5274, 0.02, 0.002);
  }

  /** Lightning Step blink: electric zip that snaps shut. */
  blink(): void {
    if (!this.gate('blink', 120)) return;
    this.noise(0.14, 0.35, 'bandpass', 900, 7000, 4);
    this.tone(1800, 0.12, 'sawtooth', 0.05, 220);
    this.noise(0.02, 0.4, 'highpass', 7000, 7000, 0.6, 0.12);
  }

  /** Spore-Kunai throw: thin whistling needle. */
  kunai(): void {
    if (!this.gate('kunai', 60)) return;
    this.tone(2400, 0.18, 'sine', 0.05, 1300);
    this.noise(0.1, 0.18, 'bandpass', 5200, 3000, 6);
  }

  /** Leaping Shockwave Slam take-off: rising heavy whoosh. */
  leap(): void {
    if (!this.gate('leap', 200)) return;
    this.noise(0.5, 0.35, 'bandpass', 300, 2200, 1.4);
    this.tone(70, 0.5, 'sawtooth', 0.08, 140);
  }

  /** Leaping Shockwave Slam landing: concussive sub boom + crushed stone. */
  quake(): void {
    if (!this.gate('quake', 200)) return;
    this.tone(55, 1.1, 'sine', 0.85, 22, 0, 0.004, this.shaper);
    this.tone(110, 0.5, 'triangle', 0.2, 45);
    this.noise(0.8, 0.5, 'lowpass', 1800, 70, 0.8);
    this.noise(0.12, 0.3, 'bandpass', 2400, 600, 1.5);
  }

  /** Chromatic AMR Shield shifting colour: prismatic tri-tone shimmer. */
  chroma(): void {
    if (!this.gate('chroma', 400)) return;
    [660, 830, 990].forEach((f, i) => this.fm(f, 2.5, 600, 0.6, 0.045, i * 0.07));
    this.noise(0.5, 0.12, 'bandpass', 2000, 8000, 5);
  }

  /** Iai charged: a held breath, then a bright blade-ring. */
  iaiReady(): void {
    if (!this.gate('iaiReady', 200)) return;
    this.fm(1760, 3.01, 900, 0.5, 0.05);
    this.tone(3520, 0.4, 'sine', 0.03, 3520, 0.03, 0.002);
  }

  /** Iai Flash: violent tearing whoosh with a delayed steel ring. */
  iai(): void {
    if (!this.gate('iai', 120)) return;
    this.noise(0.18, 0.55, 'bandpass', 6000, 700, 2.5);
    this.noise(0.05, 0.5, 'highpass', 8000, 8000, 0.7);
    this.fm(2200, 1.41, 2400, 0.6, 0.07, 0.06);
    this.tone(90, 0.3, 'sine', 0.3, 40, 0.02, 0.004, this.shaper);
  }

  /** Deflect chain: each consecutive perfect deflect rings a step higher. */
  chain(level: number): void {
    if (!this.gate('chain', 40)) return;
    const f = 880 * Math.pow(1.122, Math.min(8, level));
    this.tone(f, 0.25, 'triangle', 0.05, f, 0.03);
    this.tone(f * 1.5, 0.3, 'sine', 0.03, f * 1.5, 0.06);
  }

  /** Riposte connects: heavy chopped hit with a gold shimmer. */
  riposte(): void {
    if (!this.gate('riposte', 80)) return;
    this.tone(150, 0.25, 'sine', 0.45, 55, 0, 0.004, this.shaper);
    this.noise(0.12, 0.4, 'bandpass', 1800, 500, 2);
    this.fm(1480, 2.0, 1200, 0.4, 0.05, 0.02);
  }

  /** Thousand-Cut Lysis: one razor cut of the sequence (pitch climbs with the cut index). */
  ultCut(i: number): void {
    const p = 1 + i * 0.06;
    this.noise(0.1, 0.42, 'bandpass', 7000 * p, 1500 * p, 3);
    this.tone(2600 * p, 0.12, 'sine', 0.035, 1200 * p);
  }

  /** The sheathe: a single tiny "kin", silence, then everything detonates. */
  ultSheathe(): void {
    if (!this.gate('sheathe', 300)) return;
    this.fm(3135, 2.76, 1600, 1.6, 0.09);
    this.tone(6270, 1.2, 'sine', 0.03, 6270, 0.01, 0.002);
  }

  /** Hidden phase: reverse swell into a choir of detuned saws and a heartbeat. */
  resurrect(): void {
    if (!this.gate('resurrect', 1000)) return;
    this.noise(2.2, 0.35, 'bandpass', 120, 3200, 1.2);
    for (const [f, d] of [
      [110, 1.0],
      [138.6, 1.15],
      [164.8, 1.3],
      [220, 1.45],
    ] as const) {
      this.tone(f, 2.6, 'sawtooth', 0.06, f * 1.01, d, 0.6);
    }
    for (let k = 0; k < 3; k++) this.tone(55, 0.35, 'sine', 0.6, 30, 2.2 + k * 0.55, 0.004, this.shaper);
  }

  /** Counter stance: blade slides back into the scabbard (rising shing). */
  counterStance(): void {
    if (!this.gate('counter', 300)) return;
    this.noise(0.4, 0.25, 'bandpass', 1500, 6500, 6);
    this.fm(2637, 2.01, 500, 0.6, 0.04, 0.35);
  }

  /** Ground hazard telegraph: low warble. */
  hazardWarn(): void {
    if (!this.gate('hwarn', 250)) return;
    this.tone(220, 0.5, 'square', 0.035, 180);
    this.tone(233, 0.5, 'square', 0.03, 190);
  }

  /** Ground hazard erupts. */
  hazardBoom(): void {
    if (!this.gate('hboom', 70)) return;
    this.tone(75, 0.45, 'sine', 0.45, 30, 0, 0.004, this.shaper);
    this.noise(0.35, 0.35, 'lowpass', 2200, 150, 0.8);
  }

  /** Colossus grab connects: crunch + muffled impact. */
  grab(): void {
    if (!this.gate('grab', 200)) return;
    this.noise(0.25, 0.5, 'bandpass', 700, 200, 2);
    this.tone(60, 0.5, 'sine', 0.6, 25, 0.05, 0.004, this.shaper);
  }

  /** Heavy boss footfall. */
  bossStep(heavy = 1): void {
    if (!this.gate('bstep', 140)) return;
    this.tone(48, 0.28, 'sine', 0.35 * heavy, 30, 0, 0.004, this.shaper);
    this.noise(0.12, 0.12 * heavy, 'lowpass', 600, 120);
  }

  /** Player footfall / landing: soft grit. */
  step(land = false): void {
    if (!this.gate('step', 90)) return;
    this.noise(land ? 0.12 : 0.06, land ? 0.16 : 0.05, 'bandpass', land ? 900 : 1600, 500, 1.2);
    if (land) this.tone(110, 0.12, 'sine', 0.12, 60);
  }

  /** Distant lightning in the Citadel / Apotheosis skies. */
  thunder(): void {
    if (!this.gate('thunder', 2000)) return;
    this.noise(0.08, 0.25, 'highpass', 3000, 3000, 0.7);
    this.noise(1.6, 0.22, 'lowpass', 900, 60, 0.7, 0.05);
    this.tone(40, 1.4, 'sine', 0.2, 28, 0.1, 0.1);
  }

  bossRoar(): void {
    if (!this.gate('roar', 300)) return;
    for (const f of [62, 93, 124]) this.tone(f, 1.1, 'sawtooth', 0.09, f * 0.7, 0, 0.12);
    this.noise(1.0, 0.25, 'lowpass', 600, 150, 0.7);
  }

  banner(): void {
    if (!this.gate('banner', 300)) return;
    this.tone(392, 0.35, 'triangle', 0.08);
    this.tone(587, 0.45, 'triangle', 0.07, 587, 0.12);
  }

  victory(): void {
    if (!this.ctx || this.muted) return;
    [523, 659, 784, 1046].forEach((f, i) => this.tone(f, 0.6, 'triangle', 0.08, f, i * 0.14));
  }

  defeat(): void {
    if (!this.ctx || this.muted) return;
    [392, 330, 262, 196].forEach((f, i) => this.tone(f, 0.7, 'sawtooth', 0.05, f * 0.97, i * 0.2));
  }
}
