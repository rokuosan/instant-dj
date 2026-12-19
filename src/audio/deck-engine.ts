import type {
  CuePoint,
  DeckId,
  DeckState,
  EchoDivision,
  EqBand,
  FxId,
  LoadedTrack,
  LoopBeats,
  PitchRange,
  TrackMarkerPatch,
} from "../types/dj.ts";
import { DeckEffectsChain } from "./effects.ts";
import {
  clamp,
  computeBeatJumpPosition,
  computeBeatLoopBounds,
  computeEqGainDb,
  computeTapBpm,
  dbToLinearGain,
  doubleLoopBeats,
  halveLoopBeats,
  quantizeToBeat,
} from "./math.ts";

const LOOP_BEAT_OPTIONS: readonly LoopBeats[] = [0.25, 0.5, 1, 2, 4, 8, 16];
const WET_PRESETS: readonly number[] = [0.35, 0.65, 0.9];
const PITCH_RANGE_OPTIONS: readonly PitchRange[] = [8, 16, 50];
const HOT_CUE_COLORS: readonly string[] = ["#00e5ff", "#ffb800", "#ff2e88", "#2ce59b"];

export type MarkersChangeListener = (trackId: string, patch: TrackMarkerPatch) => void;

/**
 * Single DJ deck audio graph, precision transport clock, CDJ Cue & Hot Cues,
 * beatgrid/quantize, slip mode, vinyl brake, manual/auto loops, trim, EQ isolator, FX, and PFL tap.
 */
export class DeckEngine {
  public readonly id: DeckId;
  public readonly output: GainNode;
  public readonly pflOutput: GainNode;

  public onMarkersChange?: MarkersChangeListener;

  private readonly ctx: AudioContext;
  private readonly trimGain: GainNode;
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
  private cuePreviewing = false;
  private anchorPos = 0;
  private anchorCtxTime = 0;
  private pitchPercent = 0;
  private pitchRange: PitchRange = 16;
  private nudgeRateDelta = 0;
  private platterAngle = 0;
  private lastTickTime = 0;

  // Mutable track BPM & beatgrid for user calibration
  private baseBpm = 124;
  private beatOffset = 0;
  private tapTimestamps: number[] = [];

  // Vinyl brake state
  private braking = false;
  private brakeElapsed = 0;
  private readonly brakeDuration = 0.55;

  // Slip mode ghost playhead
  private slipActive = false;
  private slipAnchorPos = 0;
  private slipAnchorCtxTime = 0;

  // Quantize & PFL
  private quantize = false;
  private pfl = false;

  // Mixer channel controls
  private trimDb = 0;
  private volume = 0.88;
  private eq: Record<EqBand, number> = { low: 0, mid: 0, high: 0 };
  private eqKill: Record<EqBand, boolean> = { low: false, mid: false, high: false };
  private filter = 0;

  // Loops
  private loopActive = false;
  private loopBeats: LoopBeats = 4;
  private loopStart = 0;
  private loopEnd = 0;
  private manualLoopIn: number | null = null;

  // User-configurable Main Cue & 4 nullable Hot Cue slots
  private mainCueTime = 0;
  private cues: (CuePoint | null)[] = [null, null, null, null];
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

    this.trimGain = ctx.createGain();
    this.trimGain.gain.value = dbToLinearGain(this.trimDb);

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

    const postFxTap = ctx.createGain();
    this.pflOutput = postFxTap; // Pre-fader, pre-crossfader PFL headphone tap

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

    this.trimGain.connect(this.eqLow);
    this.eqLow.connect(this.eqMid);
    this.eqMid.connect(this.eqHigh);
    this.eqHigh.connect(this.effects.input);
    this.effects.output.connect(postFxTap);
    postFxTap.connect(this.channelGain);
    this.channelGain.connect(this.crossfaderGain);

