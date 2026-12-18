import { describe, expect, test } from "vitest";
import {
  clamp,
  computeBeatLoopBounds,
  computeBiPolarFilter,
  computeCrossfaderGains,
  computeEchoDelaySeconds,
  computeEqGainDb,
  computePhaseAlignedPosition,
  computeSyncPitchPercent,
  formatTime,
} from "../src/audio/math.ts";

describe("DSP & DJ math helpers", () => {
  test("clamp constrains values cleanly and handles NaN", () => {
    expect(clamp(5, 0, 10)).toBe(5);
    expect(clamp(-3, 0, 10)).toBe(0);
    expect(clamp(15, 0, 10)).toBe(10);
    expect(clamp(Number.NaN, 0, 10)).toBe(0);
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
  });

  test("computePhaseAlignedPosition aligns beat phase within half beat", () => {
    // Beat duration 0.5s; current at 1.1s (phase 0.2), target phase 0.4 -> moves +0.1s to 1.2s
    const aligned = computePhaseAlignedPosition(1.1, 0.5, 0.4, 30);
    expect(aligned).toBeCloseTo(1.2, 5);
  });

  test("computeBeatLoopBounds snaps to beat boundary and clamps to duration", () => {
    // 120 BPM => 0.5s per beat. Position 1.3s snaps to beat 2 (1.0s), 4 beats = 2.0s => [1.0, 3.0]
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
