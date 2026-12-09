import type { SceneId } from '../themes';

/**
 * Synthesized sound, no files: one filtered-noise bed whose colour and level follow
 * the scene and how much is moving, plus short bursts for splashes and grains.
 * Nothing starts before the first click or tap.
 */
export class Sound {
  private ctx: AudioContext | null = null;
  private noise: AudioBuffer | null = null;
  private filter: BiquadFilterNode | null = null;
  private gain: GainNode | null = null;
  private master: GainNode | null = null;
  private scene: SceneId = 'sea';
  private lastBurst = 0;

  constructor(public enabled: boolean) {}

  start(): void {
    if (this.ctx || !this.enabled) {
      if (this.ctx?.state === 'suspended') void this.ctx.resume();
      return;
    }
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    const ctx = (this.ctx = new AC());
    const len = ctx.sampleRate * 2;
    this.noise = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    let b0 = 0;
    let b1 = 0;
    for (let i = 0; i < len; i++) {
      // gently pinked white noise
      const w = Math.random() * 2 - 1;
      b0 = 0.99765 * b0 + w * 0.099046;
      b1 = 0.963 * b1 + w * 0.2965;
      d[i] = (b0 + b1 + w * 0.1848) * 0.3;
    }
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    src.loop = true;
    this.filter = ctx.createBiquadFilter();
    this.gain = ctx.createGain();
    this.gain.gain.value = 0;
    this.master = ctx.createGain();
    this.master.gain.value = 0.9;
    src.connect(this.filter).connect(this.gain).connect(this.master).connect(ctx.destination);
    src.start();
    this.setScene(this.scene);
  }

  close(): void {
    void this.ctx?.close();
    this.ctx = null;
    this.filter = this.gain = this.master = null;
  }

  setScene(id: SceneId): void {
    this.scene = id;
    const f = this.filter;
    if (!f) return;
    f.type = id === 'desert' || id === 'shop' ? 'highpass' : id === 'town' ? 'bandpass' : 'lowpass';
    f.Q.value = id === 'town' ? 0.6 : 0.7;
  }

  setEnabled(on: boolean): void {
    this.enabled = on;
    if (on) this.start();
    if (this.master && this.ctx) this.master.gain.setTargetAtTime(on ? 0.9 : 0, this.ctx.currentTime, 0.05);
  }

  /** energy: how much is moving; splash: impacts since last frame; fluid: sand fluidization. */
  update(energy: number, splash: number, fluid: number): void {
    const ctx = this.ctx;
    if (!ctx || !this.enabled || !this.filter || !this.gain) return;
    const t = ctx.currentTime;
    const e = Math.min(1, energy / 20);
    let freq = 600;
    let level = 0;
    switch (this.scene) {
      case 'sea':
        freq = 350 + e * 1400;
        level = 0.012 + e * 0.09;
        break;
      case 'town':
        freq = 1700 + e * 600;
        level = 0.045 + e * 0.05;
        break;
      case 'desert':
        freq = 2600 - fluid * 900;
        level = 0.004 + fluid * 0.11;
        break;
      case 'shop':
        freq = 2200;
        level = Math.min(0.06, e * 0.05);
        break;
    }
    this.filter.frequency.setTargetAtTime(freq, t, 0.08);
    this.gain.gain.setTargetAtTime(level, t, 0.1);
    if (splash > 0.04 && t - this.lastBurst > 0.07 && this.scene !== 'shop') this.burst(Math.min(1, splash));
  }

  private burst(amount: number): void {
    const ctx = this.ctx!;
    this.lastBurst = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = this.scene === 'desert' ? 3500 + Math.random() * 2000 : 700 + Math.random() * 900;
    bp.Q.value = 0.9;
    const g = ctx.createGain();
    const t = ctx.currentTime;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.06 + amount * 0.22, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.18 + amount * 0.25);
    src.connect(bp).connect(g).connect(this.master!);
    src.start(t, Math.random() * 1.5, 0.5);
  }
}
