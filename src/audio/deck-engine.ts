import type {
  CuePoint,
  DeckId,
  DeckState,
  EchoDivision,
  EqBand,
  FxId,
  LoadedTrack,
  LoopBeats,
} from "../types/dj.ts";
import { DeckEffectsChain } from "./effects.ts";
import { clamp, computeBeatLoopBounds, computeEqGainDb } from "./math.ts";

const LOOP_BEAT_OPTIONS: readonly LoopBeats[] = [0.5, 1, 2, 4, 8];
const WET_PRESETS: readonly number[] = [0.35, 0.65, 0.9];

/**
 * Single DJ deck audio graph, transport clock, beat-looping, EQ isolator, and FX chain.
 */
export class DeckEngine {
  public readonly id: DeckId;
  public readonly output: GainNode;

  private readonly ctx: AudioContext;
  private readonly eqLow: BiquadFilterNode;
  private readonly eqMid: BiquadFilterNode;
  private readonly eqHigh: BiquadFilterNode;
  private readonly effects: DeckEffectsChain;
  private readonly channelGain: GainNode;
  private readonly crossfaderGain: GainNode;
  private readonly analyserL: AnalyserNode;
  private readonly analyserR: AnalyserNode;
  private readonly meterBufL: Float32Array<ArrayBuffer>;
  private readonly meterBufR: Float32Array<ArrayBuffer>;

  private loadedTrack: LoadedTrack | null = null;
  private source: AudioBufferSourceNode | null = null;

  // Precision anchor-based clock so rate adjustments never cause playhead jumps
  private playing = false;
  private anchorPos = 0;
  private anchorCtxTime = 0;
  private pitchPercent = 0;
  private nudgeRateDelta = 0;
  private platterAngle = 0;
  private lastTickTime = 0;

  private volume = 0.88;
  private eq: Record<EqBand, number> = { low: 0, mid: 0, high: 0 };
  private eqKill: Record<EqBand, boolean> = { low: false, mid: false, high: false };
  private filter = 0;

  private loopActive = false;
  private loopBeats: LoopBeats = 4;
  private loopStart = 0;
  private loopEnd = 0;

  private cues: CuePoint[] = [];
  private synced = false;
  private levelL = 0;
  private levelR = 0;

  constructor(
    id: DeckId,
    ctx: AudioContext,
    sharedReverbIr: AudioBuffer,
    initialCrossfaderGain: number,
  ) {
    this.id = id;
    this.ctx = ctx;

    this.eqLow = ctx.createBiquadFilter();
    this.eqLow.type = "lowshelf";
    this.eqLow.frequency.value = 250;

    this.eqMid = ctx.createBiquadFilter();
    this.eqMid.type = "peaking";
    this.eqMid.frequency.value = 1100;
    this.eqMid.Q.value = 0.85;

    this.eqHigh = ctx.createBiquadFilter();
    this.eqHigh.type = "highshelf";
    this.eqHigh.frequency.value = 3800;

    this.effects = new DeckEffectsChain(ctx, sharedReverbIr);

    this.channelGain = ctx.createGain();
    this.channelGain.gain.value = this.volume;

    this.crossfaderGain = ctx.createGain();
    this.crossfaderGain.gain.value = initialCrossfaderGain;

    this.output = this.crossfaderGain;

    // Metering on post-FX, post-fader channel output
    const splitter = ctx.createChannelSplitter(2);
    this.analyserL = ctx.createAnalyser();
    this.analyserL.fftSize = 256;
    this.analyserR = ctx.createAnalyser();
    this.analyserR.fftSize = 256;
    this.meterBufL = new Float32Array(new ArrayBuffer(this.analyserL.fftSize * 4));
    this.meterBufR = new Float32Array(new ArrayBuffer(this.analyserR.fftSize * 4));

    this.eqLow.connect(this.eqMid);
    this.eqMid.connect(this.eqHigh);
    this.eqHigh.connect(this.effects.input);
    this.effects.output.connect(this.channelGain);
    this.channelGain.connect(this.crossfaderGain);

    this.channelGain.connect(splitter);
    splitter.connect(this.analyserL, 0);
    splitter.connect(this.analyserR, 1);
  }

  public getLoadedTrack(): LoadedTrack | null {
    return this.loadedTrack;
  }

