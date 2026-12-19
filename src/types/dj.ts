export type DeckId = "A" | "B";

export type FxId = "echo" | "reverb" | "flanger" | "crush";

export type EqBand = "low" | "mid" | "high";

export type CrossfaderCurve = "smooth" | "cut";

export type TransitionStyle = "blend" | "filter" | "echo" | "bass-swap";

export type LoopBeats = 0.25 | 0.5 | 1 | 2 | 4 | 8 | 16;

export type PitchRange = 8 | 16 | 50;

export type SamplerPadId = "airhorn" | "siren" | "impact" | "riser";

export type EchoDivision = 0.25 | 0.5 | 0.75 | 1;

export interface CuePoint {
  readonly index: 0 | 1 | 2 | 3;
  readonly time: number;
  readonly label: string;
  readonly color: string;
}

export interface TrackMarkerPatch {
  readonly bpm?: number;
  readonly duration?: number;
  readonly beatOffset?: number;
  readonly mainCueTime?: number;
  readonly cues?: readonly (CuePoint | null)[];
}

export interface WaveformData {
  readonly peaks: Float32Array;
  readonly low: Float32Array;
  readonly mid: Float32Array;
  readonly high: Float32Array;
  readonly bucketCount: number;
  readonly duration: number;
}

export interface TrackMetadata {
  readonly id: string;
  readonly title: string;
  readonly subtitle: string;
  readonly bpm: number;
  readonly musicalKey: string;
  readonly camelot: string;
  readonly duration: number;
  readonly beatOffset: number;
}

export interface LoadedTrack {
  readonly metadata: TrackMetadata;
  readonly buffer: AudioBuffer;
  readonly waveform: WaveformData;
  readonly defaultCues: readonly (CuePoint | null)[];
  readonly mainCueTime?: number;
}

export interface FxState {
  readonly enabled: Record<FxId, boolean>;
  readonly wet: number;
  readonly echoDivision: EchoDivision;
}

export interface DeckState {
  readonly id: DeckId;
  readonly playing: boolean;
  readonly position: number;
  readonly duration: number;
  readonly baseBpm: number;
  readonly effectiveBpm: number;
  readonly beatOffset: number;
  readonly pitchPercent: number;
  readonly pitchRange: PitchRange;
  readonly trimDb: number;
  readonly volume: number;
  readonly eq: Record<EqBand, number>;
  readonly eqKill: Record<EqBand, boolean>;
  readonly filter: number;
  readonly fx: FxState;
  readonly loopActive: boolean;
  readonly loopBeats: LoopBeats;
  readonly loopStart: number;
  readonly loopEnd: number;
  readonly manualLoopIn: number | null;
  readonly mainCueTime: number;
  readonly cues: readonly (CuePoint | null)[];
  readonly quantize: boolean;
  readonly slipActive: boolean;
  readonly slipPosition: number;
  readonly braking: boolean;
  readonly pfl: boolean;
  readonly synced: boolean;
  readonly levelL: number;
  readonly levelR: number;
  readonly platterAngle: number;
  readonly track: TrackMetadata | null;
}

export type AutoTransitionState =
  | { readonly status: "idle" }
  | {
      readonly status: "running";
      readonly from: DeckId;
      readonly to: DeckId;
      readonly style: TransitionStyle;
      readonly durationSeconds: number;
      readonly elapsedSeconds: number;
      readonly startCrossfader: number;
      readonly targetCrossfader: number;
    };

export interface MixerState {
  readonly crossfader: number;
  readonly curve: CrossfaderCurve;
  readonly masterVolume: number;
  readonly cueMix: number;
  readonly splitCue: boolean;
  readonly samplerVolume: number;
  readonly recording: boolean;
  readonly recordingSeconds: number;
  readonly transitionStyle: TransitionStyle;
  readonly transitionBeats: 4 | 8 | 16;
  readonly autoTransition: AutoTransitionState;
  readonly masterLevelL: number;
  readonly masterLevelR: number;
}

export interface EngineSnapshot {
  readonly decks: Record<DeckId, DeckState>;
  readonly mixer: MixerState;
  readonly audioReady: boolean;
}