    this.channelGain.connect(splitter);
    splitter.connect(this.analyserL, 0);
    splitter.connect(this.analyserR, 1);
  }

  public getLoadedTrack(): LoadedTrack | null {
    return this.loadedTrack;
  }

  public loadTrack(track: LoadedTrack): void {
    if (this.playing) {
      this.pause();
    }

    this.loadedTrack = track;
    this.baseBpm = track.metadata.bpm;
    this.beatOffset = track.metadata.beatOffset;
    this.tapTimestamps = [];
    this.anchorPos = track.mainCueTime ?? 0;
    this.anchorCtxTime = this.ctx.currentTime;
    this.slipAnchorPos = this.anchorPos;
    this.slipAnchorCtxTime = this.ctx.currentTime;
    this.pitchPercent = 0;
    this.nudgeRateDelta = 0;
    this.braking = false;
    this.brakeElapsed = 0;
    this.cuePreviewing = false;
    this.synced = false;
    this.loopActive = false;
    this.loopStart = 0;
    this.loopEnd = 0;
    this.manualLoopIn = null;
    this.platterAngle = 0;
    this.mainCueTime = track.mainCueTime ?? 0;
    this.cues = [
      track.defaultCues[0] ? { ...track.defaultCues[0] } : null,
      track.defaultCues[1] ? { ...track.defaultCues[1] } : null,
      track.defaultCues[2] ? { ...track.defaultCues[2] } : null,
      track.defaultCues[3] ? { ...track.defaultCues[3] } : null,
    ];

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

  public getSlipPosition(): number {
    if (!this.loadedTrack) {
      return 0;
    }
    const duration = this.loadedTrack.metadata.duration;
    if (duration <= 0 || !this.playing || !this.slipActive) {
      return this.getCurrentPosition();
    }
    const elapsed = Math.max(0, this.ctx.currentTime - this.slipAnchorCtxTime);
    const raw = this.slipAnchorPos + elapsed * (1 + this.pitchPercent / 100);
    return ((raw % duration) + duration) % duration;
  }

  public getBaseBpm(): number {
    return this.baseBpm;
  }

  public getEffectivePlaybackRate(): number {
    const baseRate = 1 + this.pitchPercent / 100;
    const rate = baseRate + this.nudgeRateDelta;
    if (this.braking) {
      const progress = clamp(this.brakeElapsed / this.brakeDuration, 0, 1);
      return Math.max(0.04, rate * Math.pow(1 - progress, 2.2));
    }
    return clamp(rate, 0.25, 2.0);
  }

  public getEffectiveBpm(): number {
    return this.baseBpm * (1 + this.pitchPercent / 100);
  }

  public play(): void {
    if (!this.loadedTrack) {
      return;
    }
    // Pressing PLAY while holding CUE latches playback seamlessly (CDJ Cue+Play)
    if (this.cuePreviewing) {
      this.cuePreviewing = false;
      return;
    }
    if (this.braking) {
      this.braking = false;
      this.brakeElapsed = 0;
      this.applyPlaybackRate();
      return;
    }
    if (this.playing) {
      return;
    }
    this.playing = true;
    this.anchorCtxTime = this.ctx.currentTime;
    this.slipAnchorPos = this.anchorPos;
    this.slipAnchorCtxTime = this.ctx.currentTime;
    this.startSourceAt(this.anchorPos);
  }

  public pause(): void {
    if (!this.playing) {
      return;
    }
    this.anchorPos = this.getCurrentPosition();
    this.slipAnchorPos = this.anchorPos;
    this.playing = false;
    this.cuePreviewing = false;
    this.braking = false;
    this.brakeElapsed = 0;
    this.stopSource();
  }

  public togglePlay(): void {
    if (this.playing && !this.cuePreviewing) {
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
    this.slipAnchorPos = clamped;
    this.slipAnchorCtxTime = this.ctx.currentTime;

    if (this.loopActive && (clamped < this.loopStart || clamped >= this.loopEnd)) {
      this.loopActive = false;
    }

    if (this.playing) {
      this.startSourceAt(clamped);
    }
  }

  /**
   * True Pioneer CDJ Main Cue press:
   * - Playing -> Pause & return to mainCueTime.
   * - Paused away from mainCueTime -> Set mainCueTime to current playhead!
   * - Paused at mainCueTime -> Start momentary preview playback until released.
   */
  public cuePress(): "returned" | "set" | "preview" {
    if (!this.loadedTrack) {
      return "returned";
    }
    if (this.playing) {
      this.pause();
      this.seek(this.mainCueTime);
      return "returned";
    }

    const pos = this.getCurrentPosition();
    if (Math.abs(pos - this.mainCueTime) > 0.04) {
      this.setMainCue(pos);
      return "set";
    }

    this.cuePreviewing = true;
    this.playing = true;
    this.anchorPos = this.mainCueTime;
    this.anchorCtxTime = this.ctx.currentTime;
    this.slipAnchorPos = this.mainCueTime;
    this.slipAnchorCtxTime = this.ctx.currentTime;
    this.startSourceAt(this.mainCueTime);
    return "preview";
  }

  /**
   * Release momentary CDJ Cue preview back to mainCueTime (unless latched by PLAY).
   */
  public cueRelease(): void {
    if (!this.cuePreviewing) {
      return;
    }
    this.cuePreviewing = false;
    this.pause();
    this.seek(this.mainCueTime);
  }

  /**
   * Explicitly set the deck's Main Cue position anytime (playhead or clicked waveform time).
   */
  public setMainCue(timeSeconds?: number): number {
    if (!this.loadedTrack) {
      return 0;
    }
    const raw = timeSeconds ?? this.getCurrentPosition();
    const target = this.maybeQuantize(raw);
    this.mainCueTime = target;
    this.emitMarkers({ mainCueTime: target });
    return target;
  }

  /**
   * Hot Cue pad press:
   * - Empty slot -> Immediately stores playhead into this Hot Cue!
   * - Set slot -> Jumps instantly and plays!
   */
  public triggerHotCue(index: 0 | 1 | 2 | 3): "set" | "jump" {
    if (!this.loadedTrack) {
      return "jump";
    }
    const cue = this.cues[index];
    if (!cue) {
      this.setHotCue(index);
      return "set";
    }
    this.seek(cue.time);
    if (!this.playing) {
      this.play();
    } else if (this.cuePreviewing) {
      this.cuePreviewing = false;
    }
    return "jump";
  }

  public setHotCue(index: 0 | 1 | 2 | 3, timeSeconds?: number): CuePoint | null {
    if (!this.loadedTrack) {
      return null;
    }
    const existing = this.cues[index];
    const target = this.maybeQuantize(timeSeconds ?? this.getCurrentPosition());
    const nextCue: CuePoint = {
      index,
      time: target,
      label: existing?.label ?? `CUE ${index + 1}`,
      color: existing?.color ?? HOT_CUE_COLORS[index] ?? "#00e5ff",
    };
    this.cues[index] = nextCue;
    this.emitMarkers({ cues: this.cues.map((c) => (c ? { ...c } : null)) });
    return nextCue;
  }

  public clearHotCue(index: 0 | 1 | 2 | 3): void {
    if (!this.loadedTrack || !this.cues[index]) {
      return;
    }
    this.cues[index] = null;
    this.emitMarkers({ cues: this.cues.map((c) => (c ? { ...c } : null)) });
  }

  public setPitchPercent(percent: number, fromSync = false): void {
    this.reanchorClock();
    this.pitchPercent = clamp(percent, -this.pitchRange, this.pitchRange);
    this.synced = fromSync;
    this.applyPlaybackRate();
    this.effects.setBpm(this.getEffectiveBpm());
  }

  public setPitchRange(range: PitchRange): void {
    this.pitchRange = range;
    if (Math.abs(this.pitchPercent) > range) {
      this.setPitchPercent(clamp(this.pitchPercent, -range, range), this.synced);
    }
  }

  public cyclePitchRange(): PitchRange {
    const idx = PITCH_RANGE_OPTIONS.indexOf(this.pitchRange);
    const next = PITCH_RANGE_OPTIONS[(idx + 1) % PITCH_RANGE_OPTIONS.length] ?? 16;
    this.setPitchRange(next);
    return next;
  }

  public getPitchRange(): PitchRange {
    return this.pitchRange;
  }

  public setBaseBpm(bpm: number): void {
    const clamped = Math.round(clamp(bpm, 60, 200) * 10) / 10;
    this.baseBpm = clamped;
    if (this.loadedTrack) {
      this.loadedTrack = {
        ...this.loadedTrack,
        metadata: { ...this.loadedTrack.metadata, bpm: clamped },
      };
      this.emitMarkers({ bpm: clamped });
    }
    this.effects.setBpm(this.getEffectiveBpm());
  }

  public multiplyBaseBpm(factor: 0.5 | 2): number {
    const next = clamp(this.baseBpm * factor, 60, 200);
    this.setBaseBpm(next);
    return this.baseBpm;
  }

  public tapBpm(): number | null {
    const now = performance.now();
    const last = this.tapTimestamps[this.tapTimestamps.length - 1];
    if (last !== undefined && now - last > 2000) {
      this.tapTimestamps = [];
    }
    this.tapTimestamps.push(now);
    if (this.tapTimestamps.length > 8) {
      this.tapTimestamps.shift();
    }
    const estimated = computeTapBpm(this.tapTimestamps);
    if (estimated !== null) {
      this.setBaseBpm(estimated);
    }
    return estimated;
  }

  public setBeatGridHere(): number {
    if (!this.loadedTrack) {
      return 0;
    }
    const pos = this.getCurrentPosition();
    this.beatOffset = pos;
    this.loadedTrack = {
      ...this.loadedTrack,
      metadata: { ...this.loadedTrack.metadata, beatOffset: pos },
    };
    this.emitMarkers({ beatOffset: pos });
    return pos;
  }

  public nudgeBeatGrid(deltaSeconds: number): number {
    if (!this.loadedTrack) {
      return 0;
    }
    const duration = this.loadedTrack.metadata.duration;
    const next = clamp(this.beatOffset + deltaSeconds, 0, Math.max(0, duration));
    this.beatOffset = next;
    this.loadedTrack = {
      ...this.loadedTrack,
      metadata: { ...this.loadedTrack.metadata, beatOffset: next },
    };
    this.emitMarkers({ beatOffset: next });
    return next;
  }

  public beatJump(beats: number): void {
    if (!this.loadedTrack) {
      return;
    }
    const pos = this.getCurrentPosition();
    const next = computeBeatJumpPosition(
      pos,
      beats,
      this.baseBpm,
      this.loadedTrack.metadata.duration,
    );
    this.seek(next);
  }

  public setQuantize(enabled: boolean): void {
    this.quantize = enabled;
  }

  public toggleQuantize(): boolean {
    this.quantize = !this.quantize;
    return this.quantize;
  }

  public toggleSlip(): boolean {
    this.slipActive = !this.slipActive;
    if (this.slipActive) {
      this.slipAnchorPos = this.getCurrentPosition();
      this.slipAnchorCtxTime = this.ctx.currentTime;
    }
    return this.slipActive;
  }

  public triggerBrake(): void {
    if (!this.playing || this.braking) {
      return;
    }
    this.reanchorClock();
    this.braking = true;
    this.brakeElapsed = 0;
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

  public setTrimDb(db: number): void {
    this.trimDb = clamp(db, -12, 12);
    this.trimGain.gain.setTargetAtTime(dbToLinearGain(this.trimDb), this.ctx.currentTime, 0.015);
  }

  public setVolume(v: number): void {
    this.volume = clamp(v, 0, 1);
    this.channelGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.015);
  }

  public setPfl(enabled: boolean): void {
    this.pfl = enabled;
  }

  public togglePfl(): boolean {
    this.pfl = !this.pfl;
    return this.pfl;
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

  public setLoopIn(): number {
    if (!this.loadedTrack) {
      return 0;
    }
    const target = this.maybeQuantize(this.getCurrentPosition());
    this.manualLoopIn = target;
    return target;
  }

  public setLoopOut(): boolean {
    if (!this.loadedTrack || this.manualLoopIn === null) {
      return false;
    }
    const duration = this.loadedTrack.metadata.duration;
    const out = this.maybeQuantize(this.getCurrentPosition());
    if (out <= this.manualLoopIn + 0.08) {
      return false;
    }
    this.loopStart = clamp(this.manualLoopIn, 0, duration);
    this.loopEnd = clamp(out, this.loopStart + 0.08, duration);
    this.loopActive = true;
    this.slipAnchorPos = this.getCurrentPosition();
    this.slipAnchorCtxTime = this.ctx.currentTime;
    this.anchorPos = clamp(this.getCurrentPosition(), this.loopStart, this.loopEnd - 0.005);
    this.anchorCtxTime = this.ctx.currentTime;
    if (this.playing) {
      this.startSourceAt(this.anchorPos);
    }
    return true;
  }

  public toggleLoop(): boolean {
    if (!this.loadedTrack) {
      return false;
    }
    if (this.loopActive) {
      const resumePos = this.slipActive ? this.getSlipPosition() : this.getCurrentPosition();
      this.loopActive = false;
      this.manualLoopIn = null;
      this.anchorPos = resumePos;
      this.anchorCtxTime = this.ctx.currentTime;
      this.slipAnchorPos = resumePos;
      this.slipAnchorCtxTime = this.ctx.currentTime;
      if (this.playing) {
        this.startSourceAt(resumePos);
      }
      return false;
    }

    const pos = this.getCurrentPosition();
    const bounds = computeBeatLoopBounds(
      pos,
      this.baseBpm,
      this.beatOffset,
      this.loopBeats,
      this.loadedTrack.metadata.duration,
    );
    this.loopStart = bounds.start;
    this.loopEnd = bounds.end;
    this.loopActive = true;
    this.manualLoopIn = bounds.start;
    this.slipAnchorPos = pos;
    this.slipAnchorCtxTime = this.ctx.currentTime;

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
        this.baseBpm,
        this.beatOffset,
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

  public halveLoop(): LoopBeats {
    const next = halveLoopBeats(this.loopBeats);
    this.setLoopBeats(next);
    return next;
  }

  public doubleLoop(): LoopBeats {
    const next = doubleLoopBeats(this.loopBeats);
    this.setLoopBeats(next);
    return next;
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

    if (this.playing && this.braking) {
      this.reanchorClock();
      this.brakeElapsed += dt;
      if (this.brakeElapsed >= this.brakeDuration) {
        this.braking = false;
        this.brakeElapsed = 0;
        this.pause();
      } else {
        this.applyPlaybackRate();
      }
    }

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
      baseBpm: this.baseBpm,
      effectiveBpm: this.getEffectiveBpm(),
      beatOffset: this.beatOffset,
      pitchPercent: this.pitchPercent,
      pitchRange: this.pitchRange,
      trimDb: this.trimDb,
      volume: this.volume,
      eq: { ...this.eq },
      eqKill: { ...this.eqKill },
      filter: this.filter,
      fx: this.effects.getState(),
      loopActive: this.loopActive,
      loopBeats: this.loopBeats,
      loopStart: this.loopStart,
      loopEnd: this.loopEnd,
      manualLoopIn: this.manualLoopIn,
      mainCueTime: this.mainCueTime,
      cues: this.cues.map((c) => (c ? { ...c } : null)),
      quantize: this.quantize,
      slipActive: this.slipActive,
      slipPosition: this.getSlipPosition(),
      braking: this.braking,
      pfl: this.pfl,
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

  private maybeQuantize(rawSeconds: number): number {
    if (!this.loadedTrack) {
      return 0;
    }
    const duration = this.loadedTrack.metadata.duration;
    if (!this.quantize) {
      return clamp(rawSeconds, 0, Math.max(0, duration - 0.01));
    }
    return quantizeToBeat(rawSeconds, this.baseBpm, this.beatOffset, duration);
  }

  private emitMarkers(patch: TrackMarkerPatch): void {
    if (!this.loadedTrack || !this.onMarkersChange) {
      return;
    }
    this.onMarkersChange(this.loadedTrack.metadata.id, patch);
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

    src.connect(this.trimGain);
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