  public loadTrack(track: LoadedTrack): void {
    const wasPlaying = this.playing;
    if (wasPlaying) {
      this.pause();
    }

    this.loadedTrack = track;
    this.anchorPos = 0;
    this.anchorCtxTime = this.ctx.currentTime;
    this.pitchPercent = 0;
    this.nudgeRateDelta = 0;
    this.synced = false;
    this.loopActive = false;
    this.loopStart = 0;
    this.loopEnd = 0;
    this.platterAngle = 0;
    this.cues = track.defaultCues.map((c) => ({ ...c }));

    this.effects.setBpm(this.getEffectiveBpm());
  }

  public getCurrentPosition(): number {
    if (!this.loadedTrack) {
      return 0;
    }
    const duration = this.loadedTrack.metadata.duration;
    if (duration <= 0) {
      return 0;
    }

    if (!this.playing) {
      return this.wrapPosition(this.anchorPos, duration);
    }

    const elapsed = Math.max(0, this.ctx.currentTime - this.anchorCtxTime);
    const rawPos = this.anchorPos + elapsed * this.getEffectivePlaybackRate();
    return this.wrapPosition(rawPos, duration);
  }

  public getBaseBpm(): number {
    return this.loadedTrack?.metadata.bpm ?? 124;
  }

  public getEffectivePlaybackRate(): number {
    const baseRate = 1 + this.pitchPercent / 100;
    return clamp(baseRate + this.nudgeRateDelta, 0.25, 2.0);
  }

  public getEffectiveBpm(): number {
    return this.getBaseBpm() * (1 + this.pitchPercent / 100);
  }

  public play(): void {
    if (!this.loadedTrack || this.playing) {
      return;
    }
    this.playing = true;
    this.anchorCtxTime = this.ctx.currentTime;
    this.startSourceAt(this.anchorPos);
  }

  public pause(): void {
    if (!this.playing) {
      return;
    }
    this.anchorPos = this.getCurrentPosition();
    this.playing = false;
    this.stopSource();
  }

  public togglePlay(): void {
    if (this.playing) {
      this.pause();
    } else {
      this.play();
    }
  }

  public seek(seconds: number): void {
    if (!this.loadedTrack) {
      return;
    }
    const duration = this.loadedTrack.metadata.duration;
    const clamped = clamp(seconds, 0, Math.max(0, duration - 0.01));
    this.anchorPos = clamped;
    this.anchorCtxTime = this.ctx.currentTime;

    if (this.loopActive && (clamped < this.loopStart || clamped >= this.loopEnd)) {
      this.loopActive = false;
    }

    if (this.playing) {
      this.startSourceAt(clamped);
    }
  }

  /**
   * Standard DJ Cue behavior:
   * - If playing, jump back to Cue 1 and pause cleanly (ready to drop).
   * - If paused away from Cue 1, jump to Cue 1.
   * - If already paused at Cue 1, start playing from Cue 1.
   */
  public triggerCue(): void {
    const cueTime = this.cues[0]?.time ?? 0;
    if (this.playing) {
      this.pause();
      this.seek(cueTime);
      return;
    }
    const pos = this.getCurrentPosition();
    if (Math.abs(pos - cueTime) <= 0.06) {
      this.play();
    } else {
      this.seek(cueTime);
    }
  }

  /**
   * Jump immediately to Hot Cue `index` (`0..3`) and play if paused.
   */
  public triggerHotCue(index: 0 | 1 | 2 | 3): void {
    const cue = this.cues[index];
    if (!cue || !this.loadedTrack) {
      return;
    }
    this.seek(cue.time);
    if (!this.playing) {
      this.play();
    }
  }

  public setHotCue(index: 0 | 1 | 2 | 3): void {
    if (!this.loadedTrack) {
      return;
    }
    const existing = this.cues[index];
    if (!existing) {
      return;
    }
    const pos = this.getCurrentPosition();
    this.cues[index] = {
      ...existing,
      time: pos,
    };
  }

  public setPitchPercent(percent: number, fromSync = false): void {
    this.reanchorClock();
    this.pitchPercent = clamp(percent, -12, 12);
    this.synced = fromSync;
    this.applyPlaybackRate();
    this.effects.setBpm(this.getEffectiveBpm());
  }

  public setNudgeRateDelta(delta: number): void {
    this.reanchorClock();
    this.nudgeRateDelta = clamp(delta, -0.45, 0.45);
    this.applyPlaybackRate();
  }

  public nudgeSeconds(deltaSeconds: number): void {
    if (!this.loadedTrack) {
      return;
    }
    const current = this.getCurrentPosition();
    this.seek(current + deltaSeconds);
  }

