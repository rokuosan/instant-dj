import type { EchoDivision, FxId, FxState } from "../types/dj.ts";
import { clamp, computeBiPolarFilter, computeEchoDelaySeconds } from "./math.ts";

/**
 * Generate a stereo club hall reverb impulse response buffer.
 */
export function createReverbImpulseResponse(
  ctx: BaseAudioContext,
  durationSeconds = 2.4,
  decay = 2.8,
): AudioBuffer {
  const length = Math.max(1, Math.floor(ctx.sampleRate * durationSeconds));
  const buffer = ctx.createBuffer(2, length, ctx.sampleRate);

  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    let seed = ch === 0 ? 104729 : 224737;
    for (let i = 0; i < length; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const white = (seed / 0xffffffff) * 2 - 1;
      const env = Math.pow(1 - i / length, decay);
      data[i] = white * env;
    }
  }
  return buffer;
}

function createBitcrushCurve(): Float32Array<ArrayBuffer> {
  const samples = 2048;
  const curve = new Float32Array(new ArrayBuffer(samples * 4));
  const levels = 7; // Crisp quantized grit without harsh DC offset
  for (let i = 0; i < samples; i++) {
    const x = (i * 2) / (samples - 1) - 1;
    const driven = Math.tanh(x * 2.2);
    const quantized = Math.round(driven * levels) / levels;
    curve[i] = quantized * 0.88;
  }
  return curve;
}

/**
 * Per-deck Web Audio DSP effects chain:
 * Bi-polar Color Filter (LPF/HPF) -> Bitcrush/Drive -> Flanger -> Send Echo & Hall Reverb.
 */
export class DeckEffectsChain {
  public readonly input: GainNode;
  public readonly output: GainNode;

  private readonly ctx: AudioContext;
  private readonly lpf: BiquadFilterNode;
  private readonly hpf: BiquadFilterNode;

  private readonly crushDryGain: GainNode;
  private readonly crushWetGain: GainNode;

  private readonly flangerDryGain: GainNode;
  private readonly flangerWetGain: GainNode;
  private readonly flangerLfo: OscillatorNode;

  private readonly echoSendGain: GainNode;
  private readonly echoDelay: DelayNode;
  private readonly echoReturnGain: GainNode;

  private readonly reverbSendGain: GainNode;
  private readonly reverbReturnGain: GainNode;

  private enabled: Record<FxId, boolean> = {
    echo: false,
    reverb: false,
    flanger: false,
    crush: false,
  };
  private wet = 0.65;
  private echoDivision: EchoDivision = 0.5;
  private currentBpm = 124;

  constructor(ctx: AudioContext, sharedReverbIr: AudioBuffer) {
    this.ctx = ctx;
    this.input = ctx.createGain();
    this.output = ctx.createGain();

    // 1. Cascaded Bi-Polar Filter (LPF -> HPF)
    this.lpf = ctx.createBiquadFilter();
    this.lpf.type = "lowpass";
    this.lpf.frequency.value = 20000;
    this.lpf.Q.value = 0.7;

    this.hpf = ctx.createBiquadFilter();
    this.hpf.type = "highpass";
    this.hpf.frequency.value = 18;
    this.hpf.Q.value = 0.7;

    const postFilter = ctx.createGain();
    this.input.connect(this.lpf);
    this.lpf.connect(this.hpf);
    this.hpf.connect(postFilter);

    // 2. Bitcrush / Overdrive insert (parallel crossfade)
    this.crushDryGain = ctx.createGain();
    this.crushDryGain.gain.value = 1;
    this.crushWetGain = ctx.createGain();
    this.crushWetGain.gain.value = 0;

    const crushShaper = ctx.createWaveShaper();
    crushShaper.curve = createBitcrushCurve();
    crushShaper.oversample = "2x";

    const crushTone = ctx.createBiquadFilter();
    crushTone.type = "lowpass";
    crushTone.frequency.value = 5800;

    const postCrush = ctx.createGain();
    postFilter.connect(this.crushDryGain);
    this.crushDryGain.connect(postCrush);

    postFilter.connect(crushShaper);
    crushShaper.connect(crushTone);
    crushTone.connect(this.crushWetGain);
    this.crushWetGain.connect(postCrush);

    // 3. Flanger insert (modulated short delay + feedback)
    this.flangerDryGain = ctx.createGain();
    this.flangerDryGain.gain.value = 1;
    this.flangerWetGain = ctx.createGain();
    this.flangerWetGain.gain.value = 0;

    const flangerDelay = ctx.createDelay(0.05);
    flangerDelay.delayTime.value = 0.0035;

    const flangerFeedback = ctx.createGain();
    flangerFeedback.gain.value = 0.52;

    this.flangerLfo = ctx.createOscillator();
    this.flangerLfo.type = "sine";
    this.flangerLfo.frequency.value = 0.28;

    const flangerLfoGain = ctx.createGain();
    flangerLfoGain.gain.value = 0.0024;
    this.flangerLfo.connect(flangerLfoGain);
    flangerLfoGain.connect(flangerDelay.delayTime);
    this.flangerLfo.start();

    const postMod = ctx.createGain();
    postCrush.connect(this.flangerDryGain);
    this.flangerDryGain.connect(postMod);

    postCrush.connect(flangerDelay);
    flangerDelay.connect(flangerFeedback);
    flangerFeedback.connect(flangerDelay);
    flangerDelay.connect(this.flangerWetGain);
    this.flangerWetGain.connect(postMod);

    // Dry passthrough to output
    postMod.connect(this.output);

    // 4. Send-based Tempo-Synced Dub Echo (tails ring out naturally when turned off)
    this.echoSendGain = ctx.createGain();
    this.echoSendGain.gain.value = 0;

    this.echoDelay = ctx.createDelay(2.0);
    this.echoDelay.delayTime.value = computeEchoDelaySeconds(this.currentBpm, this.echoDivision);

    const echoFeedback = ctx.createGain();
    echoFeedback.gain.value = 0.5;

    const echoFeedbackHpf = ctx.createBiquadFilter();
    echoFeedbackHpf.type = "highpass";
    echoFeedbackHpf.frequency.value = 320;

    this.echoReturnGain = ctx.createGain();
    this.echoReturnGain.gain.value = 0.9;

    postMod.connect(this.echoSendGain);
    this.echoSendGain.connect(this.echoDelay);
    this.echoDelay.connect(echoFeedback);
    echoFeedback.connect(echoFeedbackHpf);
    echoFeedbackHpf.connect(this.echoDelay);
    this.echoDelay.connect(this.echoReturnGain);
    this.echoReturnGain.connect(this.output);

    // 5. Send-based Club Hall Reverb (tails ring out naturally when turned off)
    this.reverbSendGain = ctx.createGain();
    this.reverbSendGain.gain.value = 0;

    const convolver = ctx.createConvolver();
    convolver.buffer = sharedReverbIr;

    const reverbHpf = ctx.createBiquadFilter();
    reverbHpf.type = "highpass";
    reverbHpf.frequency.value = 190;

    this.reverbReturnGain = ctx.createGain();
    this.reverbReturnGain.gain.value = 0.85;

    postMod.connect(this.reverbSendGain);
    this.reverbSendGain.connect(convolver);
    convolver.connect(reverbHpf);
    reverbHpf.connect(this.reverbReturnGain);
    this.reverbReturnGain.connect(this.output);
  }

