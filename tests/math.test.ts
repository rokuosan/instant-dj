import { describe, expect, test } from "vitest";
import {
  clamp,
  computeBeatJumpPosition,
  computeBeatLoopBounds,
  computeBiPolarFilter,
  computeCrossfaderGains,
  computeEchoDelaySeconds,
  computeEqGainDb,
  computePhaseAlignedPosition,
  computeSyncPitchPercent,
  computeTapBpm,
  dbToLinearGain,
  doubleLoopBeats,
  formatTime,
  halveLoopBeats,
  quantizeToBeat,
} from "../src/audio/math.ts";

describe("DSP & DJ math helpers", () => {
  test("clamp constrains values cleanly and handles NaN", () => {
    expect(clamp(5, 0, 10)).toBe(5);
    expect(clamp(-3, 0, 10)).toBe(0);
    expect(clamp(15, 0, 10)).toBe(10);
    expect(clamp(Number.NaN, 0, 10)).toBe(0);
  });

  test("dbToLinearGain converts dB to linear amplitude cleanly", () => {
    expect(dbToLinearGain(0)).toBeCloseTo(1, 5);
    expect(dbToLinearGain(6)).toBeCloseTo(1.995, 2);
    expect(dbToLinearGain(-6)).toBeCloseTo(0.501, 2);
    expect(dbToLinearGain(-12)).toBeCloseTo(0.251, 2);
  });

  test("computeCrossfaderGains equal-power smooth curve preserves power", () => {
    const left = computeCrossfaderGains(-1, "smooth");
    expect(left.gainA).toBeCloseTo(1, 5);
    expect(left.gainB).toBeCloseTo(0, 5);

    const right = computeCrossfaderGains(1, "smooth");
    expect(right.gainA).toBeCloseTo(0, 5);
    expect(right.gainB).toBeCloseTo(1, 5);

    const mid = computeCrossfaderGains(0, "smooth");
    expect(mid.gainA).toBeCloseTo(Math.SQRT1_2, 4);
    expect(mid.gainB).toBeCloseTo(Math.SQRT1_2, 4);
    expect(mid.gainA * mid.gainA + mid.gainB * mid.gainB).toBeCloseTo(1, 5);
  });

  test("computeCrossfaderGains cut curve holds full center and cuts edges sharply", () => {
    const mid = computeCrossfaderGains(0, "cut");
    expect(mid.gainA).toBe(1);
    expect(mid.gainB).toBe(1);

    const leftEdge = computeCrossfaderGains(-1, "cut");
    expect(leftEdge.gainA).toBe(1);
    expect(leftEdge.gainB).toBe(0);

    const rightEdge = computeCrossfaderGains(1, "cut");
    expect(rightEdge.gainA).toBe(0);
    expect(rightEdge.gainB).toBe(1);
  });

  test("computeBiPolarFilter sweeps LPF down on negative and HPF up on positive", () => {
    const center = computeBiPolarFilter(0);
    expect(center.lpfFreq).toBe(20000);
    expect(center.hpfFreq).toBe(18);

    const lpfHalf = computeBiPolarFilter(-0.5);
    const lpfFull = computeBiPolarFilter(-1);
    expect(lpfFull.lpfFreq).toBeLessThan(lpfHalf.lpfFreq);
    expect(lpfFull.lpfFreq).toBeCloseTo(90, 1);
    expect(lpfFull.hpfFreq).toBe(18);

    const hpfHalf = computeBiPolarFilter(0.5);
    const hpfFull = computeBiPolarFilter(1);
    expect(hpfFull.hpfFreq).toBeGreaterThan(hpfHalf.hpfFreq);
    expect(hpfFull.hpfFreq).toBeCloseTo(8500, 0);
    expect(hpfFull.lpfFreq).toBe(20000);
  });

  test("computeEqGainDb maps knob and kill states accurately", () => {
    expect(computeEqGainDb(0, false)).toBe(0);
    expect(computeEqGainDb(1, false)).toBe(6);
    expect(computeEqGainDb(-1, false)).toBe(-26);
    expect(computeEqGainDb(0.8, true)).toBe(-48);
  });

  test("computeEchoDelaySeconds computes tempo-synced beat divisions", () => {
    expect(computeEchoDelaySeconds(120, 1)).toBeCloseTo(0.5, 5);
    expect(computeEchoDelaySeconds(120, 0.5)).toBeCloseTo(0.25, 5);
    expect(computeEchoDelaySeconds(124, 0.75)).toBeCloseTo((60 / 124) * 0.75, 5);
    expect(computeEchoDelaySeconds(128, 0.25)).toBeCloseTo((60 / 128) * 0.25, 5);
  });

  test("computeSyncPitchPercent computes and clamps BPM sync offset", () => {
    expect(computeSyncPitchPercent(124, 128)).toBeCloseTo((128 / 124 - 1) * 100, 5);
    expect(computeSyncPitchPercent(128, 124)).toBeCloseTo((124 / 128 - 1) * 100, 5);
    expect(computeSyncPitchPercent(100, 150)).toBe(12);
    expect(computeSyncPitchPercent(150, 100)).toBe(-12);
    expect(computeSyncPitchPercent(100, 150, 50)).toBe(50);
  });

  test("computePhaseAlignedPosition aligns beat phase within half beat", () => {
    const aligned = computePhaseAlignedPosition(1.1, 0.5, 0.4, 30);
    expect(aligned).toBeCloseTo(1.2, 5);
  });

  test("quantizeToBeat snaps to nearest beat boundary", () => {
    // 120 BPM => 0.5s beat
    expect(quantizeToBeat(1.18, 120, 0, 30)).toBeCloseTo(1.0, 5);
    expect(quantizeToBeat(1.32, 120, 0, 30)).toBeCloseTo(1.5, 5);
    expect(quantizeToBeat(1.12, 120, 0.1, 30)).toBeCloseTo(1.1, 5);
  });

  test("computeBeatJumpPosition jumps and wraps cleanly inside track duration", () => {
    expect(computeBeatJumpPosition(2.0, 4, 120, 30)).toBeCloseTo(4.0, 5);
    expect(computeBeatJumpPosition(0.5, -2, 120, 30)).toBeCloseTo(29.5, 5);
  });

  test("computeTapBpm computes median BPM from tap intervals", () => {
    expect(computeTapBpm([0, 500])).toBeNull();
    expect(computeTapBpm([0, 500, 1000, 1500])).toBeCloseTo(120, 1);
    expect(computeTapBpm([0, 469, 938, 1406])).toBeCloseTo(128, 0);
  });

  test("halveLoopBeats and doubleLoopBeats clamp along beat ladder", () => {
    expect(halveLoopBeats(4)).toBe(2);
    expect(halveLoopBeats(0.25)).toBe(0.25);
    expect(doubleLoopBeats(4)).toBe(8);
    expect(doubleLoopBeats(16)).toBe(16);
  });

  test("computeBeatLoopBounds snaps to beat boundary and clamps to duration", () => {
    const bounds = computeBeatLoopBounds(1.3, 120, 0, 4, 20);
    expect(bounds.start).toBeCloseTo(1.0, 5);
    expect(bounds.end).toBeCloseTo(3.0, 5);

    const endClamped = computeBeatLoopBounds(19.6, 120, 0, 4, 20);
    expect(endClamped.end).toBeLessThanOrEqual(20);
    expect(endClamped.start).toBeGreaterThanOrEqual(0);
  });

  test("formatTime formats MM:SS.cc cleanly", () => {
    expect(formatTime(0)).toBe("00:00.00");
    expect(formatTime(-5)).toBe("00:00.00");
    expect(formatTime(61.935)).toBe("01:01.93");
  });
});
