import type { CuePoint, LoadedTrack, TrackMetadata } from "../types/dj.ts";
import { analyzeWaveform } from "./waveform.ts";

/**
 * Estimate track BPM from onset energy autocorrelation across 90..160 BPM.
 */
function estimateBpm(buffer: AudioBuffer): number {
  const sampleRate = buffer.sampleRate;
  const left = buffer.getChannelData(0);
  const windowSamples = Math.max(1, Math.floor(sampleRate * 0.01)); // 10ms energy frames
  const maxFrames = Math.min(4000, Math.floor(left.length / windowSamples));
  if (maxFrames < 200) {
    return 124;
  }

  const energies = new Float32Array(maxFrames);
  for (let f = 0; f < maxFrames; f++) {
    let sum = 0;
    const start = f * windowSamples;
    for (let i = 0; i < windowSamples; i++) {
      const s = left[start + i] ?? 0;
      sum += s * s;
    }
    energies[f] = Math.sqrt(sum / windowSamples);
  }

  // Positive onset derivative
  const onsets = new Float32Array(maxFrames);
  for (let f = 1; f < maxFrames; f++) {
    onsets[f] = Math.max(0, (energies[f] ?? 0) - (energies[f - 1] ?? 0));
  }

  const framesPerSec = sampleRate / windowSamples;
  let bestBpm = 124;
  let bestScore = -1;

  for (let bpm = 90; bpm <= 160; bpm += 0.5) {
    const lag = Math.round((60 / bpm) * framesPerSec);
    if (lag <= 0 || lag >= maxFrames) {
      continue;
    }
    let score = 0;
    for (let f = 0; f < maxFrames - lag; f++) {
      score += (onsets[f] ?? 0) * (onsets[f + lag] ?? 0);
    }
    if (score > bestScore) {
      bestScore = score;
      bestBpm = bpm;
    }
  }

  return Math.round(bestBpm * 10) / 10;
}

/**
 * Decode a user-supplied local audio file (MP3, WAV, FLAC, OGG, M4A) into a playable `LoadedTrack`.
 */
export async function loadAudioFile(file: File, audioContext: AudioContext): Promise<LoadedTrack> {
  const arrayBuffer = await file.arrayBuffer();
  const buffer = await audioContext.decodeAudioData(arrayBuffer);
  const waveform = analyzeWaveform(buffer);
  const bpm = estimateBpm(buffer);

  const cleanTitle = file.name.replace(/\.[^/.]+$/, "").toUpperCase();
  const duration = buffer.duration;

  const metadata: TrackMetadata = {
    id: `local-${Date.now()}-${cleanTitle}`,
    title: cleanTitle || "LOCAL TRACK",
    subtitle: "Imported Audio File",
    bpm,
    musicalKey: "—",
    camelot: "—",
    duration,
    beatOffset: 0,
  };

  const defaultCues: readonly CuePoint[] = [
    { index: 0, time: 0, label: "CUE 1", color: "#00e5ff" },
    { index: 1, time: duration * 0.25, label: "CUE 2", color: "#ffb800" },
    { index: 2, time: duration * 0.5, label: "CUE 3", color: "#ff2e88" },
    { index: 3, time: duration * 0.75, label: "CUE 4", color: "#2ce59b" },
  ];

  return { metadata, buffer, waveform, defaultCues };
}
