import { describe, expect, test } from "vitest";
import { analyzeWaveformFromChannels } from "../src/tracks/waveform.ts";

describe("Waveform RGB frequency analysis", () => {
  test("produces exact bucketCount with normalized [0, 1] bands", () => {
    const sampleRate = 44100;
    const duration = 1.0;
    const samples = new Float32Array(sampleRate);
    for (let i = 0; i < samples.length; i++) {
      samples[i] = Math.sin((2 * Math.PI * 440 * i) / sampleRate);
    }

    const wf = analyzeWaveformFromChannels(samples, samples, sampleRate, duration, 120);
    expect(wf.bucketCount).toBe(120);
    expect(wf.peaks.length).toBe(120);
    expect(wf.low.length).toBe(120);
    expect(wf.mid.length).toBe(120);
    expect(wf.high.length).toBe(120);

    for (let i = 0; i < wf.bucketCount; i++) {
      expect(wf.peaks[i]).toBeGreaterThanOrEqual(0);
      expect(wf.peaks[i]).toBeLessThanOrEqual(1);
      expect(wf.low[i]).toBeGreaterThanOrEqual(0);
      expect(wf.low[i]).toBeLessThanOrEqual(1);
    }
  });

  test("separates sub-bass (60 Hz) from high-frequency energy (8000 Hz)", () => {
    const sampleRate = 44100;
    const len = 44100;
    const bass = new Float32Array(len);
    const treble = new Float32Array(len);

    for (let i = 0; i < len; i++) {
      bass[i] = Math.sin((2 * Math.PI * 60 * i) / sampleRate);
      treble[i] = Math.sin((2 * Math.PI * 8000 * i) / sampleRate);
    }

    const bassWf = analyzeWaveformFromChannels(bass, null, sampleRate, 1, 32);
    const trebleWf = analyzeWaveformFromChannels(treble, null, sampleRate, 1, 32);

    const bassLowAvg = bassWf.low.reduce((a, b) => a + b, 0) / bassWf.bucketCount;
    const bassHighAvg = bassWf.high.reduce((a, b) => a + b, 0) / bassWf.bucketCount;
    expect(bassLowAvg).toBeGreaterThan(bassHighAvg * 3);

    const trebleHighAvg = trebleWf.high.reduce((a, b) => a + b, 0) / trebleWf.bucketCount;
    const trebleLowAvg = trebleWf.low.reduce((a, b) => a + b, 0) / trebleWf.bucketCount;
    expect(trebleHighAvg).toBeGreaterThan(trebleLowAvg * 3);
  });
});