  public setVolume(v: number): void {
    this.volume = clamp(v, 0, 1);
    this.channelGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.015);
  }

  public setEq(band: EqBand, value: number): void {
    this.eq[band] = clamp(value, -1, 1);
    this.applyEqBand(band);
  }

  public setEqKill(band: EqBand, killed: boolean): void {
    this.eqKill[band] = killed;
    this.applyEqBand(band);
  }

  public toggleEqKill(band: EqBand): boolean {
    const next = !this.eqKill[band];
    this.setEqKill(band, next);
    return next;
  }

  public unkillAllEq(): void {
    this.setEqKill("low", false);
    this.setEqKill("mid", false);
    this.setEqKill("high", false);
  }

  public setFilter(value: number): void {
    this.filter = clamp(value, -1, 1);
    this.effects.setFilter(this.filter);
  }

  public adjustFilter(delta: number): void {
    this.setFilter(this.filter + delta);
  }

  public toggleFx(fx: FxId): boolean {
    const current = this.effects.getState().enabled[fx];
    const next = !current;
    this.effects.setFxEnabled(fx, next);
    return next;
  }

  public setFxEnabled(fx: FxId, enabled: boolean): void {
    this.effects.setFxEnabled(fx, enabled);
  }

  public setFxWet(wet: number): void {
    this.effects.setWet(wet);
  }

  public cycleFxWet(): number {
    const current = this.effects.getState().wet;
    let nextIdx = 0;
    for (let i = 0; i < WET_PRESETS.length; i++) {
      const preset = WET_PRESETS[i] ?? 0.65;
      if (current < preset - 0.05) {
        nextIdx = i;
        break;
      }
      if (i === WET_PRESETS.length - 1) {
        nextIdx = 0;
      }
    }
    const nextWet = WET_PRESETS[nextIdx] ?? 0.65;
    this.setFxWet(nextWet);
    return nextWet;
  }

  public setEchoDivision(division: EchoDivision): void {
    this.effects.setEchoDivision(division);
  }

  public toggleLoop(): boolean {
    if (!this.loadedTrack) {
      return false;
    }
    if (this.loopActive) {
      this.loopActive = false;
      this.reanchorClock();
      if (this.playing) {
        this.startSourceAt(this.anchorPos);
      }
      return false;
    }

    const pos = this.getCurrentPosition();
    const bounds = computeBeatLoopBounds(
      pos,
      this.getBaseBpm(),
      this.loadedTrack.metadata.beatOffset,
      this.loopBeats,
      this.loadedTrack.metadata.duration,
    );
    this.loopStart = bounds.start;
    this.loopEnd = bounds.end;
    this.loopActive = true;

    const targetPos = pos >= bounds.start && pos < bounds.end ? pos : bounds.start;
    this.anchorPos = targetPos;
    this.anchorCtxTime = this.ctx.currentTime;
    if (this.playing) {
      this.startSourceAt(targetPos);
    }
    return true;
  }

  public setLoopBeats(beats: LoopBeats): void {
    this.loopBeats = beats;
    if (this.loopActive && this.loadedTrack) {
      const pos = this.getCurrentPosition();
      const bounds = computeBeatLoopBounds(
        this.loopStart,
        this.getBaseBpm(),
        this.loadedTrack.metadata.beatOffset,
        beats,
        this.loadedTrack.metadata.duration,
      );
      this.loopStart = bounds.start;
      this.loopEnd = bounds.end;
      const wrapped = this.wrapPosition(pos, this.loadedTrack.metadata.duration);
      this.anchorPos = wrapped;
      this.anchorCtxTime = this.ctx.currentTime;
      if (this.playing) {
        this.startSourceAt(wrapped);
      }
    }
  }

  public cycleLoopBeats(): LoopBeats {
    const idx = LOOP_BEAT_OPTIONS.indexOf(this.loopBeats);
    const next = LOOP_BEAT_OPTIONS[(idx + 1) % LOOP_BEAT_OPTIONS.length] ?? 4;
    this.setLoopBeats(next);
    return next;
  }

  public setCrossfaderGain(gain: number): void {
    this.crossfaderGain.gain.setTargetAtTime(clamp(gain, 0, 1), this.ctx.currentTime, 0.012);
  }

  public tick(nowMs: number): void {
    const dt = this.lastTickTime > 0 ? Math.min(0.1, (nowMs - this.lastTickTime) / 1000) : 0;
    this.lastTickTime = nowMs;

    if (this.playing) {
      // Vinyl 33.3 RPM angular velocity * effective playback rate
      const radiansPerSec = (33.333 / 60) * Math.PI * 2 * this.getEffectivePlaybackRate();
      this.platterAngle = (this.platterAngle + radiansPerSec * dt) % (Math.PI * 2);
    }

    this.levelL = this.readRms(this.analyserL, this.meterBufL, this.levelL);
    this.levelR = this.readRms(this.analyserR, this.meterBufR, this.levelR);
  }

  public getSnapshot(): DeckState {
    return {
      id: this.id,
      playing: this.playing,
      position: this.getCurrentPosition(),
      duration: this.loadedTrack?.metadata.duration ?? 0,
      baseBpm: this.getBaseBpm(),
      effectiveBpm: this.getEffectiveBpm(),
      pitchPercent: this.pitchPercent,
      volume: this.volume,
      eq: { ...this.eq },
      eqKill: { ...this.eqKill },
      filter: this.filter,
      fx: this.effects.getState(),
      loopActive: this.loopActive,
      loopBeats: this.loopBeats,
      loopStart: this.loopStart,
      loopEnd: this.loopEnd,
      cues: this.cues.map((c) => ({ ...c })),
      synced: this.synced,
      levelL: this.levelL,
      levelR: this.levelR,
      platterAngle: this.platterAngle,
      track: this.loadedTrack ? { ...this.loadedTrack.metadata } : null,
    };
  }

  public dispose(): void {
    this.stopSource();
    this.effects.dispose();
  }

  private applyEqBand(band: EqBand): void {
    const db = computeEqGainDb(this.eq[band], this.eqKill[band]);
    const now = this.ctx.currentTime;
    switch (band) {
      case "low":
        this.eqLow.gain.setTargetAtTime(db, now, 0.015);
        break;
      case "mid":
        this.eqMid.gain.setTargetAtTime(db, now, 0.015);
        break;
      case "high":
        this.eqHigh.gain.setTargetAtTime(db, now, 0.015);
        break;
    }
  }

  private reanchorClock(): void {
    if (this.playing) {
      this.anchorPos = this.getCurrentPosition();
      this.anchorCtxTime = this.ctx.currentTime;
    }
  }

  private applyPlaybackRate(): void {
    if (this.source) {
      this.source.playbackRate.setTargetAtTime(
        this.getEffectivePlaybackRate(),
        this.ctx.currentTime,
        0.01,
      );
    }
  }

  private wrapPosition(rawPos: number, duration: number): number {
    if (this.loopActive && this.loopEnd > this.loopStart) {
      const span = this.loopEnd - this.loopStart;
      if (rawPos >= this.loopStart) {
        return this.loopStart + ((rawPos - this.loopStart) % span);
      }
      return this.loopStart;
    }
    return ((rawPos % duration) + duration) % duration;
  }

  private startSourceAt(offsetSeconds: number): void {
    if (!this.loadedTrack) {
      return;
    }
    this.stopSource();

    const buffer = this.loadedTrack.buffer;
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.playbackRate.value = this.getEffectivePlaybackRate();
    src.loop = true;

    if (this.loopActive && this.loopEnd > this.loopStart) {
      src.loopStart = this.loopStart;
      src.loopEnd = this.loopEnd;
    } else {
      src.loopStart = 0;
      src.loopEnd = buffer.duration;
    }

    src.connect(this.eqLow);
    const safeOffset = clamp(offsetSeconds, 0, Math.max(0, buffer.duration - 0.005));
    src.start(0, safeOffset);
    this.source = src;
  }

  private stopSource(): void {
    if (!this.source) {
      return;
    }
    try {
      this.source.stop();
      this.source.disconnect();
    } catch {
      // Ignore already stopped source
    }
    this.source = null;
  }

  private readRms(analyser: AnalyserNode, buf: Float32Array<ArrayBuffer>, prev: number): number {
    analyser.getFloatTimeDomainData(buf);
    let sum = 0;
    for (let i = 0; i < buf.length; i++) {
      const s = buf[i] ?? 0;
      sum += s * s;
    }
    const rms = Math.sqrt(sum / Math.max(1, buf.length));
    const scaled = clamp(rms * 2.2, 0, 1);
    return scaled > prev ? scaled : prev * 0.86 + scaled * 0.14;
  }
}