  public setFilter(value: number): void {
    const params = computeBiPolarFilter(value);
    const now = this.ctx.currentTime;
    this.lpf.frequency.setTargetAtTime(params.lpfFreq, now, 0.015);
    this.lpf.Q.setTargetAtTime(params.lpfQ, now, 0.015);
    this.hpf.frequency.setTargetAtTime(params.hpfFreq, now, 0.015);
    this.hpf.Q.setTargetAtTime(params.hpfQ, now, 0.015);
  }

  public setFxEnabled(fx: FxId, active: boolean): void {
    this.enabled[fx] = active;
    this.applyFxGains();
  }

  public setWet(wet: number): void {
    this.wet = clamp(wet, 0, 1);
    this.applyFxGains();
  }

  public setBpm(effectiveBpm: number): void {
    this.currentBpm = Math.max(40, effectiveBpm);
    const delaySeconds = computeEchoDelaySeconds(this.currentBpm, this.echoDivision);
    this.echoDelay.delayTime.setTargetAtTime(delaySeconds, this.ctx.currentTime, 0.03);
  }

  public setEchoDivision(division: EchoDivision): void {
    this.echoDivision = division;
    const delaySeconds = computeEchoDelaySeconds(this.currentBpm, this.echoDivision);
    this.echoDelay.delayTime.setTargetAtTime(delaySeconds, this.ctx.currentTime, 0.025);
  }

  public getState(): FxState {
    return {
      enabled: { ...this.enabled },
      wet: this.wet,
      echoDivision: this.echoDivision,
    };
  }

  public dispose(): void {
    try {
      this.flangerLfo.stop();
    } catch {
      // Ignore if already stopped
    }
  }

  private applyFxGains(): void {
    const now = this.ctx.currentTime;
    const tc = 0.018;

    // Bitcrush dry/wet crossfade
    const crushWet = this.enabled.crush ? this.wet * 0.85 : 0;
    this.crushWetGain.gain.setTargetAtTime(crushWet, now, tc);
    this.crushDryGain.gain.setTargetAtTime(1 - crushWet * 0.72, now, tc);

    // Flanger dry/wet crossfade
    const flangerWet = this.enabled.flanger ? this.wet * 0.78 : 0;
    this.flangerWetGain.gain.setTargetAtTime(flangerWet, now, tc);
    this.flangerDryGain.gain.setTargetAtTime(1 - flangerWet * 0.38, now, tc);

    // Echo & Reverb sends
    this.echoSendGain.gain.setTargetAtTime(this.enabled.echo ? this.wet * 0.76 : 0, now, tc);
    this.reverbSendGain.gain.setTargetAtTime(this.enabled.reverb ? this.wet * 0.72 : 0, now, tc);
  }
}
