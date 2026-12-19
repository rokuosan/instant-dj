import type { CrossfaderCurve, EchoDivision, LoopBeats } from "../types/dj.ts";

const LOOP_BEAT_LADDER: readonly LoopBeats[] = [0.25, 0.5, 1, 2, 4, 8, 16];

/**
 * Clamp a numeric value into `[min, max]`.
 */
export function clamp(value: number, min: number, max: number): number {
  if (Number.isNaN(value)) {
    return min;
  }
  return Math.min(max, Math.max(min, value));
}

/**
 * Convert decibels to linear amplitude gain, clamped to `[-48, +18] dB`.
 */
export function dbToLinearGain(db: number): number {
  const safeDb = clamp(db, -48, 18);
  return Math.pow(10, safeDb / 20);
}

/**
 * Compute channel crossfader gains for Deck A and Deck B.
 * Position is in `[-1, 1]` (`-1` = full A, `0` = center, `+1` = full B).
 */
export function computeCrossfaderGains(
  position: number,
  curve: CrossfaderCurve,
): { gainA: number; gainB: number } {
  const pos = clamp(position, -1, 1);

  if (curve === "smooth") {
    const t = (pos + 1) * 0.5;
    const angle = t * (Math.PI * 0.5);
    return {
      gainA: Math.cos(angle),
      gainB: Math.sin(angle),
    };
  }

  // Scratch / cut curve: both channels remain ~1.0 through the center
  // and drop off sharply inside the outer 12% edges ([-1, -0.76] and [0.76, 1]).
  const edge = 0.76;
  const gainA = pos <= edge ? 1 : clamp((1 - pos) / (1 - edge), 0, 1);
  const gainB = pos >= -edge ? 1 : clamp((1 + pos) / (1 - edge), 0, 1);
  return { gainA, gainB };
}

/**
 * Compute cascaded bi-polar DJ filter parameters from `[-1, 1]`.
 * Negative values sweep LPF down; positive values sweep HPF up.
 */
export function computeBiPolarFilter(value: number): {
  lpfFreq: number;
  lpfQ: number;
  hpfFreq: number;
  hpfQ: number;
} {
  const v = clamp(value, -1, 1);
  const deadzone = 0.015;

  if (Math.abs(v) <= deadzone) {
    return {
      lpfFreq: 20000,
      lpfQ: 0.7,
      hpfFreq: 18,
      hpfQ: 0.7,
    };
  }

  if (v < 0) {
    const amount = (-v - deadzone) / (1 - deadzone);
    // Logarithmic sweep from 20000 Hz down to 90 Hz
    const lpfFreq = 20000 * Math.pow(90 / 20000, amount);
    const lpfQ = 0.7 + amount * 2.9;
    return {
      lpfFreq,
      lpfQ,
      hpfFreq: 18,
      hpfQ: 0.7,
    };
  }

  const amount = (v - deadzone) / (1 - deadzone);
  // Logarithmic sweep from 18 Hz up to 8500 Hz
  const hpfFreq = 18 * Math.pow(8500 / 18, amount);
  const hpfQ = 0.7 + amount * 2.9;
  return {
    lpfFreq: 20000,
    lpfQ: 0.7,
    hpfFreq,
    hpfQ,
  };
}

/**
 * Map a normalized EQ knob (`-1..1`) and kill state into gain in dB.
 */
export function computeEqGainDb(knob: number, killed: boolean): number {
  if (killed) {
    return -48;
  }
  const v = clamp(knob, -1, 1);
  if (v >= 0) {
    return v * 6;
  }
  return v * 26;
}

/**
 * Compute tempo-synced delay time in seconds for a given BPM and beat division.
 */
export function computeEchoDelaySeconds(effectiveBpm: number, division: EchoDivision): number {
  const safeBpm = Math.max(40, effectiveBpm);
  const seconds = (60 / safeBpm) * division;
  return clamp(seconds, 0.06, 1.5);
}

/**
 * Compute the pitch percentage required for `sourceBaseBpm` to match `targetEffectiveBpm`.
 */
export function computeSyncPitchPercent(
  sourceBaseBpm: number,
  targetEffectiveBpm: number,
  maxRange = 12,
): number {
  if (sourceBaseBpm <= 0 || targetEffectiveBpm <= 0) {
    return 0;
  }
  const percent = (targetEffectiveBpm / sourceBaseBpm - 1) * 100;
  return clamp(percent, -maxRange, maxRange);
}

/**
 * Snap `currentPos` to match `targetPhase` (`0..1`) within +/- 0.5 beat.
 */
