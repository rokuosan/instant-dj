import type {
  AutoTransitionState,
  CrossfaderCurve,
  DeckId,
  EngineSnapshot,
  LoadedTrack,
  MixerState,
  TransitionStyle,
} from "../types/dj.ts";
import { DeckEngine } from "./deck-engine.ts";
import { createReverbImpulseResponse } from "./effects.ts";
import {
  clamp,
  computeCrossfaderGains,
  computePhaseAlignedPosition,
  computeSyncPitchPercent,
} from "./math.ts";

const TRANSITION_STYLES: readonly TransitionStyle[] = ["blend", "filter", "echo", "bass-swap"];
const TRANSITION_BEATS: readonly (4 | 8 | 16)[] = [4, 8, 16];

export type EngineListener = (snapshot: EngineSnapshot) => void;

/**
 * Top-level DJ Console Engine owning AudioContext, both Decks, Master Limiter, Sync, and Auto-Transition.
 */
export class DJEngine {
  public readonly ctx: AudioContext;
  private readonly decks: Record<DeckId, DeckEngine>;
  private readonly masterGain: GainNode;
  private readonly masterAnalyserL: AnalyserNode;
  private readonly masterAnalyserR: AnalyserNode;
  private readonly masterSpectrumAnalyser: AnalyserNode;
  private readonly meterBufL: Float32Array<ArrayBuffer>;
  private readonly meterBufR: Float32Array<ArrayBuffer>;

  private crossfader = -1; // Start ready on Deck A!
  private curve: CrossfaderCurve = "smooth";
  private masterVolume = 0.9;
  private transitionStyle: TransitionStyle = "bass-swap";
  private transitionBeats: 4 | 8 | 16 = 8;
  private autoTransition: AutoTransitionState = { status: "idle" };
  private bassSwapped = false;
  private echoTailTriggered = false;

  private masterLevelL = 0;
  private masterLevelR = 0;
  private audioReady = false;
  private listeners = new Set<EngineListener>();

  constructor() {
    this.ctx = new AudioContext();
    const reverbIr = createReverbImpulseResponse(this.ctx, 2.4, 2.8);

    const initialGains = computeCrossfaderGains(this.crossfader, this.curve);
    const deckA = new DeckEngine("A", this.ctx, reverbIr, initialGains.gainA);
    const deckB = new DeckEngine("B", this.ctx, reverbIr, initialGains.gainB);
    this.decks = { A: deckA, B: deckB };

    // Master Sum -> Master Gain -> Peak Limiter -> Spectrum & Stereo Meters -> Speakers
    const masterSum = this.ctx.createGain();
    deckA.output.connect(masterSum);
    deckB.output.connect(masterSum);

    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = this.masterVolume;

    const limiter = this.ctx.createDynamicsCompressor();
    limiter.threshold.value = -3;
    limiter.knee.value = 6;
    limiter.ratio.value = 12;
    limiter.attack.value = 0.003;
    limiter.release.value = 0.15;

    this.masterSpectrumAnalyser = this.ctx.createAnalyser();
    this.masterSpectrumAnalyser.fftSize = 128;
    this.masterSpectrumAnalyser.smoothingTimeConstant = 0.75;

    const splitter = this.ctx.createChannelSplitter(2);
    this.masterAnalyserL = this.ctx.createAnalyser();
    this.masterAnalyserL.fftSize = 256;
    this.masterAnalyserR = this.ctx.createAnalyser();
    this.masterAnalyserR.fftSize = 256;
    this.meterBufL = new Float32Array(new ArrayBuffer(this.masterAnalyserL.fftSize * 4));
    this.meterBufR = new Float32Array(new ArrayBuffer(this.masterAnalyserR.fftSize * 4));

    masterSum.connect(this.masterGain);
    this.masterGain.connect(limiter);
    limiter.connect(this.masterSpectrumAnalyser);
    this.masterSpectrumAnalyser.connect(this.ctx.destination);

    limiter.connect(splitter);
    splitter.connect(this.masterAnalyserL, 0);
    splitter.connect(this.masterAnalyserR, 1);

    this.audioReady = this.ctx.state === "running";
  }

  public async ensureResumed(): Promise<void> {
    if (this.ctx.state === "suspended") {
      await this.ctx.resume();
    }
    this.audioReady = this.ctx.state === "running";
  }

  public getDeck(id: DeckId): DeckEngine {
    return this.decks[id];
  }

  public getOtherDeckId(id: DeckId): DeckId {
    return id === "A" ? "B" : "A";
  }

  public loadTrack(id: DeckId, track: LoadedTrack): void {
    this.decks[id].loadTrack(track);
    this.notify();
  }

  public setCrossfader(position: number, cancelAuto = true): void {
    if (cancelAuto && this.autoTransition.status === "running") {
      this.cancelAutoTransition(false);
    }
    this.crossfader = clamp(position, -1, 1);
    const gains = computeCrossfaderGains(this.crossfader, this.curve);
    this.decks.A.setCrossfaderGain(gains.gainA);
    this.decks.B.setCrossfaderGain(gains.gainB);
  }

