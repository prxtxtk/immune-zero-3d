/**
 * Procedural Web Audio SFX. Zero audio files: everything is oscillators + filtered noise.
 * `init()` must be called from a user gesture (browser autoplay policy).
 */
export class AudioSynth {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private sfx!: GainNode;
  private noiseBuf!: AudioBuffer;
  private readonly lastPlay = new Map<string, number>();
  private droneGain: GainNode | null = null;
  muted = false;

  init(): void {
    if (this.ctx) {
      void this.ctx.resume();
      return;
    }
    const ctx = new AudioContext();
    this.ctx = ctx;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.ratio.value = 6;
    this.master = ctx.createGain();
    this.master.gain.value = 0.55;
    this.sfx = ctx.createGain();
    this.sfx.connect(comp);
    comp.connect(this.master);
    this.master.connect(ctx.destination);

    const len = ctx.sampleRate;
    this.noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = this.noiseBuf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    this.startDrone();
  }

  setMuted(m: boolean): void {
    this.muted = m;
    if (this.ctx) this.master.gain.setTargetAtTime(m ? 0 : 0.55, this.ctx.currentTime, 0.05);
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

  private tone(
    freq: number,
    dur: number,
    type: OscillatorType,
    gain: number,
    freqEnd = freq,
    delay = 0,
    attack = 0.004,
  ): void {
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
    o.connect(g).connect(this.sfx);
    o.start(t);
    o.stop(t + dur + 0.02);
  }

  private noise(
    dur: number,
    gain: number,
    filter: BiquadFilterType,
    freq: number,
    freqEnd = freq,
    q = 1,
    delay = 0,
  ): void {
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
    g.gain.exponentialRampToValueAtTime(gain, t + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f).connect(g).connect(this.sfx);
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
    // slow "heartbeat" LFO on the drone volume
    const lfo = ctx.createOscillator();
    const lfoGain = ctx.createGain();
    lfo.frequency.value = 1.1;
    lfoGain.gain.value = 0.012;
    lfo.connect(lfoGain).connect(g.gain);
    lfo.start();
    lp.connect(g).connect(this.master);
    g.gain.setTargetAtTime(0.03, ctx.currentTime, 2);
    this.droneGain = g;
  }

  setIntensity(level: number): void {
    if (!this.ctx || !this.droneGain) return;
    this.droneGain.gain.setTargetAtTime(0.025 + level * 0.03, this.ctx.currentTime, 0.8);
  }

  // ---------------------------------------------------------------- SFX

  slash(stance: number, combo: number): void {
    if (!this.gate('slash', 40)) return;
    const base = [2600, 1500, 3400][stance] ?? 2600;
    const dur = [0.16, 0.28, 0.11][stance] ?? 0.16;
    this.noise(dur, 0.32, 'bandpass', base * (1 + combo * 0.12), base * 0.35, 1.6);
    this.tone(base * 0.18, dur * 0.8, 'triangle', 0.05, base * 0.08);
  }

  /** Perfect deflect: sharp metallic CLANG. */
  clang(): void {
    if (!this.gate('clang', 30)) return;
    const partials = [1873, 2794, 3911, 5230, 6420];
    partials.forEach((f, i) => this.tone(f * (0.98 + Math.random() * 0.04), 0.42 - i * 0.05, i % 2 ? 'square' : 'triangle', 0.09 - i * 0.012));
    this.noise(0.07, 0.5, 'highpass', 3200, 3200, 0.8);
    this.tone(190, 0.12, 'sine', 0.25, 90);
  }

  guard(): void {
    if (!this.gate('guard', 40)) return;
    this.tone(620, 0.09, 'triangle', 0.12, 380);
    this.noise(0.08, 0.22, 'bandpass', 1200, 600, 1.2);
  }

  /** Resisted hit: dull metallic thud. */
  thud(): void {
    if (!this.gate('thud', 60)) return;
    this.tone(120, 0.16, 'sine', 0.3, 70);
    this.tone(410, 0.1, 'square', 0.04, 300);
    this.noise(0.1, 0.18, 'lowpass', 500, 200);
  }

  hit(): void {
    if (!this.gate('hit', 25)) return;
    this.tone(240, 0.09, 'sine', 0.22, 95);
    this.noise(0.06, 0.2, 'bandpass', 1500, 700, 1.5);
  }

  effective(): void {
    if (!this.gate('eff', 90)) return;
    this.tone(880, 0.12, 'sine', 0.09, 1320);
    this.tone(1760, 0.16, 'triangle', 0.05, 1760, 0.04);
  }

  /** Perilous attack warning chime. */
  perilous(): void {
    if (!this.gate('peril', 200)) return;
    this.tone(1046, 0.16, 'square', 0.07);
    this.tone(1568, 0.22, 'square', 0.07, 1568, 0.09);
    this.tone(130, 0.4, 'sawtooth', 0.08, 110);
  }

  windup(): void {
    if (!this.gate('windup', 120)) return;
    this.tone(1400, 0.05, 'sine', 0.035, 1800);
  }

  dash(): void {
    if (!this.gate('dash', 60)) return;
    this.noise(0.2, 0.25, 'bandpass', 2400, 500, 1.1);
  }

  jump(): void {
    if (!this.gate('jump', 60)) return;
    this.tone(280, 0.14, 'sine', 0.12, 620);
  }

  slam(): void {
    if (!this.gate('slam', 80)) return;
    this.tone(90, 0.35, 'sine', 0.4, 35);
    this.noise(0.3, 0.35, 'lowpass', 900, 120);
  }

  mikiri(): void {
    if (!this.gate('mikiri', 80)) return;
    this.clang();
    this.tone(70, 0.5, 'sawtooth', 0.15, 40);
    this.noise(0.4, 0.3, 'bandpass', 5000, 800, 0.9);
  }

  deathblow(): void {
    if (!this.gate('deathblow', 100)) return;
    this.tone(70, 0.8, 'sine', 0.5, 28);
    this.noise(0.7, 0.45, 'lowpass', 3000, 90);
    this.tone(2400, 0.5, 'triangle', 0.06, 600, 0.05);
  }

  enemyDie(): void {
    if (!this.gate('die', 45)) return;
    this.tone(560 + Math.random() * 160, 0.13, 'square', 0.05, 110);
    this.noise(0.12, 0.14, 'bandpass', 900, 300, 1);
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
    this.tone(300, 0.5, 'sawtooth', 0.05, 900);
    this.tone(303, 0.5, 'sawtooth', 0.05, 880);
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
    if (!this.ctx) return;
    [523, 659, 784, 1046].forEach((f, i) => this.tone(f, 0.6, 'triangle', 0.08, f, i * 0.14));
  }

  defeat(): void {
    if (!this.ctx) return;
    [392, 330, 262, 196].forEach((f, i) => this.tone(f, 0.7, 'sawtooth', 0.05, f * 0.97, i * 0.2));
  }
}