export function computePhaseAlignedPosition(
  currentPos: number,
  sourceBeatDur: number,
  targetPhase: number,
  duration: number,
): number {
  if (sourceBeatDur <= 0 || duration <= 0) {
    return clamp(currentPos, 0, Math.max(0, duration));
  }
  const normalizedTarget = ((targetPhase % 1) + 1) % 1;
  const currentBeatFloat = currentPos / sourceBeatDur;
  const currentPhase = ((currentBeatFloat % 1) + 1) % 1;

  let phaseDelta = normalizedTarget - currentPhase;
  if (phaseDelta > 0.5) {
    phaseDelta -= 1;
  } else if (phaseDelta < -0.5) {
    phaseDelta += 1;
  }

  const nextPos = currentPos + phaseDelta * sourceBeatDur;
  return ((nextPos % duration) + duration) % duration;
}

/**
 * Quantize `position` to the nearest beatgrid boundary within `[0, duration]`.
 */
export function quantizeToBeat(
  position: number,
  bpm: number,
  beatOffset: number,
  duration: number,
): number {
  if (duration <= 0) {
    return 0;
  }
  const safeBpm = Math.max(40, bpm);
  const beatDur = 60 / safeBpm;
  const nearestBeat = Math.round((position - beatOffset) / beatDur);
  const snapped = beatOffset + nearestBeat * beatDur;
  return clamp(snapped, 0, Math.max(0, duration - 0.01));
}

/**
 * Jump forward or backward by `beats`, wrapping cleanly inside `[0, duration)`.
 */
export function computeBeatJumpPosition(
  position: number,
  beats: number,
  bpm: number,
  duration: number,
): number {
  if (duration <= 0) {
    return 0;
  }
  const safeBpm = Math.max(40, bpm);
  const beatDur = 60 / safeBpm;
  const target = position + beats * beatDur;
  return ((target % duration) + duration) % duration;
}

/**
 * Estimate BPM from tap timestamps in milliseconds (requires at least 2 valid intervals).
 */
export function computeTapBpm(timestampsMs: readonly number[]): number | null {
  if (timestampsMs.length < 3) {
    return null;
  }

  const intervals: number[] = [];
  for (let i = 1; i < timestampsMs.length; i++) {
    const prev = timestampsMs[i - 1];
    const curr = timestampsMs[i];
    if (prev === undefined || curr === undefined) {
      continue;
    }
    const delta = curr - prev;
    if (delta > 250 && delta <= 2000) {
      intervals.push(delta);
    }
  }

  if (intervals.length < 2) {
    return null;
  }

  intervals.sort((a, b) => a - b);
  const mid = Math.floor(intervals.length / 2);
  const medianMs =
    intervals.length % 2 === 1
      ? (intervals[mid] ?? 500)
      : ((intervals[mid - 1] ?? 500) + (intervals[mid] ?? 500)) * 0.5;

  const bpm = 60000 / Math.max(250, medianMs);
  return Math.round(clamp(bpm, 60, 200) * 10) / 10;
}

/**
 * Halve the active loop length along the DJ beat ladder (`0.25..16`).
 */
export function halveLoopBeats(beats: LoopBeats): LoopBeats {
  const idx = LOOP_BEAT_LADDER.indexOf(beats);
  if (idx <= 0) {
    return LOOP_BEAT_LADDER[0] ?? 0.25;
  }
  return LOOP_BEAT_LADDER[idx - 1] ?? 0.25;
}

/**
 * Double the active loop length along the DJ beat ladder (`0.25..16`).
 */
export function doubleLoopBeats(beats: LoopBeats): LoopBeats {
  const idx = LOOP_BEAT_LADDER.indexOf(beats);
  if (idx < 0 || idx >= LOOP_BEAT_LADDER.length - 1) {
    return LOOP_BEAT_LADDER[LOOP_BEAT_LADDER.length - 1] ?? 16;
  }
  return LOOP_BEAT_LADDER[idx + 1] ?? 16;
}

/**
 * Compute beat-quantized loop start and end bounds within `[0, duration]`.
 */
export function computeBeatLoopBounds(
  position: number,
  bpm: number,
  beatOffset: number,
  beats: LoopBeats,
  duration: number,
): { start: number; end: number } {
  if (duration <= 0) {
    return { start: 0, end: 0 };
  }
  const safeBpm = Math.max(40, bpm);
  const beatDur = 60 / safeBpm;
  const loopDur = Math.min(duration, beats * beatDur);

  const relativeBeat = Math.floor((position - beatOffset) / beatDur);
  let start = beatOffset + Math.max(0, relativeBeat) * beatDur;
  start = clamp(start, 0, Math.max(0, duration - loopDur));
  const end = clamp(start + loopDur, start + Math.min(0.05, duration), duration);

  return { start, end };
}

/**
 * Format seconds as `MM:SS.cc` with zero padding.
 */
export function formatTime(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const totalCentiseconds = Math.floor(safe * 100);
  const centiseconds = totalCentiseconds % 100;
  const totalSeconds = Math.floor(totalCentiseconds / 100);
  const secs = totalSeconds % 60;
  const mins = Math.floor(totalSeconds / 60);

  const mm = String(mins).padStart(2, "0");
  const ss = String(secs).padStart(2, "0");
  const cc = String(centiseconds).padStart(2, "0");
  return `${mm}:${ss}.${cc}`;
}