  public adjustCrossfader(delta: number): void {
    this.setCrossfader(this.crossfader + delta, true);
  }

  public setCrossfaderCurve(curve: CrossfaderCurve): void {
    this.curve = curve;
    this.setCrossfader(this.crossfader, false);
  }

  public toggleCrossfaderCurve(): CrossfaderCurve {
    const next: CrossfaderCurve = this.curve === "smooth" ? "cut" : "smooth";
    this.setCrossfaderCurve(next);
    return next;
  }

  public setMasterVolume(volume: number): void {
    this.masterVolume = clamp(volume, 0, 1);
    this.masterGain.gain.setTargetAtTime(this.masterVolume, this.ctx.currentTime, 0.015);
  }

  public setTransitionStyle(style: TransitionStyle): void {
    this.transitionStyle = style;
  }

  public cycleTransitionStyle(): TransitionStyle {
    const idx = TRANSITION_STYLES.indexOf(this.transitionStyle);
    const next = TRANSITION_STYLES[(idx + 1) % TRANSITION_STYLES.length] ?? "blend";
    this.transitionStyle = next;
    return next;
  }

  public setTransitionBeats(beats: 4 | 8 | 16): void {
    this.transitionBeats = beats;
  }

  public cycleTransitionBeats(): 4 | 8 | 16 {
    const idx = TRANSITION_BEATS.indexOf(this.transitionBeats);
    const next = TRANSITION_BEATS[(idx + 1) % TRANSITION_BEATS.length] ?? 8;
    this.transitionBeats = next;
    return next;
  }

  /**
   * Sync `targetId`'s BPM (and phase if both decks are playing) to the opposite deck.
   */
  public syncDeck(targetId: DeckId): void {
    const otherId = this.getOtherDeckId(targetId);
    const targetDeck = this.decks[targetId];
    const otherDeck = this.decks[otherId];

    const targetBpm = otherDeck.getEffectiveBpm();
    const newPitch = computeSyncPitchPercent(targetDeck.getBaseBpm(), targetBpm);
    targetDeck.setPitchPercent(newPitch, true);

    const targetSnap = targetDeck.getSnapshot();
    const otherSnap = otherDeck.getSnapshot();
    if (targetSnap.playing && otherSnap.playing && otherSnap.track && targetSnap.track) {
      const otherBeatDur = 60 / otherSnap.effectiveBpm;
      const targetPhase = ((otherSnap.position - otherSnap.track.beatOffset) / otherBeatDur) % 1;
      const targetBeatDur = 60 / targetDeck.getEffectiveBpm();
      const alignedPos = computePhaseAlignedPosition(
        targetSnap.position,
        targetBeatDur,
        targetPhase,
        targetSnap.duration,
      );
      targetDeck.seek(alignedPos);
    }
  }

  /**
   * Panic / Drop Release: immediately centers both filters and unkills all EQ bands.
   */
  public dropRelease(): void {
    if (this.autoTransition.status === "running") {
      this.cancelAutoTransition(true);
    }
    for (const deck of [this.decks.A, this.decks.B]) {
      deck.setFilter(0);
      deck.unkillAllEq();
    }
  }

  /**
   * Start or cancel an automatic beat-synced transition from the active side to the opposite deck.
   */
  public startAutoTransition(): AutoTransitionState {
    if (this.autoTransition.status === "running") {
      this.cancelAutoTransition(true);
      return this.autoTransition;
    }

    const from: DeckId = this.crossfader <= 0 ? "A" : "B";
    const to: DeckId = this.getOtherDeckId(from);
    const targetCrossfader = to === "B" ? 1 : -1;

    const fromDeck = this.decks[from];
    const toDeck = this.decks[to];

    // Ensure outgoing deck is audible if neither is playing
    if (!fromDeck.getSnapshot().playing && !toDeck.getSnapshot().playing) {
      fromDeck.play();
    }

    // Sync incoming deck BPM to outgoing deck, align phase & start it cleanly
    const masterBpm = Math.max(60, fromDeck.getEffectiveBpm());
    const syncPitch = computeSyncPitchPercent(toDeck.getBaseBpm(), masterBpm);
    toDeck.setPitchPercent(syncPitch, true);

    const fromSnap = fromDeck.getSnapshot();
    const toSnap = toDeck.getSnapshot();
    if (!toSnap.playing) {
      toDeck.play();
    }
    if (fromSnap.playing && fromSnap.track && toSnap.track) {
      const fromBeatDur = 60 / masterBpm;
      const fromPhase = ((fromSnap.position - fromSnap.track.beatOffset) / fromBeatDur) % 1;
      const toBeatDur = 60 / toDeck.getEffectiveBpm();
      const aligned = computePhaseAlignedPosition(
        toDeck.getCurrentPosition(),
        toBeatDur,
        fromPhase,
        toSnap.duration,
      );
      toDeck.seek(aligned);
    }

    const durationSeconds = this.transitionBeats * (60 / masterBpm);
    this.bassSwapped = false;
    this.echoTailTriggered = false;

    // Initial style setup
    switch (this.transitionStyle) {
      case "blend":
        break;
      case "filter":
        toDeck.setFilter(-0.65);
        break;
      case "echo":
        fromDeck.setFxWet(0.68);
        fromDeck.setFxEnabled("echo", true);
        break;
      case "bass-swap":
        toDeck.setEqKill("low", true);
        break;
    }

    this.autoTransition = {
      status: "running",
      from,
      to,
      style: this.transitionStyle,
      durationSeconds,
      elapsedSeconds: 0,
      startCrossfader: this.crossfader,
      targetCrossfader,
    };

    return this.autoTransition;
  }

