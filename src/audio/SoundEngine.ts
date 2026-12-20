/**
 * Zero-asset procedural Web Audio synthesizer tuned for Western Fantasy archery,
 * wind leap, iron hookshot, wyvern fireballs, and Ancient Dragon storm thunder.
 */
export class SoundEngine {
  private ctx: AudioContext | null = null;
  private muted = false;
  private volume = 0.7;
  private masterGain: GainNode | null = null;
  private lastWindSound = 0;

  private getEffectiveGain(): number {
    return this.muted ? 0 : this.volume * 0.5;
  }

  public unlock(): void {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.getEffectiveGain();
      this.masterGain.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.getEffectiveGain(), this.ctx.currentTime, 0.02);
    }
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public setVolume(vol: number): void {
    this.volume = Math.max(0, Math.min(1, vol));
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.getEffectiveGain(), this.ctx.currentTime, 0.02);
    }
  }

  public getVolume(): number {
    return this.volume;
  }

  private ready(): { ctx: AudioContext; out: GainNode } | null {
    if (this.muted || !this.ctx || !this.masterGain || this.ctx.state !== 'running') {
      return null;
    }
    return { ctx: this.ctx, out: this.masterGain };
  }

  /** Subtle wooden bow creak & string stretch when beginning draw */
  public playBowDraw(): void {
    const audio = this.ready();
    if (!audio) return;
    const { ctx, out } = audio;
    const t = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(140, t);
    osc.frequency.linearRampToValueAtTime(215, t + 0.14);

    gain.gain.setValueAtTime(0.06, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.16);

    osc.connect(gain);
    gain.connect(out);
    osc.start(t);
    osc.stop(t + 0.17);
  }

  /** Crisp bowstring twang + arrow wind whoosh (Quick Arrow) */
  public playARShot(): void {
    const audio = this.ready();
    if (!audio) return;
    const { ctx, out } = audio;
    const t = ctx.currentTime;

    // Plucked taut bowstring twang
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(260 + Math.random() * 30, t);
    osc.frequency.exponentialRampToValueAtTime(105, t + 0.13);
    gain.gain.setValueAtTime(0.24, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.15);
    osc.connect(gain);
    gain.connect(out);
    osc.start(t);
    osc.stop(t + 0.16);

    // Quick arrow fletching whoosh
    this.playNoiseWhoosh(ctx, out, t, 0.1, 1800, 620, 0.14);
  }

  /** Heavy full-draw piercing arrow crack + resonant longbow snap */
  public playRailShot(): void {
    const audio = this.ready();
    if (!audio) return;
    const { ctx, out } = audio;
    const t = ctx.currentTime;

    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const gain = ctx.createGain();
    osc1.type = 'triangle';
    osc1.frequency.setValueAtTime(340, t);
    osc1.frequency.exponentialRampToValueAtTime(88, t + 0.26);

    osc2.type = 'sine';
    osc2.frequency.setValueAtTime(150, t);
    osc2.frequency.exponentialRampToValueAtTime(52, t + 0.28);

    gain.gain.setValueAtTime(0.36, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.3);
    osc1.connect(gain);
    osc2.connect(gain);
    gain.connect(out);
    osc1.start(t);
    osc2.start(t);
    osc1.stop(t + 0.31);
    osc2.stop(t + 0.31);

    this.playNoiseWhoosh(ctx, out, t, 0.24, 2800, 700, 0.24);
  }

  /** Fire arrow release: bowstring twang + flame swoosh */
  public playRocketShot(): void {
    const audio = this.ready();
    if (!audio) return;
    const { ctx, out } = audio;
    const t = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(220, t);
    osc.frequency.exponentialRampToValueAtTime(82, t + 0.18);
    gain.gain.setValueAtTime(0.24, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.2);
    osc.connect(gain);
    gain.connect(out);
    osc.start(t);
    osc.stop(t + 0.21);

    this.playNoiseWhoosh(ctx, out, t, 0.26, 900, 260, 0.28);
  }

  /** Gunpowder fire-arrow explosion */
  public playExplosion(): void {
    const audio = this.ready();
    if (!audio) return;
    const { ctx, out } = audio;
    const t = ctx.currentTime;

    this.playNoiseWhoosh(ctx, out, t, 0.52, 720, 65, 0.48);

    const sub = ctx.createOscillator();
    const gain = ctx.createGain();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(115, t);
    sub.frequency.exponentialRampToValueAtTime(32, t + 0.38);
    gain.gain.setValueAtTime(0.4, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.42);
    sub.connect(gain);
    gain.connect(out);
    sub.start(t);
    sub.stop(t + 0.44);
  }

  public playHit(critical: boolean): void {
    const audio = this.ready();
    if (!audio) return;
    const { ctx, out } = audio;
    const t = ctx.currentTime;

    if (critical) {
      // Resonant weak-point armor/crystal shatter chime
      const freqs = [1046, 1568];
      freqs.forEach((f, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(f, t + idx * 0.03);
        osc.frequency.exponentialRampToValueAtTime(f * 1.12, t + idx * 0.03 + 0.11);
        gain.gain.setValueAtTime(0.26, t + idx * 0.03);
        gain.gain.exponentialRampToValueAtTime(0.001, t + idx * 0.03 + 0.14);
        osc.connect(gain);
        gain.connect(out);
        osc.start(t + idx * 0.03);
        osc.stop(t + idx * 0.03 + 0.15);
      });
    } else {
      // Crisp wooden arrow thud on scale/stone
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(320, t);
      osc.frequency.exponentialRampToValueAtTime(115, t + 0.055);
      gain.gain.setValueAtTime(0.18, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.06);
      osc.connect(gain);
      gain.connect(out);
      osc.start(t);
      osc.stop(t + 0.065);
    }
  }

  /** Iron Hookshot clink + rope zip */
  public playGrapple(): void {
    const audio = this.ready();
    if (!audio) return;
    const { ctx, out } = audio;
    const t = ctx.currentTime;

    const clink = ctx.createOscillator();
    const cGain = ctx.createGain();
    clink.type = 'triangle';
    clink.frequency.setValueAtTime(1180, t);
    clink.frequency.exponentialRampToValueAtTime(640, t + 0.07);
    cGain.gain.setValueAtTime(0.2, t);
    cGain.gain.exponentialRampToValueAtTime(0.001, t + 0.08);
    clink.connect(cGain);
    cGain.connect(out);
    clink.start(t);
    clink.stop(t + 0.09);

    this.playNoiseWhoosh(ctx, out, t + 0.03, 0.24, 1500, 480, 0.2);
  }

  /** Wind Leap gust of air */
  public playJetpackPulse(): void {
    const audio = this.ready();
    if (!audio) return;
    const now = performance.now();
    if (now - this.lastWindSound < 120) return;
    this.lastWindSound = now;

    const { ctx, out } = audio;
    this.playNoiseWhoosh(ctx, out, ctx.currentTime, 0.14, 780, 320, 0.1);
  }

  /** Ancient Dragon deep roar + gale wind + storm thunderclap */
  public playBossAlert(): void {
    const audio = this.ready();
    if (!audio) return;
    const { ctx, out } = audio;
    const t = ctx.currentTime;

    // Deep resonant Ancient Dragon roar
    const roar1 = ctx.createOscillator();
    const roar2 = ctx.createOscillator();
    const roarGain = ctx.createGain();
    roar1.type = 'sawtooth';
    roar2.type = 'triangle';
    roar1.frequency.setValueAtTime(112, t);
    roar1.frequency.exponentialRampToValueAtTime(46, t + 1.55);
    roar2.frequency.setValueAtTime(168, t);
    roar2.frequency.exponentialRampToValueAtTime(62, t + 1.45);

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(520, t);
    filter.frequency.exponentialRampToValueAtTime(160, t + 1.5);

    roarGain.gain.setValueAtTime(0.02, t);
    roarGain.gain.linearRampToValueAtTime(0.36, t + 0.2);
    roarGain.gain.exponentialRampToValueAtTime(0.001, t + 1.65);

    roar1.connect(filter);
    roar2.connect(filter);
    filter.connect(roarGain);
    roarGain.connect(out);
    roar1.start(t);
    roar2.start(t);
    roar1.stop(t + 1.7);
    roar2.stop(t + 1.7);

    // Storm gale wind & thunder rumble
    this.playNoiseWhoosh(ctx, out, t + 0.1, 1.3, 950, 140, 0.34);
  }

  public playLightningStrike(): void {
    const audio = this.ready();
    if (!audio) return;
    const { ctx, out } = audio;
    const t = ctx.currentTime;

    this.playNoiseWhoosh(ctx, out, t, 0.65, 2200, 95, 0.44);
  }

  public playPlayerHit(): void {
    const audio = this.ready();
    if (!audio) return;
    const { ctx, out } = audio;
    const t = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(165, t);
    osc.frequency.exponentialRampToValueAtTime(58, t + 0.16);
    gain.gain.setValueAtTime(0.28, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.18);
    osc.connect(gain);
    gain.connect(out);
    osc.start(t);
    osc.stop(t + 0.19);
  }

  public playLevelUp(): void {
    const audio = this.ready();
    if (!audio) return;
    const { ctx, out } = audio;
    const t = ctx.currentTime;
    const notes = [440, 554.37, 659.25, 880];
    notes.forEach((freq, i) => {
      const start = t + i * 0.09;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, start);
      gain.gain.setValueAtTime(0.2, start);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.32);
      osc.connect(gain);
      gain.connect(out);
      osc.start(start);
      osc.stop(start + 0.34);
    });
  }

  private playNoiseWhoosh(
    ctx: AudioContext,
    out: GainNode,
    startTime: number,
    duration: number,
    startFreq: number,
    endFreq: number,
    peakGain: number
  ): void {
    const sampleCount = Math.max(128, Math.floor(ctx.sampleRate * duration));
    const buffer = ctx.createBuffer(1, sampleCount, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < sampleCount; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / sampleCount, 1.35);
    }

    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(startFreq, startTime);
    filter.frequency.exponentialRampToValueAtTime(Math.max(40, endFreq), startTime + duration);
    filter.Q.value = 0.85;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(peakGain, startTime);
    gain.gain.exponentialRampToValueAtTime(0.001, startTime + duration);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(out);
    src.start(startTime);
  }
}
