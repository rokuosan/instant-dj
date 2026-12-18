import type { WaveformData } from "../types/dj.ts";

/**
 * Analyze raw PCM channel arrays into RGB (low / mid / high) + peak waveform buckets.
 * Pure JS 1-pole IIR crossover keeps analysis linear-time and deterministic.
 */
export function analyzeWaveformFromChannels(
  left: Float32Array,
  right: Float32Array | null,
  sampleRate: number,
  duration: number,
  bucketCount = 1200,
): WaveformData {
  const safeBuckets = Math.max(1, Math.floor(bucketCount));
  const peaks = new Float32Array(safeBuckets);
  const low = new Float32Array(safeBuckets);
  const mid = new Float32Array(safeBuckets);
  const high = new Float32Array(safeBuckets);

  const length = left.length;
  if (length === 0 || sampleRate <= 0) {
    return {
      peaks,
      low,
      mid,
      high,
      bucketCount: safeBuckets,
      duration: Math.max(0, duration),
    };
  }

  // 1-pole IIR filter coefficients for ~250 Hz low-pass and ~2800 Hz high-pass
  const dt = 1 / sampleRate;
  const rcLow = 1 / (2 * Math.PI * 250);
  const alphaLow = dt / (rcLow + dt);

  const rcHigh = 1 / (2 * Math.PI * 2800);
  const alphaHigh = rcHigh / (rcHigh + dt);

  let lpState = 0;
  let hpState = 0;
  let prevMono = 0;

  const samplesPerBucket = length / safeBuckets;
  let bucketIdx = 0;
  let nextBucketBoundary = samplesPerBucket;

  let bucketPeak = 0;
  let lowSqSum = 0;
  let midSqSum = 0;
  let highSqSum = 0;
  let countInBucket = 0;

  const flushBucket = (idx: number): void => {
    if (idx >= safeBuckets) {
      return;
    }
    const n = Math.max(1, countInBucket);
    peaks[idx] = bucketPeak;
    low[idx] = Math.sqrt(lowSqSum / n);
    mid[idx] = Math.sqrt(midSqSum / n);
    high[idx] = Math.sqrt(highSqSum / n);
    bucketPeak = 0;
    lowSqSum = 0;
    midSqSum = 0;
    highSqSum = 0;
    countInBucket = 0;
  };

  for (let i = 0; i < length; i++) {
    while (i >= nextBucketBoundary && bucketIdx < safeBuckets - 1) {
      flushBucket(bucketIdx);
      bucketIdx++;
      nextBucketBoundary = (bucketIdx + 1) * samplesPerBucket;
    }

    const l = left[i] ?? 0;
    const r = right ? (right[i] ?? l) : l;
    const mono = (l + r) * 0.5;

    lpState = lpState + alphaLow * (mono - lpState);
    hpState = alphaHigh * (hpState + mono - prevMono);
    prevMono = mono;

    const lowSample = lpState;
    const highSample = hpState;
    const midSample = mono - lowSample - highSample;

    const absMono = Math.abs(mono);
    if (absMono > bucketPeak) {
      bucketPeak = absMono;
    }

    lowSqSum += lowSample * lowSample;
    midSqSum += midSample * midSample;
    highSqSum += highSample * highSample;
    countInBucket++;
  }

  flushBucket(bucketIdx);

  // Normalize bands cleanly into [0, 1] while preserving relative spectral balance
  let maxPeak = 0.001;
  let maxBand = 0.001;
  for (let i = 0; i < safeBuckets; i++) {
    const p = peaks[i] ?? 0;
    if (p > maxPeak) {
      maxPeak = p;
    }
    const lVal = low[i] ?? 0;
    const mVal = mid[i] ?? 0;
    const hVal = high[i] ?? 0;
    if (lVal > maxBand) maxBand = lVal;
    if (mVal > maxBand) maxBand = mVal;
    if (hVal > maxBand) maxBand = hVal;
  }

  const peakScale = 1 / maxPeak;
  const bandScale = 1 / maxBand;
  for (let i = 0; i < safeBuckets; i++) {
    peaks[i] = Math.min(1, (peaks[i] ?? 0) * peakScale);
    low[i] = Math.min(1, (low[i] ?? 0) * bandScale);
    mid[i] = Math.min(1, (mid[i] ?? 0) * bandScale);
    high[i] = Math.min(1, (high[i] ?? 0) * bandScale);
  }

  return {
    peaks,
    low,
    mid,
    high,
    bucketCount: safeBuckets,
    duration,
  };
}

/**
 * Analyze a decoded Web Audio `AudioBuffer` into RGB waveform buckets.
 */
export function analyzeWaveform(buffer: AudioBuffer, bucketCount = 1200): WaveformData {
  const left = buffer.getChannelData(0);
  const right = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : null;
  return analyzeWaveformFromChannels(left, right, buffer.sampleRate, buffer.duration, bucketCount);
}