  public cancelAutoTransition(restoreEffects = true): void {
    if (this.autoTransition.status !== "running") {
      return;
    }
    const { from, to, style } = this.autoTransition;
    if (restoreEffects) {
      const fromDeck = this.decks[from];
      const toDeck = this.decks[to];
      switch (style) {
        case "blend":
          break;
        case "filter":
          fromDeck.setFilter(0);
          toDeck.setFilter(0);
          break;
        case "echo":
          fromDeck.setFxEnabled("echo", false);
          break;
        case "bass-swap":
          fromDeck.setEqKill("low", false);
          toDeck.setEqKill("low", false);
          break;
      }
    }
    this.autoTransition = { status: "idle" };
  }

  public tick(nowMs: number, dtSeconds: number): void {
    this.audioReady = this.ctx.state === "running";

    if (this.autoTransition.status === "running") {
      this.advanceAutoTransition(dtSeconds);
    }

    this.decks.A.tick(nowMs);
    this.decks.B.tick(nowMs);

    this.masterLevelL = this.readRms(this.masterAnalyserL, this.meterBufL, this.masterLevelL);
    this.masterLevelR = this.readRms(this.masterAnalyserR, this.meterBufR, this.masterLevelR);

    this.notify();
  }

  public getMasterSpectrum(target: Uint8Array<ArrayBuffer>): void {
    this.masterSpectrumAnalyser.getByteFrequencyData(target);
  }

  public getSpectrumBinCount(): number {
    return this.masterSpectrumAnalyser.frequencyBinCount;
  }

  public getSnapshot(): EngineSnapshot {
    const mixer: MixerState = {
      crossfader: this.crossfader,
      curve: this.curve,
      masterVolume: this.masterVolume,
      transitionStyle: this.transitionStyle,
      transitionBeats: this.transitionBeats,
      autoTransition: this.autoTransition,
      masterLevelL: this.masterLevelL,
      masterLevelR: this.masterLevelR,
    };

    return {
      decks: {
        A: this.decks.A.getSnapshot(),
        B: this.decks.B.getSnapshot(),
      },
      mixer,
      audioReady: this.audioReady,
    };
  }

  public subscribe(listener: EngineListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public dispose(): void {
    this.decks.A.dispose();
    this.decks.B.dispose();
    void this.ctx.close();
  }

  private advanceAutoTransition(dtSeconds: number): void {
    if (this.autoTransition.status !== "running") {
      return;
    }

    const nextElapsed = this.autoTransition.elapsedSeconds + dtSeconds;
    const progress = clamp(nextElapsed / Math.max(0.1, this.autoTransition.durationSeconds), 0, 1);
    const eased = progress * progress * (3 - 2 * progress); // Smoothstep S-curve

    const { from, to, style, startCrossfader, targetCrossfader } = this.autoTransition;
    const fromDeck = this.decks[from];
    const toDeck = this.decks[to];

    // Move crossfader
    const nextXf = startCrossfader + (targetCrossfader - startCrossfader) * eased;
    this.setCrossfader(nextXf, false);

    switch (style) {
      case "blend":
        break;
      case "filter":
        fromDeck.setFilter(eased * 0.74);
        toDeck.setFilter(-0.65 * (1 - eased));
        break;
      case "echo":
        if (progress >= 0.88 && !this.echoTailTriggered) {
          this.echoTailTriggered = true;
          fromDeck.pause();
        }
        break;
      case "bass-swap":
        if (progress >= 0.5 && !this.bassSwapped) {
          this.bassSwapped = true;
          fromDeck.setEqKill("low", true);
          toDeck.setEqKill("low", false);
        }
        break;
    }

    if (progress >= 1) {
      // Cleanly finalize & restore channel strips
      switch (style) {
        case "blend":
          break;
        case "filter":
          fromDeck.setFilter(0);
          toDeck.setFilter(0);
          break;
        case "echo":
          fromDeck.setFxEnabled("echo", false);
          break;
        case "bass-swap":
          fromDeck.setEqKill("low", false);
          toDeck.setEqKill("low", false);
          break;
      }
      this.autoTransition = { status: "idle" };
      return;
    }

    this.autoTransition = {
      ...this.autoTransition,
      elapsedSeconds: nextElapsed,
    };
  }

  private notify(): void {
    const snap = this.getSnapshot();
    for (const listener of this.listeners) {
      listener(snap);
    }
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
