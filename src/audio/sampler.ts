import type { SamplerPadId } from "../types/dj.ts";
import { clamp } from "./math.ts";

const SAMPLE_RATE = 44100;

async function renderAirhorn(): Promise<AudioBuffer> {
  const dur = 0.85;
  const ctx = new OfflineAudioContext(2, Math.round(SAMPLE_RATE * dur), SAMPLE_RATE);
  const freqs = [392, 493.88, 587.33, 783.99];
  const master = ctx.createGain();
  master.gain.setValueAtTime(0.001, 0);
  master.gain.linearRampToValueAtTime(0.85, 0.012);
  master.gain.setValueAtTime(0.75, 0.55);
  master.gain.exponentialRampToValueAtTime(0.001, dur);

  const filter = ctx.createBiquadFilter();
  filter.type = "lowpass";
  filter.frequency.value = 3400;
  filter.Q.value = 1.6;
  filter.connect(master);
  master.connect(ctx.destination);

  for (const base of freqs) {
    for (const detune of [-12, 0, 12]) {
      const osc = ctx.createOscillator();
      osc.type = "sawtooth";
      osc.frequency.setValueAtTime(base * 0.96, 0);
      osc.frequency.linearRampToValueAtTime(base, 0.04);
      osc.detune.value = detune;
      const g = ctx.createGain();
      g.gain.value = 0.1;
      osc.connect(g);
      g.connect(filter);
      osc.start(0);
      osc.stop(dur);
    }
  }
  return ctx.startRendering();
}

async function renderSiren(): Promise<AudioBuffer> {
  const dur = 1.2;
  const ctx = new OfflineAudioContext(2, Math.round(SAMPLE_RATE * dur), SAMPLE_RATE);
  const osc = ctx.createOscillator();
  osc.type = "triangle";
  osc.frequency.setValueAtTime(520, 0);

  const lfo = ctx.createOscillator();
  lfo.type = "sine";
  lfo.frequency.value = 5.5;
  const lfoGain = ctx.createGain();
  lfoGain.gain.value = 260;
  lfo.connect(lfoGain);
  lfoGain.connect(osc.frequency);

  const env = ctx.createGain();
  env.gain.setValueAtTime(0.001, 0);
  env.gain.linearRampToValueAtTime(0.55, 0.04);
  env.gain.setValueAtTime(0.45, 0.85);
  env.gain.exponentialRampToValueAtTime(0.001, dur);

  const delay = ctx.createDelay(0.5);
  delay.delayTime.value = 0.14;
  const fb = ctx.createGain();
  fb.gain.value = 0.42;

  osc.connect(env);
  env.connect(ctx.destination);
  env.connect(delay);
  delay.connect(fb);
  fb.connect(delay);
  delay.connect(ctx.destination);

  osc.start(0);
  lfo.start(0);
  osc.stop(dur);
  lfo.stop(dur);
  return ctx.startRendering();
}

async function renderImpact(): Promise<AudioBuffer> {
  const dur = 1.4;
  const ctx = new OfflineAudioContext(2, Math.round(SAMPLE_RATE * dur), SAMPLE_RATE);

  // Sub boom drop
  const osc = ctx.createOscillator();
  osc.type = "sine";
  osc.frequency.setValueAtTime(140, 0);
  osc.frequency.exponentialRampToValueAtTime(34, 0.45);
  const boomEnv = ctx.createGain();
  boomEnv.gain.setValueAtTime(0.95, 0);
  boomEnv.gain.exponentialRampToValueAtTime(0.001, dur);
  osc.connect(boomEnv);
  boomEnv.connect(ctx.destination);
  osc.start(0);
  osc.stop(dur);

  // White noise crash burst
  const noiseBuf = ctx.createBuffer(2, Math.round(SAMPLE_RATE * dur), SAMPLE_RATE);
  for (let ch = 0; ch < 2; ch++) {
    const data = noiseBuf.getChannelData(ch);
    let seed = ch === 0 ? 1111 : 9999;
    for (let i = 0; i < data.length; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      data[i] = (seed / 0xffffffff) * 2 - 1;
    }
  }
  const noise = ctx.createBufferSource();
  noise.buffer = noiseBuf;
  const lp = ctx.createBiquadFilter();
  lp.type = "lowpass";
  lp.frequency.setValueAtTime(4800, 0);
  lp.frequency.exponentialRampToValueAtTime(220, dur);
  const noiseEnv = ctx.createGain();
  noiseEnv.gain.setValueAtTime(0.55, 0);
  noiseEnv.gain.exponentialRampToValueAtTime(0.001, dur);
  noise.connect(lp);
  lp.connect(noiseEnv);
  noiseEnv.connect(ctx.destination);
  noise.start(0);

  return ctx.startRendering();
}

async function renderRiser(): Promise<AudioBuffer> {
  const dur = 1.8;
  const ctx = new OfflineAudioContext(2, Math.round(SAMPLE_RATE * dur), SAMPLE_RATE);

  const noiseBuf = ctx.createBuffer(2, Math.round(SAMPLE_RATE * dur), SAMPLE_RATE);
  for (let ch = 0; ch < 2; ch++) {
    const data = noiseBuf.getChannelData(ch);
    let seed = ch === 0 ? 31415 : 27182;
    for (let i = 0; i < data.length; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      data[i] = (seed / 0xffffffff) * 2 - 1;
    }
  }

  const noise = ctx.createBufferSource();
  noise.buffer = noiseBuf;
  const bp = ctx.createBiquadFilter();
  bp.type = "bandpass";
  bp.Q.value = 3.8;
  bp.frequency.setValueAtTime(220, 0);
  bp.frequency.exponentialRampToValueAtTime(6400, dur - 0.05);

  const env = ctx.createGain();
  env.gain.setValueAtTime(0.001, 0);
  env.gain.exponentialRampToValueAtTime(0.65, dur - 0.08);
  env.gain.linearRampToValueAtTime(0.001, dur);

  noise.connect(bp);
  bp.connect(env);
  env.connect(ctx.destination);
  noise.start(0);

  return ctx.startRendering();
}

/**
 * Polyphonic 4-pad DJ FX Sampler with built-in offline-synthesized club one-shots.
 */
export class SamplerEngine {
  public readonly output: GainNode;
  private readonly ctx: AudioContext;
  private readonly buffers = new Map<SamplerPadId, AudioBuffer>();
  private volume = 0.72;
  private ready = false;

  constructor(ctx: AudioContext) {
    this.ctx = ctx;
    this.output = ctx.createGain();
    this.output.gain.value = this.volume;
  }

  public async init(): Promise<void> {
    if (this.ready) {
      return;
    }
    const [airhorn, siren, impact, riser] = await Promise.all([
      renderAirhorn(),
      renderSiren(),
      renderImpact(),
      renderRiser(),
    ]);
    this.buffers.set("airhorn", airhorn);
    this.buffers.set("siren", siren);
    this.buffers.set("impact", impact);
    this.buffers.set("riser", riser);
    this.ready = true;
  }

  public setVolume(volume: number): void {
    this.volume = clamp(volume, 0, 1);
    this.output.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.015);
  }

  public getVolume(): number {
    return this.volume;
  }

  public trigger(pad: SamplerPadId): boolean {
    const buffer = this.buffers.get(pad);
    if (!buffer) {
      return false;
    }
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(this.output);
    src.start(0);
    return true;
  }
}
